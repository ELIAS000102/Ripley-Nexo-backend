import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import { GruposLeadtimeService } from '../../../src/lead_time/grupos.service.js';
import { MallasService } from '../../../src/lead_time/mallas/mallas.service.js';
import { MatricesService } from '../../../src/lead_time/matrices/matrices.service.js';
import { fechasDeVenta, interpretarTienda } from '../../../src/lead_time/matrices/matriz.calculo.js';
import { crearPlantilla } from '../../../src/lead_time/matrices/matriz.plantilla.js';
import type { TipoEtapa } from '../../../src/lead_time/matrices/matriz.etapas.js';
import type { TiendaMalla } from '../../../src/lead_time/matrices/interfaces/matriz.interface.js';
import { supabaseEnMemoria, type Fila } from '../../fixtures/supabase-memoria.js';

/**
 * La estructura de un grupo de matrices (sus etapas) y cómo la guarda cada
 * versión: se lee y se interpreta con la suya, y las de antes, que no la
 * guardaron, con la que tenga hoy el grupo.
 */

const USUARIO = { id: 'u-1', email: 'u@ripley.cl' };
const _ = null;
const PTR: TipoEtapa[] = ['picking', 'transferencia', 'recepcion'];
const PTRD: TipoEtapa[] = ['picking', 'transferencia', 'recepcion', 'despacho'];
const VPD: TipoEtapa[] = ['venta', 'picking', 'despacho'];

// Mall Concepción, tal cual el ST de Chile: picking, transferencia y recepción
const MALL_CONCEPCION: TiendaMalla = {
  codigo: '10002',
  tienda: 'Mall Concepcion',
  desfase: 0,
  transferencia: ['B', 'P-A-11', 'C', 'P-C-28', _, _, 'A'],
  intermedio: ['A', 'B', 'P-A-11', 'C', 'P-C-28', _, _],
  recepcion: ['P-C-28', 'A', 'B', 'P-A-11', 'C', _, _],
};
const vacias = () => Array<string | null>(7).fill(null);
const CON_DESPACHO: TiendaMalla = {
  codigo: '10030',
  tienda: 'Tienda 10030',
  desfase: 0,
  transferencia: vacias(),
  intermedio: vacias(),
  recepcion: vacias(),
  celdas: [
    ['G/A', 'B', 'C', 'D', 'E', 'F', _],
    ['G/A', 'B', 'C', 'D', 'E', _, 'F'],
    ['F', 'G/A', 'B', 'C', 'D', 'E', _],
    ['F', 'G/A', 'B', 'C', 'D', 'E', _],
  ],
};

function montar(etapasDelGrupo: TipoEtapa[] | null = null, versiones: Fila[] = [], detalle: Fila[] = []) {
  const tablas: Record<string, Fila[]> = {
    grupos_leadtime: [
      {
        id: 'g-st',
        pais: 'CL',
        nombre: 'Matriz ST',
        descripcion: '',
        tipo: 'matriz',
        etapas: etapasDelGrupo,
        creado_en: '2026-10-01T00:00:00Z',
      },
      { id: 'g-bt', pais: 'CL', nombre: 'BT', descripcion: '', tipo: 'malla', creado_en: '2026-10-02T00:00:00Z' },
    ],
    matrices: versiones,
    matriz_tiendas: detalle,
    matriz_vigencias: [],
  };
  const supabase = supabaseEnMemoria(tablas);
  const auditoria = { registrarCambio: vi.fn() } as unknown as ContextoPeticion;
  const matrices = new MatricesService(supabase, auditoria);
  const grupos = new GruposLeadtimeService(supabase, auditoria, matrices, new MallasService(supabase, auditoria));
  return { grupos, matrices, tablas };
}

/** Una versión de antes de guardar su estructura: sin `etapas` ni `celdas` */
const VERSION_DE_ANTES: Fila = {
  id: 'mv',
  grupo_id: 'g-st',
  pais: 'CL',
  tipo: 'regular',
  nombre: 'Valle',
  archivo: 'v.xlsx',
  tiendas: 1,
  avisos: [],
  cargado_por: 'u',
  cargado_en: '2026-10-01T00:00:00Z',
};
const DETALLE_DE_ANTES: Fila = {
  version_id: 'mv',
  codigo: MALL_CONCEPCION.codigo,
  tienda: MALL_CONCEPCION.tienda,
  desfase: 0,
  transferencia: MALL_CONCEPCION.transferencia,
  intermedio: MALL_CONCEPCION.intermedio,
  recepcion: MALL_CONCEPCION.recepcion,
};

