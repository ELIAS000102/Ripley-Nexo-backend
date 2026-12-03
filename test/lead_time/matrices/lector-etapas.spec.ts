import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { leerMatriz } from '../../../src/lead_time/matrices/matriz.lector.js';
import { crearPlantilla } from '../../../src/lead_time/matrices/matriz.plantilla.js';
import type { TipoEtapa } from '../../../src/lead_time/matrices/matriz.etapas.js';
import type { TiendaMalla } from '../../../src/lead_time/matrices/interfaces/matriz.interface.js';

/**
 * Leer y escribir el Excel de una matriz según la estructura del grupo:
 * picking – transferencia – recepción (ST de Chile), con despacho, y venta –
 * picking – despacho. La de siempre tiene sus pruebas en matriz.spec.ts.
 */

const _ = null;
const D = ['L', 'M', 'W', 'J', 'V', 'S', 'D'];
const PTR: TipoEtapa[] = ['picking', 'transferencia', 'recepcion'];
const PTRD: TipoEtapa[] = ['picking', 'transferencia', 'recepcion', 'despacho'];
const VPD: TipoEtapa[] = ['venta', 'picking', 'despacho'];

const MALL_CONCEPCION: TiendaMalla = {
  codigo: '10002',
  tienda: 'Mall Concepcion',
  desfase: 0,
  transferencia: ['B', 'P-A-11', 'C', 'P-C-28', _, _, 'A'],
  intermedio: ['A', 'B', 'P-A-11', 'C', 'P-C-28', _, _],
  recepcion: ['P-C-28', 'A', 'B', 'P-A-11', 'C', _, _],
};
const vacias = () => Array<string | null>(7).fill(null);
const conDespacho = (codigo: string, celdas: (string | null)[][]): TiendaMalla => ({
  codigo,
  tienda: `Tienda ${codigo}`,
  desfase: 0,
  transferencia: vacias(),
  intermedio: vacias(),
  recepcion: vacias(),
  celdas,
});
const CONSOLIDADA = conDespacho('10030', [
  ['G/A', 'B', 'C', 'D', 'E', 'F', _],
  ['F/G/A', _, 'B/C', _, 'D/E', _, _],
  [_, 'F/G/A', _, 'B/C', _, 'D/E', _],
  [_, 'F/G/A', _, 'B/C', _, 'D/E', _],
]);
// Tres bloques se guardan en los campos de siempre, aunque sean venta, picking y despacho
const DIARIA: TiendaMalla = {
  codigo: '20001',
  tienda: 'Tienda 20001',
  desfase: 0,
  transferencia: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
  intermedio: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
  recepcion: ['G', 'A', 'B', 'C', 'D', 'E', 'F'],
};

