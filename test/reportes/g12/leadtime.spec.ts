import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import type { FechasDeCodigo, GruposLeadtimeService } from '../../../src/lead_time/grupos.service.js';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../../src/nucleo/contexto/usuario.interface.js';
import { sumarDias } from '../../../src/nucleo/fechas.js';
import { ConfiguracionReportesService } from '../../../src/reportes/comun/configuracion-reportes.service.js';
import { ConfiguracionG12Service } from '../../../src/reportes/g12/configuracion-g12.service.js';
import { configuracionAXlsx } from '../../../src/reportes/g12/configuracion-xlsx.js';
import { CuadrosG12Service } from '../../../src/reportes/g12/cuadros-g12.service.js';
import { configuracionVacia, normalizarConfiguracion } from '../../../src/reportes/g12/g12.validacion.js';
import { HistorialG12Service } from '../../../src/reportes/g12/historial-g12.service.js';
import type {
  ConfiguracionG12,
  FilaReporteG12,
  SimulacionG12,
} from '../../../src/reportes/g12/interfaces/g12.interface.js';
import { buscarEnGrupo, compararFila, horaDeCorte, ventaDe } from '../../../src/reportes/g12/leadtime-g12.js';
import { LeadTimeG12Service } from '../../../src/reportes/g12/leadtime-g12.service.js';
import { supabaseEnMemoria, type Fila } from '../../fixtures/supabase-memoria.js';

/**
 * El apartado Lead Time del G12: la fecha del simulador de cada fila contra la
 * teórica de la matriz o malla del grupo vinculado a su cuadro.
 */

const GRUPO_MATRIZ = '11111111-1111-4111-8111-111111111111';
const GRUPO_MALLA = '22222222-2222-4222-8222-222222222222';
const USUARIO = { id: 'u1', email: 'u@r.pe' } as UsuarioAutenticado;

/** Una simulación con su traza: la venta (instante ISO) y la hora de corte */
function sim(p: Partial<SimulacionG12> & { venta?: string; corte?: string; operador?: string }): SimulacionG12 {
  const { venta, corte, operador, ...resto } = p;
  return {
    servicio: 'RT',
    fecha: null,
    pedido: { servicio: p.servicio ?? 'RT', operador: operador ?? '20027' },
    traza: venta
      ? {
          fechaVenta: venta,
          fechaEntrega: p.fecha ?? null,
          horaCorte: corte ?? '21:00',
          almacen: null,
          operador: null,
          tamano: null,
          bultos: null,
          diasTotales: 0,
          pasos: [],
          recorrido: [
            {
              secuencia: 1,
              origen: '10012',
              origenNombre: 'CD',
              destino: operador ?? '20027',
              destinoNombre: 'Tienda',
              planificacionPicking: null,
              picking: '2026-12-01T05:00:00.000Z',
              transferenciaOpl: null,
              transferencia: '2026-12-02T05:00:00.000Z',
              recepcion: '2026-12-03T05:00:00.000Z',
              despacho: null,
            },
          ],
        }
      : null,
    ...resto,
  };
}

function fila(nombre: string, fecha: string | null, sims: SimulacionG12[], flujo = 'RT'): FilaReporteG12 {
  return {
    nombre,
    esTotal: false,
    flujo,
    fecha,
    leadTime: null,
    unidades: null,
    capacidad: null,
    porcentaje: null,
    estado: 'ok',
    detalle: { simulaciones: sims, agendas: [], capacidadFija: null, avisos: [] },
  };
}

/** Una tienda de una matriz picking – transferencia – recepción: despacho al día siguiente de la venta */
const tienda = (codigo: string, venta: string, dias = 2): FechasDeCodigo => ({
  codigo,
  nombre: `Tienda ${codigo}`,
  usada: 'Regular',
  venta,
  transferencia: sumarDias(venta, 1),
  recepcion: sumarDias(venta, dias),
  porEtapa: [
    { etapa: 'picking', dia: 'L', fecha: venta },
    { etapa: 'transferencia', dia: 'M', fecha: sumarDias(venta, 1) },
    { etapa: 'recepcion', dia: 'W', fecha: sumarDias(venta, dias) },
  ],
  despacho: sumarDias(venta, dias),
  diasHastaDespacho: dias,
});

const MATRIZ = { nombre: 'Matriz ST', tipo: 'matriz' as const };