describe('La estructura del grupo', () => {
  it('se elige al crearlo, con o sin tildes, y al editarlo sin mandarla se queda', async () => {
    const { grupos } = montar();
    const nuevo = await grupos.crear(
      'CL',
      { nombre: 'ST Sur', tipo: 'matriz', etapas: ['Picking', 'Transferencia', 'Recepción'] },
      USUARIO,
    );
    expect(nuevo.etapas).toEqual(PTR);
    const editado = await grupos.actualizar(
      nuevo.id,
      { nombre: 'ST Sur', descripcion: 'otra', tipo: 'matriz' },
      USUARIO,
    );
    expect(editado.etapas).toEqual(PTR);
    // Vacía (o null) vuelve a la de siempre
    expect((await grupos.actualizar(nuevo.id, { nombre: 'ST Sur', tipo: 'matriz', etapas: [] }, USUARIO)).etapas).toBe(
      null,
    );
  });

  it('un grupo de antes no tiene estructura: es la de siempre', async () => {
    const { grupos, tablas } = montar();
    delete tablas.grupos_leadtime[0].etapas;
    expect((await grupos.obtener('g-st')).etapas).toBeNull();
  });

  it('una estructura que no vale, o etapas en un grupo de mallas, no se guardan', async () => {
    const { grupos } = montar();
    await expect(
      grupos.crear('CL', { nombre: 'X', tipo: 'matriz', etapas: ['picking', 'empaque'] }, USUARIO),
    ).rejects.toThrow(/La etapa "empaque" no existe/);
    await expect(
      grupos.crear('CL', { nombre: 'X', tipo: 'matriz', etapas: ['picking', 'otro'] }, USUARIO),
    ).rejects.toThrow(/al menos dos etapas que cuenten/);
    await expect(grupos.crear('CL', { nombre: 'X', tipo: 'malla', etapas: PTR }, USUARIO)).rejects.toThrow(
      /Las etapas son de los grupos de matrices/,
    );
  });
});