/** Un libro como el Excel de la operación: títulos opcionales en la fila 1 y el encabezado debajo */
async function libro(
  filas: unknown[][],
  opciones: { titulos?: string[]; encabezado?: unknown[]; combinar?: string[] } = {},
) {
  const wb = new ExcelJS.Workbook();
  const hoja = wb.addWorksheet('Matriz');
  if (opciones.titulos) hoja.addRow(['', '', '', ...opciones.titulos.flatMap((t) => [t, '', '', '', '', '', ''])]);
  hoja.addRow(opciones.encabezado ?? ['Código', 'Tienda', 'Desfase', ...D, ...D, ...D]);
  for (const f of filas) hoja.addRow(f);
  for (const rango of opciones.combinar ?? []) hoja.mergeCells(rango);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const fila = (
  codigo: string,
  bloques: (string | null)[][],
  desfase: number | null = 0,
  tienda = `Tienda ${codigo}`,
) => [codigo, tienda, ...(desfase === null ? [] : [desfase]), ...bloques.flat().map((v) => v ?? '')];

describe('La plantilla según la estructura', () => {
  it('picking, transferencia y recepción: sus títulos, y se vuelve a leer igual', async () => {
    const plantilla = await crearPlantilla([MALL_CONCEPCION], PTR);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(plantilla as unknown as ArrayBuffer);
    const hoja = wb.getWorksheet('Matriz')!;
    expect([hoja.getCell('D1').value, hoja.getCell('K1').value, hoja.getCell('R1').value]).toEqual([
      'PICKING — día de venta',
      'TRANSFERENCIA — admite +N',
      'RECEPCIÓN — admite +N',
    ]);

    const r = await leerMatriz(plantilla, PTR);
    expect(r.errores).toEqual([]);
    expect(r.tiendas).toEqual([MALL_CONCEPCION]);
  });

  it('con despacho no lleva desfase, y sus cuatro bloques se leen en `celdas`', async () => {
    const plantilla = await crearPlantilla([CONSOLIDADA], PTRD);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(plantilla as unknown as ArrayBuffer);
    const hoja = wb.getWorksheet('Matriz')!;
    expect([hoja.getCell('C2').value, hoja.getCell('X1').value, hoja.getCell('AD2').value]).toEqual([
      'L',
      'DESPACHO — admite +N',
      'D',
    ]);

    const r = await leerMatriz(plantilla, PTRD);
    expect(r.errores).toEqual([]);
    expect(r.tiendas).toEqual([CONSOLIDADA]);
  });

  it('venta, picking y despacho', async () => {
    const r = await leerMatriz(await crearPlantilla([DIARIA], VPD), VPD);
    expect([r.errores, r.avisos, r.tiendas]).toEqual([[], [], [DIARIA]]);
  });
});

describe('Leer el Excel de la operación según la estructura', () => {
  it('la matriz ST de Chile tal cual, con picking delante', async () => {
    const r = await leerMatriz(
      await libro(
        [
          fila(
            '10002',
            [MALL_CONCEPCION.transferencia, MALL_CONCEPCION.intermedio, MALL_CONCEPCION.recepcion],
            0,
            'Mall Concepcion',
          ),
        ],
        { titulos: ['PICKING', 'TRANSFERENCIA', 'RECEPCIÓN'] },
      ),
      PTR,
    );
    expect(r.errores).toEqual([]);
    expect(r.tiendas).toEqual([MALL_CONCEPCION]);
  });

  it('con despacho, la columna Desfase es opcional', async () => {
    const bloques = CONSOLIDADA.celdas!;
    const encabezado = ['Código', 'Tienda', 'Desfase', ...D, ...D, ...D, ...D];
    const conDesfase = await leerMatriz(await libro([fila('10030', bloques, 2)], { encabezado }), PTRD);
    const sinDesfase = await leerMatriz(
      await libro([fila('10030', bloques, null)], { encabezado: ['Código', 'Tienda', ...D, ...D, ...D, ...D] }),
      PTRD,
    );
    expect([conDesfase.errores, conDesfase.tiendas[0].desfase]).toEqual([[], 2]);
    expect([sinDesfase.errores, sinDesfase.tiendas]).toEqual([[], [CONSOLIDADA]]);
  });

  it('un bloque cuyo título dice otra etapa es un error: la estructura del grupo no es esa', async () => {
    const r = await leerMatriz(
      await libro(
        [fila('10002', [MALL_CONCEPCION.transferencia, MALL_CONCEPCION.intermedio, MALL_CONCEPCION.recepcion])],
        {
          titulos: ['PICKING', 'TRANSFERENCIA', 'RECEPCIÓN'],
        },
      ),
    );
    expect(r.tiendas).toEqual([]);
    expect(r.errores).toEqual([
      'El bloque 1 (columnas D–J) dice "PICKING" y el grupo espera TRANSFERENCIA. Revisa la estructura del grupo.',
      'El bloque 2 (columnas K–Q) dice "TRANSFERENCIA" y el grupo espera OTRO. Revisa la estructura del grupo.',
    ]);
  });

  it('los títulos de la plantilla de siempre no obligan: se lee con la estructura del grupo', async () => {
    const r = await leerMatriz(await crearPlantilla([MALL_CONCEPCION]), PTR);
    expect([r.errores, r.tiendas]).toEqual([[], [MALL_CONCEPCION]]);
  });

  it('un bloque de días de más dice que la estructura no cuadra', async () => {
    const r = await leerMatriz(
      await libro([fila('10030', CONSOLIDADA.celdas!)], {
        encabezado: ['Código', 'Tienda', 'Desfase', ...D, ...D, ...D, ...D],
      }),
      PTR,
    );
    expect(r.errores).toEqual([
      'Después de la columna X sigue otro bloque de días: el grupo espera 3 (picking, transferencia, recepción). Revisa la estructura del grupo.',
    ]);
  });

  it('una celda combinada sobre varios días cuenta solo el primero, y se avisa', async () => {
    const bloques = [
      ['A', _, _, _, _, _, _],
      ['A', _, _, _, _, _, _],
      [_, 'A', _, _, _, _, _],
    ];
    const r = await leerMatriz(await libro([fila('10050', bloques)], { combinar: ['K2:M2'] }), PTR);
    expect(r.tiendas[0].intermedio).toEqual(['A', _, _, _, _, _, _]);
    expect(r.avisos).toEqual([
      'Fila 2 (10050 Tienda 10050): "A" está en celdas combinadas (K a M): cuenta solo el lunes, la primera.',
    ]);
  });

  it('un "+N" en la primera etapa es un error; en las demás vale', async () => {
    const malo = await leerMatriz(
      await libro([
        fila('10050', [
          ['A+7', _, _, _, _, _, _],
          ['A', _, _, _, _, _, _],
          ['A', _, _, _, _, _, _],
        ]),
      ]),
      PTR,
    );
    expect(malo.errores).toEqual([
      'Fila 2 (10050 Tienda 10050): "A+7" en la columna D (picking): el "+N" no va en la primera etapa.',
    ]);
    const bueno = await leerMatriz(
      await libro([
        fila('10050', [
          ['A', _, _, _, _, _, _],
          ['A+1', _, _, _, _, _, _],
          ['A+7', _, _, _, _, _, _],
        ]),
      ]),
      PTR,
    );
    expect(bueno.errores).toEqual([]);
  });

  it('lo que no llega a la etapa siguiente, lo repetido y lo que se separa se avisa', async () => {
    const r = await leerMatriz(
      await libro([
        fila('10050', [
          ['X', 'G/A', _, _, _, _, _],
          [_, 'G', 'A', _, 'A', _, _],
          [_, _, 'G', 'A', _, _, _],
        ]),
      ]),
      PTR,
    );
    expect(r.errores).toEqual([]);
    expect(r.avisos).toEqual([
      '10050 Tienda 10050: el lunes de picking (X) no llega a transferencia y se ignora.',
      '10050 Tienda 10050: La etiqueta A está 2 veces en transferencia (W, V): se toma la más cercana.',
      '10050 Tienda 10050: El M de picking (G/A) se separa: manda la que llega más tarde.',
    ]);
  });
});