describe('La hora de corte y el día de venta', () => {
  it('lee la hora de corte de Ripley en HH:MM', () => {
    expect(horaDeCorte('21:00:00')).toBe('21:00');
    expect(horaDeCorte('9:30')).toBe('09:30');
    expect(horaDeCorte('<…>')).toBeNull();
    expect(horaDeCorte(null)).toBeNull();
  });

  it('la venta es la del simulador en la hora del país; pasado el corte, el día siguiente', () => {
    // 12:00 en Lima
    expect(ventaDe(sim({ venta: '2026-12-01T17:00:00.000Z' }), 'PE', 'x').venta).toBe('2026-12-01');
    // 22:00 en Lima del 1, con corte a las 21:00
    const tarde = ventaDe(sim({ venta: '2026-12-02T03:00:00.000Z' }), 'PE', 'x');
    expect(tarde).toEqual({ ventaEn: '2026-12-02T03:00:00.000Z', corte: '21:00', venta: '2026-12-02' });
  });

  it('sin traza, cuando se generó el cuadro y sin corte', () => {
    expect(ventaDe(sim({}), 'PE', '2026-12-01T17:00:00.000Z')).toEqual({
      ventaEn: null,
      corte: null,
      venta: '2026-12-01',
    });
  });
});

describe('Una fila comparada', () => {
  const venta = '2026-12-01T17:00:00.000Z';
  const teoricas = [tienda('20027', '2026-12-01')];

  it('la misma fecha: OK, con cada etapa teórica junto a la del recorrido', () => {
    const f = compararFila(
      fila('San Isidro', '2026-12-03', [sim({ fecha: '2026-12-03', venta })]),
      'PE',
      'x',
      MATRIZ,
      teoricas,
    );
    expect(f).toMatchObject({
      codigo: '20027',
      nombre: 'Tienda 20027',
      corte: '21:00',
      venta: '2026-12-01',
      teorica: '2026-12-03',
      simulada: '2026-12-03',
      desfase: 0,
      estado: 'ok',
      usada: 'Regular',
      motivo: null,
    });
    expect(f.etapas).toEqual([
      { etapa: 'picking', teorica: '2026-12-01', simulada: '2026-12-01' },
      { etapa: 'transferencia', teorica: '2026-12-02', simulada: '2026-12-02' },
      { etapa: 'recepcion', teorica: '2026-12-03', simulada: '2026-12-03' },
      { etapa: 'despacho', teorica: '2026-12-03', simulada: null },
    ]);
  });

  it('después: ATRASO; antes: ADELANTO', () => {
    const atraso = compararFila(
      fila('A', '2026-12-05', [sim({ fecha: '2026-12-05', venta })]),
      'PE',
      'x',
      MATRIZ,
      teoricas,
    );
    expect(atraso).toMatchObject({ desfase: 2, estado: 'atraso' });
    const adelanto = compararFila(
      fila('A', '2026-12-02', [sim({ fecha: '2026-12-02', venta })]),
      'PE',
      'x',
      MATRIZ,
      teoricas,
    );
    expect(adelanto).toMatchObject({ desfase: -1, estado: 'adelanto' });
  });

  it('sin fecha del simulador: SIN FECHA, con lo que dijo Ripley', () => {
    const f = compararFila(
      fila('A', null, [sim({ mensaje: 'Ripley no devolvió ninguna fecha' })]),
      'PE',
      '2026-12-01T17:00:00.000Z',
      MATRIZ,
      teoricas,
    );
    expect(f).toMatchObject({ teorica: '2026-12-03', estado: 'sin_fecha', motivo: 'Ripley no devolvió ninguna fecha' });
  });

  it('un código que no está en el grupo: SIN TEÓRICA, y por qué', () => {
    const f = compararFila(
      fila('A', '2026-12-03', [sim({ fecha: '2026-12-03', venta, operador: '99999' })]),
      'PE',
      'x',
      MATRIZ,
      teoricas,
    );
    expect(f).toMatchObject({ estado: 'sin_teorica', motivo: 'La tienda 99999 no está en el grupo "Matriz ST".' });
  });

  it('una tienda que no da fechas y un grupo que no se pudo calcular, también', () => {
    const sinFechas = compararFila(fila('A', '2026-12-03', [sim({ fecha: '2026-12-03', venta })]), 'PE', 'x', MATRIZ, [
      { codigo: '20027', nombre: 'X', error: 'No tiene ningún día de transferencia con recepción.' },
    ]);
    expect(sinFechas).toMatchObject({
      estado: 'sin_teorica',
      motivo: 'No tiene ningún día de transferencia con recepción.',
    });
    const caido = compararFila(
      fila('A', '2026-12-03', [sim({ fecha: '2026-12-03', venta })]),
      'PE',
      'x',
      MATRIZ,
      'Sin base',
    );
    expect(caido).toMatchObject({ estado: 'sin_teorica', motivo: 'Sin base' });
  });

  it('con varios servicios, el que dio la fecha de la fila (Pickup: RE antes que RT)', () => {
    const f = compararFila(
      fila(
        'A',
        '2026-12-04',
        [
          sim({ servicio: 'RE', fecha: null, operador: '11111' }),
          sim({ servicio: 'RT', fecha: '2026-12-04', venta, operador: '20027' }),
        ],
        'RT',
      ),
      'PE',
      'x',
      MATRIZ,
      teoricas,
    );
    expect(f).toMatchObject({ flujo: 'RT', codigo: '20027', estado: 'atraso', desfase: 1 });
  });
});