describe('Cada versión con su estructura', () => {
  it('se lee y se guarda con la del grupo, y se interpreta con ella', async () => {
    const { grupos, matrices, tablas } = montar(PTR);
    const grupo = await grupos.obtener('g-st');
    const cargada = await matrices.cargar(await crearPlantilla([MALL_CONCEPCION], PTR), 'st.xlsx', grupo, USUARIO);
    expect(cargada.etapas).toEqual(PTR);
    expect(tablas.matrices[0]).toMatchObject({ tipo: 'regular', etapas: PTR });

    const { malla } = await matrices.actual(grupo);
    expect(malla?.etapas).toEqual(PTR);
    // B se pickea el lunes, se transfiere el martes y se recepciona el miércoles
    expect(malla?.tiendas[0].pares.find((p) => p.etiqueta === 'B')).toMatchObject({ transfiere: 'M', recepciona: 'W' });
    expect(await matrices.calcular(grupo, '10002', '2026-10-12')).toMatchObject({
      transferencia: '2026-10-13',
      recepcion: '2026-10-14',
    });
  });

  it('sin estructura en el grupo no se manda la columna (carga igual en una base de antes)', async () => {
    const { grupos, matrices, tablas } = montar();
    const grupo = await grupos.obtener('g-st');
    const cargada = await matrices.cargar(await crearPlantilla([MALL_CONCEPCION]), 'v.xlsx', grupo, USUARIO);
    expect('etapas' in tablas.matrices[0]).toBe(false);
    expect(cargada.etapas).toBeUndefined();
    expect(Object.keys(tablas.matriz_tiendas[0])).not.toContain('celdas');
  });

  it('una versión de antes se lee con la estructura que tenga hoy el grupo', async () => {
    const antes = montar(null, [{ ...VERSION_DE_ANTES }], [{ ...DETALLE_DE_ANTES }]);
    const g = await antes.grupos.obtener('g-st');
    const aLaAntigua = (await antes.matrices.actual(g)).malla!;
    expect(aLaAntigua.etapas).toBeUndefined();
    expect(aLaAntigua.tiendas[0].pares.find((p) => p.etiqueta === 'B')).toMatchObject({ transfiere: 'L' });

    // Al poner al grupo picking, transferencia y recepción, la misma versión se corrige sola
    const ahora = montar(PTR, [{ ...VERSION_DE_ANTES }], [{ ...DETALLE_DE_ANTES }]);
    const conPtr = (await ahora.matrices.actual(await ahora.grupos.obtener('g-st'))).malla!;
    expect(conPtr.etapas).toEqual(PTR);
    expect(conPtr.tiendas[0].etapas).toEqual(PTR);
    expect(conPtr.tiendas[0].pares.find((p) => p.etiqueta === 'B')).toMatchObject({ transfiere: 'M' });
  });

  it('la que guardó la suya no cambia si después cambia el grupo', async () => {
    const { grupos, matrices } = montar(PTR);
    const grupo = await grupos.obtener('g-st');
    await matrices.cargar(await crearPlantilla([MALL_CONCEPCION], PTR), 'st.xlsx', grupo, USUARIO);
    await grupos.actualizar('g-st', { nombre: 'Matriz ST', tipo: 'matriz', etapas: PTRD }, USUARIO);
    const despues = await grupos.obtener('g-st');
    expect(despues.etapas).toEqual(PTRD);
    expect((await matrices.actual(despues)).malla?.etapas).toEqual(PTR);
  });

  it('con una estructura de cuatro etapas, una versión de antes (de tres) se lee a la antigua', async () => {
    const { grupos, matrices } = montar(PTRD, [{ ...VERSION_DE_ANTES }], [{ ...DETALLE_DE_ANTES }]);
    const tienda = (await matrices.actual(await grupos.obtener('g-st'))).malla!.tiendas[0];
    expect(tienda.etapas).toEqual(['transferencia', 'otro', 'recepcion']);
  });

  it('cuatro etapas se guardan en `celdas` y vuelven iguales; el despacho sale de su etapa', async () => {
    const { grupos, matrices, tablas } = montar(PTRD);
    const grupo = await grupos.obtener('g-st');
    await matrices.cargar(await crearPlantilla([CON_DESPACHO], PTRD), 'ptrd.xlsx', grupo, USUARIO);
    expect(tablas.matriz_tiendas[0].celdas).toEqual(CON_DESPACHO.celdas);

    const tienda = (await matrices.actual(grupo)).malla!.tiendas[0];
    expect(tienda.celdas).toEqual(CON_DESPACHO.celdas);
    expect(tienda.ventas.map((v) => v.diasHastaDespacho)).toEqual([1, 1, 1, 1, 1, 2, 2]);

    // La plantilla con datos sale con su estructura y se vuelve a cargar igual
    const plantilla = await matrices.plantilla(grupo, true);
    await matrices.cargar(plantilla, 'otra.xlsx', grupo, USUARIO);
    expect((await matrices.actual(grupo)).malla!.tiendas[0].celdas).toEqual(CON_DESPACHO.celdas);
  });

  it('el lead time del grupo calcula cada tienda con la estructura de su versión', async () => {
    const { grupos } = montar(PTR, [{ ...VERSION_DE_ANTES }], [{ ...DETALLE_DE_ANTES }]);
    const r = await grupos.calcular('g-st', '2026-10-12');
    expect(r.filas[0]).toMatchObject({ codigo: '10002', transferencia: '2026-10-13', recepcion: '2026-10-14' });
  });
});

// Venta, picking y despacho: se pickea el mismo día y se despacha al siguiente
const DIARIA: TiendaMalla = {
  codigo: '20001',
  tienda: 'Tienda 20001',
  desfase: 0,
  transferencia: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
  intermedio: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
  recepcion: ['G', 'A', 'B', 'C', 'D', 'E', 'F'],
};
// En el Cyber, el despacho se va un día más
const DIARIA_CYBER: TiendaMalla = { ...DIARIA, recepcion: ['F', 'G', 'A', 'B', 'C', 'D', 'E'] };

