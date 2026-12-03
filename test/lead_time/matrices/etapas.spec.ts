import { describe, expect, it } from 'vitest';
import {
  avisosPorEtapas,
  leerCelda,
  paresPorEtapas,
  recorrer,
  ventasPorEtapas,
  type MatrizEtapas,
  type TipoEtapa,
} from '../../../src/lead_time/matrices/matriz.etapas.js';
import { fechasDeVenta, interpretarTienda } from '../../../src/lead_time/matrices/matriz.calculo.js';
import type { TiendaMalla } from '../../../src/lead_time/matrices/interfaces/matriz.interface.js';

/**
 * Las matrices por etapas, con filas copiadas de las matrices reales que pasó
 * la operación (2026-12-03):
 *
 * - ST de Chile: picking – transferencia – recepción (Mall Concepción, Viña
 *   del Mar, Parque Arauco).
 * - Picking – transferencia – recepción – despacho, con varias etiquetas por
 *   celda («G/A», «F/G/A»).
 * - Venta – picking – despacho.
 */

const _ = null;
const matriz = (etapas: TipoEtapa[], celdas: (string | null)[][], desfase = 0): MatrizEtapas => ({
  etapas,
  celdas,
  desfase,
});
/** El camino de una etiqueta como "L>M>W" */
const camino = (m: MatrizEtapas, desde: number, dia: number, etiqueta: string) =>
  recorrer(m, desde, dia, etiqueta)
    .tramos.map((t) => t.dia)
    .join('>');

const PTR: TipoEtapa[] = ['picking', 'transferencia', 'recepcion'];

// Las tres filas del ST de Chile: picking, transferencia (el bloque «intermedio» de antes) y recepción
const MALL_CONCEPCION = matriz(PTR, [
  ['B', 'P-A-11', 'C', 'P-C-28', _, _, 'A'],
  ['A', 'B', 'P-A-11', 'C', 'P-C-28', _, _],
  ['P-C-28', 'A', 'B', 'P-A-11', 'C', _, _],
]);
const VINA_DEL_MAR = matriz(PTR, [
  ['A', 'B', 'C', 'D', 'E', _, 'F'],
  ['A', 'B', 'C', 'D', 'E', _, 'F'],
  ['F', 'A', 'B', 'C', 'D', 'E', _],
]);
const PARQUE_ARAUCO = matriz(PTR, [
  ['A', 'B', 'C', 'D', _, _, 'E'],
  ['E', 'A', 'B', 'C', 'D', _, _],
  ['E', 'A', 'B', 'C', 'D', _, _],
]);

const PTRD: TipoEtapa[] = ['picking', 'transferencia', 'recepcion', 'despacho'];
const CON_DESPACHO = matriz(PTRD, [
  ['G/A', 'B', 'C', 'D', 'E', 'F', _],
  ['G/A', 'B', 'C', 'D', 'E', _, 'F'],
  ['F', 'G/A', 'B', 'C', 'D', 'E', _],
  ['F', 'G/A', 'B', 'C', 'D', 'E', _],
]);
const CONSOLIDADA = matriz(PTRD, [
  ['G/A', 'B', 'C', 'D', 'E', 'F', _],
  ['F/G/A', _, 'B/C', _, 'D/E', _, _],
  [_, 'F/G/A', _, 'B/C', _, 'D/E', _],
  [_, 'F/G/A', _, 'B/C', _, 'D/E', _],
]);

const VENTA_PICKING_DESPACHO = matriz(
  ['venta', 'picking', 'despacho'],
  [
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
    ['G', 'A', 'B', 'C', 'D', 'E', 'F'],
  ],
);

describe('Una celda', () => {
  it('trae una o varias etiquetas y, si acaso, un «+N» para toda la celda', () => {
    expect(leerCelda('F/G/A')).toEqual({ etiquetas: ['F', 'G', 'A'], suma: 0 });
    expect(leerCelda(' p-a-11 ')).toEqual({ etiquetas: ['P-A-11'], suma: 0 });
    expect(leerCelda('B/C+7')).toEqual({ etiquetas: ['B', 'C'], suma: 7 });
    expect([leerCelda(''), leerCelda(null), leerCelda(' / ')]).toEqual([null, null, null]);
  });
});

describe('El ST de Chile: picking, transferencia y recepción', () => {
  it('cada etiqueta pasa por la transferencia de verdad, no por el picking', () => {
    expect(camino(MALL_CONCEPCION, 0, 0, 'B')).toBe('L>M>W');
    expect(paresPorEtapas(MALL_CONCEPCION).pares.find((p) => p.etiqueta === 'B')).toMatchObject({
      transfiere: 'M',
      recepciona: 'W',
      diasHastaRecepcion: 1,
    });
  });

  it('la misma columna en etapas seguidas es el mismo día', () => {
    // Viña: picking y transferencia el mismo lunes
    expect(camino(VINA_DEL_MAR, 0, 0, 'A')).toBe('L>L>M');
    // Parque Arauco: transferencia y recepción el mismo martes
    expect(camino(PARQUE_ARAUCO, 0, 0, 'A')).toBe('L>M>M');
    expect(paresPorEtapas(PARQUE_ARAUCO).pares[1]).toMatchObject({
      transfiere: 'M',
      recepciona: 'M',
      diasHastaRecepcion: 0,
    });
  });

  it('el lead time de cada día de venta sale del picking', () => {
    const lunes = ventasPorEtapas(MALL_CONCEPCION)[0];
    expect(lunes.tramos.map((t) => [t.tipo, t.dia, t.dias])).toEqual([
      ['picking', 'L', 0],
      ['transferencia', 'M', 1],
      ['recepcion', 'W', 2],
    ]);
    // El viernes y el sábado no hay picking: esperan al domingo (A)
    expect(ventasPorEtapas(MALL_CONCEPCION)[4]).toMatchObject({ espera: 2, etiqueta: 'A', diasHastaDespacho: 4 });
  });

  it('con la fachada de siempre, la transferencia es el día real y la recepción no cambia', () => {
    const t: TiendaMalla = {
      codigo: '10002',
      tienda: 'Mall Concepcion',
      desfase: 0,
      transferencia: MALL_CONCEPCION.celdas[0] as (string | null)[],
      intermedio: MALL_CONCEPCION.celdas[1] as (string | null)[],
      recepcion: MALL_CONCEPCION.celdas[2] as (string | null)[],
    };
    // Leída a la antigua: la recepción del lunes 12 sale bien, pero la transferencia es el picking
    expect(fechasDeVenta(t, '2026-10-12')).toMatchObject({ transferencia: '2026-10-12', recepcion: '2026-10-14' });
    // Con su estructura: la transferencia es el martes 13
    expect(fechasDeVenta(t, '2026-10-12', PTR)).toMatchObject({
      transferencia: '2026-10-13',
      recepcion: '2026-10-14',
      despacho: '2026-10-14',
    });
    expect(interpretarTienda(t, PTR).pares.map((p) => `${p.transfiere}>${p.recepciona}`)).toEqual([
      'L>M',
      'M>W',
      'W>J',
      'J>V',
      'V>L',
    ]);
  });
});