describe('Buscar en una malla', () => {
  const malla = (codigo: string): FechasDeCodigo => {
    const [opl, servicio] = codigo.split('/');
    return { codigo, opl, servicio, nombre: `OPL ${opl}`, despacho: '2026-12-04', usada: 'Regular' };
  };

  it('por la OPL; con varios flujos, el del servicio de la fila', () => {
    const lista = [malla('4014/S'), malla('4014/OP'), malla('1401/S')];
    expect(buscarEnGrupo(lista, 'malla', '1401', 'S', 'BT').encontrado?.codigo).toBe('1401/S');
    expect(buscarEnGrupo(lista, 'malla', '4014', 'OP', 'BT').encontrado?.codigo).toBe('4014/OP');
    expect(buscarEnGrupo(lista, 'malla', '04014', 'S', 'BT').encontrado?.codigo).toBe('4014/S');
    expect(buscarEnGrupo(lista, 'malla', '4014', 'DD', 'BT')).toEqual({
      encontrado: null,
      motivo: 'La OPL 4014 tiene varios flujos en "BT" (S, OP) y ninguno es DD.',
    });
    expect(buscarEnGrupo(lista, 'malla', '7777', 'S', 'BT').motivo).toBe('La OPL 7777 no está en el grupo "BT".');
  });
});

describe('El grupo de Lead time en la configuración', () => {
  const conGrupo = (clave: string, id: unknown) => {
    const c = { ...configuracionVacia(), resumen: [] } as unknown as { componentes: Array<Record<string, unknown>> };
    c.componentes.find((x) => x.clave === clave)!.grupoLeadtimeId = id;
    return normalizarConfiguracion(c as never);
  };

  it('solo en los cuadros con simulación, y con un id de verdad', () => {
    expect(conGrupo('pickup_lima', GRUPO_MATRIZ).errores).toEqual([]);
    expect(
      conGrupo('pickup_lima', GRUPO_MATRIZ.toUpperCase()).configuracion.componentes.find(
        (c) => c.clave === 'pickup_lima',
      )?.grupoLeadtimeId,
    ).toBe(GRUPO_MATRIZ);
    expect(conGrupo('store_to_store', GRUPO_MATRIZ).errores).toEqual([
      'Store to store: no tiene simulación, así que no se compara con un grupo de Lead time.',
    ]);
    expect(conGrupo('sfs', 'matriz-st').errores).toEqual([
      'Ship from store: "matriz-st" no es el id de un grupo de Lead time.',
    ]);
    // null: quitarlo; sin la clave: no se toca
    expect(conGrupo('sfs', null).configuracion.componentes.find((c) => c.clave === 'sfs')).toHaveProperty(
      'grupoLeadtimeId',
      null,
    );
    expect(normalizarConfiguracion(configuracionVacia()).configuracion.componentes[0]).not.toHaveProperty(
      'grupoLeadtimeId',
    );
  });
});

/** Supabase en memoria con la configuración y lo generado, y los grupos de mentira */
function montar(config: ConfiguracionG12 | null, cuadros: Fila[] = []) {
  const tablas: Record<string, Fila[]> = {
    reportes: config
      ? [{ tipo: 'g12', pais: 'PE', configuracion: config, actualizado_por: 'u@r.pe', actualizado_en: 'v1' }]
      : [],
    g12_cuadros: cuadros,
    g12_actualizaciones: [],
  };
  const supabase = supabaseEnMemoria(tablas);
  const calcular = vi.fn(async (id: string, fecha: string) => ({
    filas: id === GRUPO_MATRIZ ? [tienda('20027', fecha), tienda('20030', fecha, 3)] : [],
  }));
  const grupos = {
    delPais: async () => [
      {
        id: GRUPO_MATRIZ,
        pais: 'PE',
        nombre: 'Matriz ST',
        descripcion: '',
        tipo: 'matriz',
        etapas: null,
        creadoEn: 'x',
      },
      {
        id: GRUPO_MALLA,
        pais: 'PE',
        nombre: 'BT Provincia',
        descripcion: '',
        tipo: 'malla',
        etapas: null,
        creadoEn: 'x',
      },
    ],
    calcular,
  } as unknown as GruposLeadtimeService;
  const cuadrosG12 = new CuadrosG12Service(supabase);
  const configuracion = new ConfiguracionG12Service(
    new ConfiguracionReportesService(supabase),
    { registrarCambio: vi.fn() } as unknown as ContextoPeticion,
    cuadrosG12,
    new HistorialG12Service(supabase),
    undefined,
    undefined,
    grupos,
  );
  return { tablas, calcular, configuracion, leadTime: new LeadTimeG12Service(configuracion, cuadrosG12, grupos) };
}