describe('Quien usa la matriz: una fecha por etapa', () => {
  it('la de siempre da su transferencia y su recepción, y cada etapa que cuenta', () => {
    expect(fechasDeVenta(MALL_CONCEPCION, '2026-10-12')).toEqual({
      venta: '2026-10-12',
      transferencia: '2026-10-12',
      recepcion: '2026-10-14',
      despacho: '2026-10-14',
      etiqueta: 'B',
      porEtapa: [
        { etapa: 'transferencia', dia: 'L', fecha: '2026-10-12' },
        { etapa: 'recepcion', dia: 'W', fecha: '2026-10-14' },
      ],
    });
  });

  it('venta, picking y despacho: sin transferencia ni recepción, pero con despacho', () => {
    expect(fechasDeVenta(DIARIA, '2026-10-12', VPD)).toEqual({
      venta: '2026-10-12',
      transferencia: null,
      recepcion: null,
      despacho: '2026-10-13',
      etiqueta: 'A',
      porEtapa: [
        { etapa: 'venta', dia: 'L', fecha: '2026-10-12' },
        { etapa: 'picking', dia: 'L', fecha: '2026-10-12' },
        { etapa: 'despacho', dia: 'M', fecha: '2026-10-13' },
      ],
    });
  });

  it('la semana de la tienda trae cada día de venta por etapa, también sin transferencia', () => {
    const ventas = interpretarTienda(DIARIA, VPD).ventas;
    expect(ventas).toHaveLength(7);
    expect(ventas[0].porEtapa).toEqual([
      { etapa: 'venta', dia: 'L', dias: 0 },
      { etapa: 'picking', dia: 'L', dias: 0 },
      { etapa: 'despacho', dia: 'M', dias: 1 },
    ]);
    expect(interpretarTienda(MALL_CONCEPCION, PTR).ventas[0].porEtapa.map((x) => x.etapa)).toEqual(PTR);
  });

  it('el lead time de un grupo con despacho trae las cuatro etapas', async () => {
    const { grupos, matrices } = montar(PTRD);
    await matrices.cargar(
      await crearPlantilla([CON_DESPACHO], PTRD),
      'ptrd.xlsx',
      await grupos.obtener('g-st'),
      USUARIO,
    );
    const fila = (await grupos.calcular('g-st', '2026-10-12')).filas[0];
    expect(fila.porEtapa?.map((e) => `${e.etapa} ${e.fecha}`)).toEqual([
      'picking 2026-10-12',
      'transferencia 2026-10-12',
      'recepcion 2026-10-13',
      'despacho 2026-10-13',
    ]);
    expect(fila).toMatchObject({ despacho: '2026-10-13', diasHastaDespacho: 1 });
  });

  it('sin recepción, el evento se elige por su despacho', async () => {
    const { grupos, matrices } = montar(VPD);
    const grupo = await grupos.obtener('g-st');
    await matrices.cargar(await crearPlantilla([DIARIA], VPD), 'base.xlsx', grupo, USUARIO);
    const cyber = { tipo: 'evento' as const, nombre: 'Cyber' };
    await matrices.cargar(await crearPlantilla([DIARIA_CYBER], VPD), 'cyber.xlsx', grupo, USUARIO, cyber, {
      desde: '2026-10-14',
      hasta: '2026-10-14',
    });
    // Vendido el lunes 12: con el Cyber se despacha el miércoles 14, dentro de su vigencia
    expect((await grupos.calcular('g-st', '2026-10-12')).filas[0]).toMatchObject({
      usada: 'Cyber',
      despacho: '2026-10-14',
      transferencia: null,
    });
    // Vendido el martes 13: con el Cyber sería el jueves 15, fuera; va con la base
    expect((await grupos.calcular('g-st', '2026-10-13')).filas[0]).toMatchObject({
      usada: 'Valle',
      despacho: '2026-10-14',
    });
    expect(await matrices.calcular(grupo, '20001', '2026-10-12')).toMatchObject({ despacho: '2026-10-13' });
  });

  it('sin ningún día que llegue al final, el motivo nombra sus etapas', async () => {
    const { grupos, matrices } = montar(VPD);
    const grupo = await grupos.obtener('g-st');
    const vacia = { ...DIARIA, recepcion: Array<string | null>(7).fill(null) };
    await matrices.cargar(await crearPlantilla([vacia], VPD), 'vacia.xlsx', grupo, USUARIO);
    expect((await grupos.calcular('g-st', '2026-10-12')).filas[0].error).toBe(
      'No tiene ningún día de venta que llegue a despacho.',
    );
    await expect(matrices.calcular(grupo, '20001', '2026-10-12')).rejects.toThrow(
      'La tienda 20001 no tiene ningún día de venta que llegue a despacho.',
    );
  });
});

describe('Quien usa la matriz: el Reporte ST', () => {
  it('solo cruza grupos con transferencia y recepción', async () => {
    const { grupos, tablas } = montar(VPD);
    const st = await grupos.crear('CL', { nombre: 'ST', tipo: 'matriz', etapas: PTR }, USUARIO);
    const deSiempre = await grupos.crear('CL', { nombre: 'De siempre', tipo: 'matriz' }, USUARIO);
    // Como la base: cada uno con su fecha de creación
    tablas.grupos_leadtime.forEach((g, k) => (g.creado_en ??= `2026-11-0${k}T00:00:00Z`));
    expect((await grupos.gruposDeMatrices('CL')).map((g) => g.id)).toEqual([st.id, deSiempre.id]);
    // Sin pedir uno, el primero que sirve, aunque el de venta – picking – despacho se creara antes
    expect((await grupos.grupoDeMatrices('CL'))?.id).toBe(st.id);
    await expect(grupos.grupoDeMatrices('CL', 'g-st')).rejects.toThrow(
      'El grupo "Matriz ST" no tiene transferencia y recepción: el reporte ST no tiene qué cruzar.',
    );
  });
});