describe('Picking, transferencia, recepción y despacho', () => {
  it('«G/A» son dos etiquetas que viajan juntas', () => {
    expect(camino(CON_DESPACHO, 0, 0, 'G')).toBe('L>L>M>M');
    expect(camino(CON_DESPACHO, 0, 0, 'A')).toBe('L>L>M>M');
    // El sábado (F) transfiere el domingo y llega el lunes
    expect(camino(CON_DESPACHO, 0, 5, 'F')).toBe('S>D>L>L');
  });

  it('el despacho sale de su etapa, no del desfase', () => {
    const conDesfase = { ...CON_DESPACHO, desfase: 3 };
    expect(ventasPorEtapas(conDesfase).map((v) => v.diasHastaDespacho)).toEqual([1, 1, 1, 1, 1, 2, 2]);
  });

  it('con transferencias consolidadas («F/G/A», «B/C»), cada etiqueta busca su día', () => {
    expect(camino(CONSOLIDADA, 0, 1, 'B')).toBe('M>W>J>J');
    expect(camino(CONSOLIDADA, 0, 2, 'C')).toBe('W>W>J>J');
    expect(camino(CONSOLIDADA, 0, 5, 'F')).toBe('S>L>M>M');
    expect(ventasPorEtapas(CONSOLIDADA).map((v) => v.diasHastaDespacho)).toEqual([1, 2, 1, 2, 1, 3, 2]);
  });
});

describe('Venta, picking y despacho', () => {
  it('la venta dice la etiqueta de cada día y el despacho es al día siguiente', () => {
    const ventas = ventasPorEtapas(VENTA_PICKING_DESPACHO);
    expect(ventas.map((v) => `${v.venta}:${v.etiqueta}>${v.despacha}`)).toEqual([
      'L:A>M',
      'M:B>W',
      'W:C>J',
      'J:D>V',
      'V:E>S',
      'S:F>D',
      'D:G>L',
    ]);
    // Sin transferencia ni recepción no hay pares para el Reporte ST
    expect(paresPorEtapas(VENTA_PICKING_DESPACHO).pares).toEqual([]);
  });
});

describe('Lo que se avisa', () => {
  it('una etiqueta que no llega a la etapa siguiente se ignora', () => {
    const m = matriz(PTR, [
      ['X', 'A', _, _, _, _, _],
      [_, 'A', _, _, _, _, _],
      [_, _, 'A', _, _, _, _],
    ]);
    expect(avisosPorEtapas(m).ignoradas).toEqual([{ etapa: 0, tipo: 'picking', dia: 'L', etiqueta: 'X' }]);
    // La venta del lunes espera al martes, que sí llega
    expect(ventasPorEtapas(m)[0]).toMatchObject({ espera: 1, diasHastaDespacho: 2 });
  });

  it('una etiqueta repetida fuera de la primera etapa toma la más cercana, y se avisa', () => {
    const m = matriz(PTR, [
      ['A', _, _, _, _, _, _],
      ['A', _, _, 'A', _, _, _],
      [_, 'A', _, _, 'A', _, _],
    ]);
    expect(camino(m, 0, 0, 'A')).toBe('L>L>M');
    expect(avisosPorEtapas(m).avisos).toEqual([
      'La etiqueta A está 2 veces en transferencia (L, J): se toma la más cercana.',
      'La etiqueta A está 2 veces en recepción (M, V): se toma la más cercana.',
    ]);
  });

  it('si las etiquetas de una celda se separan, manda la que llega más tarde', () => {
    const m = matriz(PTR, [
      ['G/A', _, _, _, _, _, _],
      ['G', 'A', _, _, _, _, _],
      [_, 'G', 'A', _, _, _, _],
    ]);
    expect(ventasPorEtapas(m)[0]).toMatchObject({ etiqueta: 'A', diasHastaDespacho: 2 });
    expect(avisosPorEtapas(m).avisos).toEqual(['El L de picking (G/A) se separa: manda la que llega más tarde.']);
  });

  it('el «+N» empuja a otra semana', () => {
    const m = matriz(PTR, [
      ['A', _, _, _, _, _, _],
      ['A', _, _, _, _, _, _],
      ['A+7', _, _, _, _, _, _],
    ]);
    expect(recorrer(m, 0, 0, 'A').tramos.map((t) => t.dias)).toEqual([0, 0, 7]);
  });
});