function configConPickup(grupo?: string | null): ConfiguracionG12 {
  const c = { ...configuracionVacia(), resumen: [] };
  const pickup = c.componentes.find((x) => x.clave === 'pickup_lima')!;
  pickup.filas = [{ nombre: 'San Isidro' }, { nombre: 'Miraflores' }];
  pickup.bloques = [
    {
      tipo: 'simulacion',
      items: [
        { fila: 'San Isidro', campos: { servicio: 'RT', operador: '20027', region: 'Lima', distrito: 'San Isidro' } },
        { fila: 'Miraflores', campos: { servicio: 'RT', operador: '20030', region: 'Lima', distrito: 'Miraflores' } },
      ],
    },
  ];
  if (grupo !== undefined) pickup.grupoLeadtimeId = grupo;
  return c;
}

describe('Guardar e importar el grupo de cada cuadro', () => {
  it('se guarda si es del país; sin la clave se queda el guardado; null lo quita', async () => {
    const { configuracion, tablas } = montar(configConPickup(GRUPO_MATRIZ));
    const guardado = () =>
      (tablas.reportes[0].configuracion as ConfiguracionG12).componentes.find((c) => c.clave === 'pickup_lima')!;

    // Sin la clave (un Excel o un panel de antes): se queda
    await configuracion.guardar('PE', configConPickup() as never, USUARIO);
    expect(guardado().grupoLeadtimeId).toBe(GRUPO_MATRIZ);

    await configuracion.guardar('PE', configConPickup(GRUPO_MALLA) as never, USUARIO);
    expect(guardado().grupoLeadtimeId).toBe(GRUPO_MALLA);

    await configuracion.guardar('PE', configConPickup(null) as never, USUARIO);
    expect(guardado()).not.toHaveProperty('grupoLeadtimeId');

    await expect(
      configuracion.guardar('PE', configConPickup('33333333-3333-4333-8333-333333333333') as never, USUARIO),
    ).rejects.toThrow(
      new BadRequestException('Pickup in store - Lima: el grupo de Lead time vinculado no existe en PE.'),
    );
  });

  it('cambiar el grupo no olvida lo generado del cuadro', async () => {
    const { configuracion } = montar(configConPickup(GRUPO_MATRIZ));
    const r = await configuracion.guardar('PE', configConPickup(GRUPO_MALLA) as never, USUARIO);
    expect(r.cuadrosCambiados).toEqual([]);
  });

  it('el Excel lo lleva por nombre y al importar vuelve a su id', async () => {
    const { configuracion } = montar(null);
    const original = normalizarConfiguracion(configConPickup(GRUPO_MATRIZ)).configuracion;
    const xlsx = await configuracionAXlsx(
      original,
      'PE',
      new Date(),
      undefined,
      new Map([[GRUPO_MATRIZ, 'Matriz ST']]),
    );

    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(xlsx as unknown as ArrayBuffer);
    const hoja = libro.getWorksheet('Lead time')!;
    expect((hoja.getRow(2).values as unknown[]).slice(1)).toEqual(['Despacho domicilio', '']);
    const pickup = [...Array(hoja.rowCount).keys()]
      .map((i) => (hoja.getRow(i + 1).values as unknown[]).slice(1))
      .find((v) => v[0] === 'Pickup in store - Lima');
    expect(pickup).toEqual(['Pickup in store - Lima', 'Matriz ST']);
    // Solo los cuadros con simulación (con los dos de la Site to store GV y el DD Courrier BT, 2026-12-11)
    expect(hoja.rowCount).toBe(1 + 10);

    const importada = await configuracion.importar(xlsx, 'PE');
    expect(importada.errores).toEqual([]);
    const comp = (k: string) => importada.configuracion.componentes.find((c) => c.clave === k)!;
    expect(comp('pickup_lima').grupoLeadtimeId).toBe(GRUPO_MATRIZ);
    expect(comp('sfs').grupoLeadtimeId).toBeNull();

    // Un nombre que no existe se dice
    hoja.getRow(2).getCell(2).value = 'Matriz inventada';
    const mala = await configuracion.importar(Buffer.from(await libro.xlsx.writeBuffer()), 'PE');
    expect(mala.errores).toEqual(['Lead time: no hay ningún grupo de Lead time llamado "Matriz inventada" en PE.']);

    // Sin la hoja (un Excel de antes): sin la clave, y al guardar se queda la guardada
    libro.removeWorksheet(hoja.id);
    const antigua = await configuracion.importar(Buffer.from(await libro.xlsx.writeBuffer()), 'PE');
    expect(antigua.configuracion.componentes.find((c) => c.clave === 'pickup_lima')).not.toHaveProperty(
      'grupoLeadtimeId',
    );
  });
});

describe('El apartado Lead Time', () => {
  const generado = '2026-12-01T17:00:00.000Z';
  const cuadroPickup = (filas: FilaReporteG12[]): Fila => ({
    pais: 'PE',
    clave: 'pickup_lima',
    hoy: '2026-12-01',
    generado,
    componente: { clave: 'pickup_lima', titulo: 'Pickup in store - Lima', receta: 'simulada', filas, total: {} },
    peticiones: [],
    actualizacion_id: null,
    usuario_email: null,
  });

  it('compara cada fila del cuadro vinculado; los demás dicen qué les falta', async () => {
    const venta = '2026-12-01T17:00:00.000Z';
    const { leadTime, calcular } = montar(configConPickup(GRUPO_MATRIZ), [
      cuadroPickup([
        fila('San Isidro', '2026-12-03', [sim({ fecha: '2026-12-03', venta, operador: '20027' })]),
        fila('Miraflores', '2026-12-03', [sim({ fecha: '2026-12-03', venta, operador: '20030' })]),
        { ...fila('Total', null, []), esTotal: true },
      ]),
    ]);

    const r = await leadTime.comparar('PE');
    expect(r.cuadros.map((c) => c.clave)).toEqual([
      'dd_lima',
      'sfs',
      'pickup_lima',
      'pickup_provincia',
      'sts_lima',
      'sts_provincia',
      'dd_troncal',
      'sg_lima',
      'sg_provincia',
      'dd_courier_bt',
    ]);
    const pickup = r.cuadros.find((c) => c.clave === 'pickup_lima')!;
    expect(pickup.grupo).toEqual({ id: GRUPO_MATRIZ, nombre: 'Matriz ST', tipo: 'matriz' });
    expect(pickup.aviso).toBeNull();
    expect(pickup.filas.map((f) => [f.fila, f.teorica, f.simulada, f.estado])).toEqual([
      ['San Isidro', '2026-12-03', '2026-12-03', 'ok'],
      ['Miraflores', '2026-12-04', '2026-12-03', 'adelanto'],
    ]);
    expect(pickup.conteo).toEqual({ ok: 1, atraso: 0, adelanto: 1, sin_fecha: 0, sin_teorica: 0 });
    // Un solo cálculo del grupo para ese día de venta
    expect(calcular).toHaveBeenCalledTimes(1);
    expect(calcular).toHaveBeenCalledWith(GRUPO_MATRIZ, '2026-12-01');

    expect(r.cuadros.find((c) => c.clave === 'sfs')!.aviso).toBe('Sin grupo de Lead time: vincúlalo en Configuración.');
  });

  it('un grupo que ya no existe o un cuadro sin generar se avisa', async () => {
    const borrado = montar(configConPickup('44444444-4444-4444-8444-444444444444'));
    expect((await borrado.leadTime.comparar('PE')).cuadros.find((c) => c.clave === 'pickup_lima')!.aviso).toBe(
      'El grupo de Lead time vinculado ya no existe: elige otro en Configuración.',
    );
    const sinGenerar = montar(configConPickup(GRUPO_MATRIZ));
    const c = (await sinGenerar.leadTime.comparar('PE')).cuadros.find((x) => x.clave === 'pickup_lima')!;
    expect(c).toMatchObject({ grupo: { nombre: 'Matriz ST' }, aviso: 'Todavía no se ha generado: actualiza el G12.' });
  });

  it('la configuración trae los grupos del país para elegir', async () => {
    const { configuracion } = montar(null);
    expect((await configuracion.leer('PE')).gruposLeadtime).toEqual([
      { id: GRUPO_MATRIZ, nombre: 'Matriz ST', tipo: 'matriz' },
      { id: GRUPO_MALLA, nombre: 'BT Provincia', tipo: 'malla' },
    ]);
  });
});
