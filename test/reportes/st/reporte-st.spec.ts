import { BadGatewayException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { CapacityByDay } from '../../../src/ripley/interfaces/ripley.interface.js';
import { interpretarTienda } from '../../../src/lead_time/matrices/matriz.calculo.js';
import type { MatricesService } from '../../../src/lead_time/matrices/matrices.service.js';
import type { FechasDeCodigo, GruposLeadtimeService } from '../../../src/lead_time/grupos.service.js';
import type { TiendaMalla } from '../../../src/lead_time/matrices/interfaces/matriz.interface.js';
import type { RecepcionService } from '../../../src/agendas/recepcion/recepcion.service.js';
import type { TransferenciaAgendasService } from '../../../src/agendas/transferencia/transferencia-agendas.service.js';
import type { PickingService } from '../../../src/agendas/picking/picking.service.js';
import type {
  ConfiguracionSt,
  MallaDeTienda,
  PeticionSt,
  TiendaCfgSt,
} from '../../../src/reportes/st/interfaces/reporte-st.interface.js';
import {
  aConfiguracionActual,
  firmaPicking,
  firmaRecepcion,
  firmaSimulacion,
  firmaTransferencia,
  normalizarConfiguracionSt,
  vinculosDeLeadtime,
} from '../../../src/reportes/st/configuracion-st.js';
import { configuracionStAXlsx, xlsxAConfiguracionSt } from '../../../src/reportes/st/configuracion-st-xlsx.js';
import { DatosStService, type FilaIdsSt } from '../../../src/reportes/st/datos-st.service.js';
import { diaDeVenta, horaEnPais } from '../../../src/nucleo/fechas.js';
import { ConfiguracionStService, idsElegidos, resumenIds } from '../../../src/reportes/st/configuracion-st.service.js';
import { fechaTeorica } from '../../../src/reportes/st/reporte-st.service.js';
import {
  aplicarBloqueos,
  cruzarAgendas,
  diaDeLaSemana,
  mallaDeTienda,
  porFecha,
  recepcionDe,
  totalizar,
  transferenciasDe,
  type MallaUsada,
} from '../../../src/reportes/st/reporte-st.calculo.js';
import { ReporteStService } from '../../../src/reportes/st/reporte-st.service.js';
import type { SimulacionService } from '../../../src/simulacion/simulacion.service.js';

/**
 * El reporte ST: cómo se cruzan la agenda de recepción y la de transferencia
 * de una tienda con la matriz de valle, y cómo aguanta el reporte los fallos.
 *
 * Las tiendas son las de los casos que validó la operación: Mall Concepción
 * (transfiere el lunes con "B" y recepciona el miércoles) y Punta Arenas
 * (transfiere el jueves y recepciona con "A+7").
 */

const _ = null;
const fila = (
  codigo: string,
  tienda: string,
  transferencia: (string | null)[],
  recepcion: (string | null)[],
): TiendaMalla => ({ codigo, tienda, desfase: 0, transferencia, intermedio: [_, _, _, _, _, _, _], recepcion });

const MALL_CONCEPCION = mallaDeTienda(
  interpretarTienda(
    fila(
      '10002',
      'Mall Concepcion',
      ['B', 'P-A-11', 'C', 'P-C-28', _, _, 'A'],
      ['P-C-28', 'A', 'B', 'P-A-11', 'C', _, _],
    ),
  ),
);
const PUNTA_ARENAS = mallaDeTienda(
  interpretarTienda(fila('10096', 'Punta Arenas', [_, _, _, 'A', _, _, _], ['A+7', _, _, _, _, _, _])),
);

/** La malla de valle de una tienda, con su nombre */
const valle = (t: MallaDeTienda): MallaUsada => ({ nombre: 'Valle', tienda: t });

/** Un día como lo devuelve Ripley: medianoche de Chile en UTC */
const dia = (fecha: string, assigned: number, occupied: number, active = true): CapacityByDay => ({
  day: `${fecha}T03:00:00.000Z`,
  assigned,
  occupied,
  active,
});

describe('El cruce con la matriz de valle', () => {
  it('el día de la semana sale como lo escribe la matriz', () => {
    expect(['2026-10-12', '2026-10-14', '2026-10-15', '2026-10-18'].map(diaDeLaSemana)).toEqual(['L', 'W', 'J', 'D']);
  });

  it('una transferencia lleva a la recepción de su pareja', () => {
    const recepciones = porFecha([dia('2026-10-14', 1120, 300)]);
    expect(recepcionDe('2026-10-12', valle(MALL_CONCEPCION), recepciones)).toEqual({
      fecha: '2026-10-14',
      etiqueta: 'B',
      malla: 'Valle',
      dia: { fecha: '2026-10-14', activa: true, asignado: 1120, utilizado: 300, disponible: 820, porcentaje: 27 },
    });
  });

  it('el "+N" de la recepción se suma: Punta Arenas transfiere el jueves 15 y recepciona el lunes 26', () => {
    const recepciones = porFecha([dia('2026-10-26', 500, 0, false)]);
    expect(recepcionDe('2026-10-15', valle(PUNTA_ARENAS), recepciones)).toMatchObject({
      fecha: '2026-10-26',
      etiqueta: 'A',
      dia: { activa: false },
    });
  });

  it('un día que no transfiere según la matriz no lleva a ninguna recepción, y sin matriz tampoco', () => {
    expect(recepcionDe('2026-10-12', valle(PUNTA_ARENAS), new Map())).toBeNull();
    expect(recepcionDe('2026-10-12', null, new Map())).toBeNull();
  });

  it('la recepción que no está en la agenda se dice como día sin dato', () => {
    expect(recepcionDe('2026-10-12', valle(MALL_CONCEPCION), new Map())).toEqual({
      fecha: '2026-10-14',
      etiqueta: 'B',
      malla: 'Valle',
      dia: null,
    });
  });

  it('al revés: qué transferencias alimentan una recepción', () => {
    const transferencias = porFecha([dia('2026-10-15', 80, 10)]);
    const soloValle = (t: MallaDeTienda): [MallaUsada[], () => MallaUsada] => [[valle(t)], () => valle(t)];
    expect(transferenciasDe('2026-10-26', ...soloValle(PUNTA_ARENAS), transferencias)).toEqual([
      { fecha: '2026-10-15', etiqueta: 'A', malla: 'Valle', dia: expect.objectContaining({ disponible: 70 }) },
    ]);
    expect(
      transferenciasDe('2026-10-14', ...soloValle(MALL_CONCEPCION), new Map()).map((v) => `${v.fecha} ${v.etiqueta}`),
    ).toEqual(['2026-10-12 B']);
    expect(transferenciasDe('2026-10-17', ...soloValle(MALL_CONCEPCION), new Map())).toEqual([]);
  });

  it('cruzar alinea los días con las fechas del reporte y deja null donde no hay día', () => {
    const r = cruzarAgendas(
      ['2026-10-12', '2026-10-13'],
      () => valle(MALL_CONCEPCION),
      [valle(MALL_CONCEPCION)],
      porFecha([dia('2026-10-14', 10, 0)]),
      porFecha([dia('2026-10-12', 5, 5)]),
    );
    expect(r.recepcion).toEqual([null, null]);
    expect(r.transferencia[0]).toMatchObject({
      porcentaje: 100,
      disponible: 0,
      malla: 'Valle',
      recepcion: { fecha: '2026-10-14', malla: 'Valle', dia: { asignado: 10 } },
    });
    expect(r.transferencia[1]).toBeNull();
  });

  it('con un evento en vigencia, ese día se cruza con su malla y el resto con la de valle', () => {
    // En el evento, Mall Concepción recepciona lo del lunes ("B") el jueves, no el miércoles
    const CYBER = mallaDeTienda(
      interpretarTienda(fila('10002', 'Mall Concepcion', ['B', _, _, _, _, _, _], [_, _, _, 'B', _, _, _])),
    );
    const cyber: MallaUsada = { nombre: 'Cyber', tienda: CYBER };
    const mallaEn = (f: string) => (f >= '2026-10-12' && f <= '2026-10-18' ? cyber : valle(MALL_CONCEPCION));
    const candidatas = [valle(MALL_CONCEPCION), cyber];
    const recepciones = porFecha([dia('2026-10-14', 100, 0), dia('2026-10-15', 100, 0), dia('2026-10-21', 100, 0)]);
    const transferencias = porFecha([dia('2026-10-12', 50, 0), dia('2026-10-19', 50, 0)]);

    const r = cruzarAgendas(['2026-10-12', '2026-10-19'], mallaEn, candidatas, recepciones, transferencias);
    // El lunes 12 (Cyber) va al jueves 15; el lunes 19 (valle) al miércoles 21
    expect(r.transferencia.map((d) => [d?.malla, d?.recepcion?.fecha, d?.recepcion?.malla])).toEqual([
      ['Cyber', '2026-10-15', 'Cyber'],
      ['Valle', '2026-10-21', 'Valle'],
    ]);
    // Y al revés: el jueves 15 lo alimenta el lunes 12 del evento; el miércoles 14 no lo alimenta
    // nadie, porque el lunes 12 se cruzó con el evento y no con la de valle
    expect(
      transferenciasDe('2026-10-15', candidatas, mallaEn, transferencias).map((v) => `${v.fecha} ${v.malla}`),
    ).toEqual(['2026-10-12 Cyber']);
    expect(transferenciasDe('2026-10-14', candidatas, mallaEn, transferencias)).toEqual([]);
    expect(
      transferenciasDe('2026-10-21', candidatas, mallaEn, transferencias).map((v) => `${v.fecha} ${v.malla}`),
    ).toEqual(['2026-10-19 Valle']);
  });

  it('sin asignado no hay porcentaje, y lo usado de más deja el disponible en negativo', () => {
    const [vacio, pasado] = [...porFecha([dia('2026-10-12', 0, 0), dia('2026-10-13', 10, 12)]).values()];
    expect([vacio.porcentaje, pasado.porcentaje, pasado.disponible]).toEqual([null, 120, -2]);
  });

  it('los totales solo suman los días abiertos', () => {
    const abiertos = [...porFecha([dia('2026-10-12', 100, 40)]).values()];
    const cerrados = [...porFecha([dia('2026-10-12', 900, 0, false)]).values()];
    expect(totalizar(['2026-10-12', '2026-10-13'], [abiertos, cerrados, [null]])).toEqual([
      { fecha: '2026-10-12', asignado: 100, utilizado: 40, disponible: 60, porcentaje: 40, abiertas: 1 },
      { fecha: '2026-10-13', asignado: 0, utilizado: 0, disponible: 0, porcentaje: null, abiertas: 0 },
    ]);
  });
});

describe('Los inventarios y feriados, encima de la fecha de Lead time', () => {
  it('una recepción en inventario o feriado se corre al siguiente día que la tienda recepciona', () => {
    const bloqueos = [
      { codigo: '10002', tipo: 'inventario' as const, desde: '2026-10-14', hasta: '2026-10-14' },
      { codigo: '10002', tipo: 'feriado' as const, desde: '2026-10-15', hasta: '2026-10-15' },
    ];
    // Mall Concepción recepciona L, M, W, J, V. El miércoles 14 es inventario → el jueves 15, que es feriado → el viernes 16
    expect(aplicarBloqueos('2026-10-14', ['L', 'M', 'W', 'J', 'V'], bloqueos)).toEqual({
      fecha: '2026-10-16',
      ajuste: { tipo: 'inventario', desde: '2026-10-14', hasta: '2026-10-14', original: '2026-10-14' },
    });
    // Punta Arenas solo recepciona los lunes: un feriado el lunes 26 la manda al lunes 2
    expect(
      aplicarBloqueos(
        '2026-10-26',
        ['L'],
        [{ codigo: '10096', tipo: 'feriado', desde: '2026-10-26', hasta: '2026-10-26' }],
      ).fecha,
    ).toBe('2026-11-02');
    expect(aplicarBloqueos('2026-10-20', ['L'], bloqueos)).toEqual({ fecha: '2026-10-20', ajuste: null });
  });
});

/** Una tienda de la configuración, escrita con códigos y nombres */
const tiendaCfg = (codigo: string, extra: Partial<TiendaCfgSt> = {}): TiendaCfgSt => ({
  codigo,
  nombre: `Tienda ${codigo}`,
  agendaRecepcion: `Recepción ${codigo}`,
  origen: '10095',
  agendaTransferencia: `CD a ${codigo}`,
  region: 'Magallanes',
  provincia: '',
  distrito: 'Punta Arenas',
  ...extra,
});

describe('La configuración, con códigos y nombres como el G12', () => {
  it('se limpia, se completa y dice cada error con su grupo y su tienda', () => {
    const ok = normalizarConfiguracionSt({
      grupos: [
        {
          nombre: ' Sur ',
          recepcionDesde: '2',
          tiendas: [{ ...tiendaCfg('10096'), nombre: ' Punta Arenas ', recepcionDesde: 7 } as TiendaCfgSt],
        },
      ],
      simulacion: { almacen: '10095', sku: '2000123', metodo: 'rt', servicio: 'st' },
    });
    expect(ok.errores).toEqual([]);
    expect(ok.configuracion).toMatchObject({
      version: 4,
      grupoLeadtimeId: null,
      simulacion: { almacen: '10095', sku: '2000123', metodo: 'RT', servicio: 'ST', canal: 'TVI' },
      grupos: [{ nombre: 'Sur', tiendas: [{ codigo: '10096', nombre: 'Punta Arenas' }] }],
    });
    // Las semanas y el «recepción desde» ya no van en la configuración: todo se lee desde hoy
    expect(ok.configuracion).not.toHaveProperty('semanas');
    expect(ok.configuracion.grupos[0]).not.toHaveProperty('recepcionDesde');
    expect(ok.configuracion.grupos[0].tiendas[0]).not.toHaveProperty('recepcionDesde');

    const mal = normalizarConfiguracionSt({
      grupos: [
        { nombre: 'RM', tiendas: [tiendaCfg('10002', { agendaRecepcion: '' })] },
        { nombre: 'rm', tiendas: [tiendaCfg('10002', { origen: 'CD' })] },
      ],
      bloqueos: [{ codigo: '10002', tipo: 'vacaciones', desde: '2026-10-20', hasta: '2026-10-19' }],
    });
    expect(mal.errores).toEqual([
      'RM, tienda 10002: falta la agenda de recepción.',
      'El grupo "rm" está dos veces.',
      'rm, tienda 10002: el origen de la transferencia es el código de la sucursal (10095).',
      'La tienda 10002 está en "RM" y en "rm": solo puede estar en uno.',
      'Inventarios y feriados, fila 1: el tipo es "inventario" o "feriado".',
      'Inventarios y feriados, fila 1: termina antes de empezar.',
    ]);
  });

  it('los pickings van aparte, cada uno con sus tiendas; la de antes los traía en cada tienda', () => {
    const { configuracion, errores } = normalizarConfiguracionSt({
      grupos: [],
      pickingRt: [
        { grupo: ' RM ', codigo: '10012', nombre: 'Parque Arauco', agenda: 'Tienda 10012' },
        { grupo: 'RM', codigo: '10012', nombre: 'Otra vez', agenda: 'X' },
      ],
      pickingDt: [{ grupo: '', codigo: '1', nombre: '', agenda: '' }],
    });
    expect(configuracion.pickingRt[0]).toEqual({
      grupo: 'RM',
      codigo: '10012',
      nombre: 'Parque Arauco',
      agenda: 'Tienda 10012',
    });
    expect(errores).toEqual([
      'Picking RT: la tienda 10012 está dos veces.',
      'Picking DT, tienda 1: el código son de 3 a 6 cifras.',
      'Picking DT, tienda 1: falta el nombre.',
      'Picking DT, tienda 1: falta la agenda.',
    ]);

    // La v2: las agendas RT y DT de cada tienda del ST pasan a sus listas, con el grupo de la tienda
    const v2 = {
      version: 2,
      semanas: 4,
      grupos: [
        {
          nombre: 'RM',
          recepcionDesde: 1,
          tiendas: [{ ...tiendaCfg('10012'), agendaRt: 'Tienda 10012', agendaDt: '' }],
        },
      ],
    };
    const { configuracion: v4 } = aConfiguracionActual(v2);
    expect(v4.version).toBe(4);
    expect(v4.pickingRt).toEqual([{ grupo: 'RM', codigo: '10012', nombre: 'Tienda 10012', agenda: 'Tienda 10012' }]);
    expect(v4.pickingDt).toEqual([]);
    expect(v4.grupos[0].tiendas[0]).not.toHaveProperty('agendaRt');
    expect(v4).not.toHaveProperty('semanas');
  });

  it('la de antes (ids elegidos en el panel) pasa a códigos y nombres, y sus ids quedan como semillas', () => {
    const { configuracion, semillas } = aConfiguracionActual({
      cd: { codigo: '10095' },
      simulacion: { sku: '2000123', metodo: 'RT', servicio: 'ST' },
      grupos: [
        {
          nombre: 'Sur',
          recepcionDesde: 2,
          tiendas: [
            {
              codigo: '10096',
              nombre: 'Punta Arenas',
              recepcion: { scheduleId: 'r-1', capacityId: 'cr-1', nombre: 'Recepción PA', servicio: 'ST' },
              transferencia: {
                scheduleId: 't-1',
                capacityId: 'ct-1',
                nombre: 'CD a PA',
                origen: { code: '10095', nombre: 'Fulfillment' },
                destino: { code: '10096', nombre: 'Punta Arenas' },
              },
              lugar: { region: 'Magallanes', comuna: 'Punta Arenas' },
            },
          ],
        },
      ],
    });
    const t = configuracion.grupos[0].tiendas[0];
    expect(t).toEqual({
      codigo: '10096',
      nombre: 'Punta Arenas',
      agendaRecepcion: 'Recepción PA',
      origen: '10095',
      agendaTransferencia: 'CD a PA',
      region: 'Magallanes',
      provincia: '',
      distrito: 'Punta Arenas',
    });
    expect(configuracion.simulacion).toEqual({
      almacen: '10095',
      sku: '2000123',
      metodo: 'RT',
      servicio: 'ST',
      canal: 'TVI',
    });
    expect(semillas.get(firmaRecepcion(t))).toMatchObject({ capacityId: 'cr-1' });
    expect(semillas.get(firmaTransferencia(t))).toMatchObject({ capacityId: 'ct-1', origen: { code: '10095' } });
    // La de ahora se lee tal cual
    expect(aConfiguracionActual(configuracion).configuracion).toBe(configuracion);
  });

  it('se exporta a Excel y se vuelve a importar igual (los ids en gris se ignoran)', async () => {
    const c: ConfiguracionSt = {
      version: 4,
      grupoLeadtimeId: 'a0000000-0000-4000-8000-000000000001',
      horaCorte: '22:00',
      simulacion: { almacen: '10095', sku: '2000123', metodo: 'RT', servicio: 'ST', canal: 'TVI' },
      bloqueos: [{ codigo: '10096', tipo: 'feriado', desde: '2026-12-08', hasta: '2026-12-08', nota: 'Inmaculada' }],
      grupos: [
        { nombre: 'RM', tiendas: [tiendaCfg('10002', { region: '', distrito: '' })] },
        // Sur usa su propio grupo de Lead time; RM, el general
        {
          nombre: 'Sur',
          grupoLeadtimeId: 'a0000000-0000-4000-8000-000000000002',
          tiendas: [tiendaCfg('10096', { provincia: 'Magallanes' })],
        },
      ],
      pickingRt: [{ grupo: 'RM', codigo: '10002', nombre: 'Tienda 10002', agenda: 'Tienda 10002' }],
      pickingDt: [],
    };
    const LEADTIMES = new Map([
      ['a0000000-0000-4000-8000-000000000001', 'Matriz ST'],
      ['a0000000-0000-4000-8000-000000000002', 'Matriz provincia'],
    ]);
    const ids = new Map([
      [firmaRecepcion(c.grupos[0].tiendas[0]), { scheduleId: 'r-1', capacityId: 'cr-1', nombre: 'x', servicio: null }],
    ]);
    const xlsx = await configuracionStAXlsx(c, 'CL', LEADTIMES, ids);
    const leido = await xlsxAConfiguracionSt(xlsx);
    expect(leido.grupoLeadtime).toBe('Matriz ST');
    expect(leido.grupos.map((g) => g.leadtime)).toEqual(['', 'Matriz provincia']);
    // El servicio pasa los nombres a ids
    const servicio = new ConfiguracionStService(
      {} as never,
      {} as never,
      { registrarCambio: () => undefined } as never,
      { gruposDeMatrices: async () => [...LEADTIMES].map(([id, nombre]) => ({ id, nombre })) } as never,
    );
    const { configuracion, errores } = await servicio.importar('CL', xlsx);
    expect(errores).toEqual([]);
    expect(configuracion).toEqual(c);
  });
});

describe('La fecha teórica, de Lead time', () => {
  const mallas = {
    valle: new Map([['10096', PUNTA_ARENAS]]),
    eventos: [],
    info: { cargada: true, base: 'Valle', grupo: { id: 'g', nombre: 'Matriz ST' }, eventos: [] },
  };
  const lt = (extra: Partial<FechasDeCodigo> = {}): FechasDeCodigo => ({
    codigo: '10096',
    nombre: 'Punta Arenas',
    usada: 'Valle',
    venta: '2026-10-12',
    transferencia: '2026-10-15',
    recepcion: '2026-10-26',
    despacho: '2026-10-27',
    diasHastaDespacho: 15,
    ...extra,
  });

  it('es la de Lead time para una venta de hoy; un inventario corre la recepción y el despacho con ella', () => {
    expect(fechaTeorica('10096', lt(), mallas, [], null)).toEqual({
      malla: 'Valle',
      transferencia: '2026-10-15',
      recepcionTeorica: '2026-10-26',
      ajuste: null,
      despachoTeorico: '2026-10-27',
      avisoTeorica: null,
    });
    // Inventario el lunes 26: Punta Arenas solo recepciona los lunes → el 2; el despacho, un día después
    const corrida = fechaTeorica(
      '10096',
      lt(),
      mallas,
      [{ codigo: '10096', tipo: 'inventario', desde: '2026-10-26', hasta: '2026-10-27' }],
      null,
    );
    expect([corrida.recepcionTeorica, corrida.despachoTeorico, corrida.ajuste?.original]).toEqual([
      '2026-11-02',
      '2026-11-03',
      '2026-10-26',
    ]);
  });

  it('dice por qué no la hay', () => {
    expect(fechaTeorica('10096', undefined, mallas, [], null).avisoTeorica).toBe(
      'La tienda no está en las matrices de Lead time ("Matriz ST").',
    );
    expect(
      fechaTeorica(
        '10096',
        lt({ error: 'No tiene ningún día de transferencia con recepción.', recepcion: undefined }),
        mallas,
        [],
        null,
      ),
    ).toMatchObject({
      malla: 'Valle',
      avisoTeorica: 'No tiene ningún día de transferencia con recepción.',
    });
    expect(fechaTeorica('10096', lt(), mallas, [], 'No se pudo calcular el Lead time: x').avisoTeorica).toMatch(
      /No se pudo calcular/,
    );
  });
});

describe('El reporte', () => {
  const HOY = '2026-10-12';
  const grupoSt = {
    id: 'g-st',
    pais: 'CL',
    nombre: 'Matriz ST',
    descripcion: '',
    tipo: 'matriz',
    creadoEn: '2026-10-01T00:00:00Z',
  };

  function montar(
    opciones: {
      guardados?: Map<string, FilaIdsSt>;
      recepcion?: () => Promise<unknown>;
      simular?: () => Promise<unknown>;
    } = {},
  ) {
    const catalogos = {
      capacidadesDeRecepcion: vi.fn(
        opciones.recepcion ?? (async () => ({ capacityByDayArray: [dia('2026-10-26', 300, 100)] })),
      ),
      capacidadesDeTransferencia: vi.fn(async () => ({ capacityByDayArray: [dia('2026-10-15', 200, 20)] })),
      oficinaExacta: vi.fn(async (code: string) => ({ id: `of-${code}`, code })),
      capacidadesDePicking: vi.fn(async (id: string) => ({
        capacityByDayArray: id.startsWith('rt-') ? [dia('2026-10-12', 40, 10), dia('2026-10-13', 40, 40)] : [],
      })),
    };
    const matrices = {
      baseVigente: async () => ({
        cabecera: { archivo: 'matriz.xlsx', cargadoEn: '2026-10-08T10:00:00Z' },
        porCodigo: new Map([
          [
            '10096',
            interpretarTienda(fila('10096', 'Punta Arenas', [_, _, _, 'A', _, _, _], ['A+7', _, _, _, _, _, _])),
          ],
        ]),
      }),
      eventosConVigencia: async () => [],
    } as unknown as MatricesService;
    const gruposLeadtime = {
      grupoDeMatrices: async () => grupoSt,
      calcular: vi.fn(async () => ({
        filas: [
          {
            codigo: '10096',
            nombre: 'Punta Arenas',
            usada: 'Valle',
            venta: HOY,
            transferencia: '2026-10-15',
            recepcion: '2026-10-26',
            despacho: '2026-10-26',
            diasHastaDespacho: 14,
          },
        ],
      })),
    } as unknown as GruposLeadtimeService;
    const recepciones = {
      listarAgendasPorOficina: vi.fn(async (codigo: string) => [
        { scheduleId: `r-${codigo}`, capacityId: `cr-${codigo}`, nombre: `Recepción ${codigo}`, typeOfService: 'ST' },
        { scheduleId: 'r-otra', capacityId: 'cr-otra', nombre: 'Recepción Express', typeOfService: 'ST' },
      ]),
    };
    const transferencias = {
      listarAgendas: vi.fn(async (f: { destinos: string[] }) => [
        {
          scheduleId: `t-${f.destinos[0]}`,
          capacityId: `ct-${f.destinos[0]}`,
          nombre: `CD a ${f.destinos[0]}`,
          typeOfService: 'ST',
          origen: { code: '10095', nombre: 'Fulfillment' },
          destino: { code: f.destinos[0], nombre: 'Tienda' },
        },
      ]),
    };
    const simulacion = {
      listarRegiones: vi.fn(async () => [{ id: 'r-12', nombre: 'Magallanes' }]),
      regionDetalle: vi.fn(async () => ({
        id: 'r-12',
        name: 'Magallanes',
        provinces: [{ name: 'Magallanes', communes: [{ id: 'c-pa', name: 'Punta Arenas', code: '12101' }] }],
      })),
      resolverProductos: vi.fn(async () => [{ sku: '2000123', quantity: '1' }]),
      simularResuelto: vi.fn(
        opciones.simular ??
          (async () => ({
            resultados: [
              {
                typeOfService: 'ST',
                agenda: 'ST Punta Arenas',
                opciones: [{ fechaEntrega: '2026-11-04T05:00:00Z' }, { fechaEntrega: '2026-11-06T05:00:00Z' }],
              },
            ],
            errores: [],
            mensaje: '',
          })),
      ),
    };
    const pickings = {
      listarAgendasPorOficina: vi.fn(async (codigo: string) => [
        { scheduleId: `rt-${codigo}`, nombre: `Tienda ${codigo}`, typeOfService: 'RT' },
        { scheduleId: `dt-${codigo}`, nombre: `Tienda ${codigo}`, typeOfService: 'DT' },
      ]),
    };
    const datos = {
      cargarIds: vi.fn(async () => opciones.guardados ?? new Map()),
      guardarIds: vi.fn(async () => undefined),
    };
    const servicio = new ReporteStService(
      catalogos as unknown as CatalogosRipleyService,
      matrices,
      gruposLeadtime,
      recepciones as unknown as RecepcionService,
      transferencias as unknown as TransferenciaAgendasService,
      simulacion as unknown as SimulacionService,
      datos as unknown as DatosStService,
      pickings as unknown as PickingService,
    );
    return { servicio, catalogos, recepciones, transferencias, simulacion, datos, pickings, gruposLeadtime };
  }
  const configuracion = (extra: Partial<ConfiguracionSt> = {}): ConfiguracionSt => ({
    version: 4,
    grupoLeadtimeId: 'g-st',
    simulacion: { almacen: '10095', sku: '2000123', metodo: 'RT', servicio: 'ST', canal: 'TVI' },
    bloqueos: [{ codigo: '10096', tipo: 'inventario', desde: '2026-10-26', hasta: '2026-10-27' }],
    grupos: [{ nombre: 'Sur', tiendas: [tiendaCfg('10096', { nombre: 'Punta Arenas' })] }],
    pickingRt: [],
    pickingDt: [],
    ...extra,
  });

  it('la primera vez busca las agendas por su nombre, guarda los ids y arma el reporte', async () => {
    const m = montar();
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion(),
      hoy: HOY,
      semanas: 3,
      usuarioEmail: 'u@ripley.cl',
    });

    // Desde hoy, las semanas que se pidieron al actualizar
    expect(r.parametros).toMatchObject({ hoy: '2026-10-12', semanas: 3 });
    expect(r.parametros.fechas).toHaveLength(21);
    expect(r.parametros.fechas[0]).toBe('2026-10-12');
    expect(m.catalogos.capacidadesDeRecepcion).toHaveBeenCalledWith('cr-10096', 'CL', '12-10-2026');
    // Todas las capacidades se piden de hoy en adelante
    expect(m.catalogos.capacidadesDeTransferencia).toHaveBeenCalledWith('ct-10096', 'CL', '12-10-2026');
    const t = r.grupos[0].tiendas[0];
    expect(t.transferencia.dias[3]).toMatchObject({
      fecha: '2026-10-15',
      malla: 'Valle',
      recepcion: { fecha: '2026-10-26', etiqueta: 'A' },
    });
    expect(t.recepcion.dias[14]).toMatchObject({ fecha: '2026-10-26', transferencias: [{ fecha: '2026-10-15' }] });
    // Lead time da el 26, que es inventario: pasa al lunes 2. El simulador da el 4
    expect(t.fechas).toMatchObject({
      malla: 'Valle',
      recepcionTeorica: '2026-11-02',
      despachoTeorico: '2026-11-02',
      despachoReal: '2026-11-04',
      agendaReal: 'ST Punta Arenas',
      difReal: 2,
      ltDias: 23,
    });
    expect(m.simulacion.simularResuelto).toHaveBeenCalledWith(
      expect.objectContaining({
        almacen: { id: 'of-10095', code: '10095' },
        courier: { id: 'of-10096', code: '10096' },
        deliveryMethod: 'RT',
        typeOfServiceCode: 'ST',
      }),
    );
    const guardados = m.datos.guardarIds.mock.calls[0] as unknown as [string, FilaIdsSt[]];
    expect(guardados[1].map((f) => f.tipo).sort()).toEqual(['recepcion', 'simulacion', 'transferencia']);
    expect(r.cobertura).toMatchObject({ tiendas: 1, fallidas: [], caida: false, idsGuardados: 0, idsConsultados: 2 });
    expect(r.usuarioEmail).toBe('u@ripley.cl');
  });

  describe('Lead time general o por grupo de tiendas', () => {
    /** Punta Arenas en las dos mallas: en la de Lima transfiere el jueves; en la de provincia, el martes */
    const conDos = () => {
      const m = montar();
      const grupos: Record<string, unknown> = {
        lima: { ...grupoSt, id: 'lima', nombre: 'ST lima' },
        prov: { ...grupoSt, id: 'prov', nombre: 'ST provincia' },
      };
      const tabla = { lima: [_, _, _, 'A', _, _, _], prov: [_, 'A', _, _, _, _, _] } as Record<string, Celda[]>;
      const recepcion = { lima: '2026-10-26', prov: '2026-10-19' } as Record<string, string>;
      Object.assign(m.gruposLeadtime, {
        grupoDeMatrices: vi.fn(async (_pais: string, id?: string) => grupos[id ?? 'lima']),
        calcular: vi.fn(async (id: string) => ({
          filas: ['10096', '10097'].map((codigo) => ({
            codigo,
            nombre: codigo,
            usada: 'Valle',
            venta: HOY,
            transferencia: '2026-10-13',
            recepcion: recepcion[id],
            despacho: recepcion[id],
            diasHastaDespacho: 7,
          })),
        })),
      });
      Object.assign((m.servicio as unknown as { matrices: object }).matrices, {
        baseVigente: vi.fn(async (g: { id: string }) => ({
          cabecera: { archivo: `${g.id}.xlsx`, cargadoEn: '2026-10-08T10:00:00Z' },
          porCodigo: new Map(
            ['10096', '10097'].map((codigo) => [
              codigo,
              interpretarTienda(fila(codigo, codigo, tabla[g.id], ['A+7', _, _, _, _, _, _])),
            ]),
          ),
        })),
      });
      return m;
    };
    type Celda = string | null;
    const generar = (m: ReturnType<typeof conDos>, extra: Partial<ConfiguracionSt>) =>
      m.servicio.generar({
        pais: 'CL',
        hoy: HOY,
        semanas: 3,
        configuracion: configuracion({ bloqueos: [], grupoLeadtimeId: null, ...extra }),
      });
    const LIMA = { nombre: 'LIMA', tiendas: [tiendaCfg('10096')] };
    const PROVINCIA = { nombre: 'PROVINCIA', tiendas: [tiendaCfg('10097')] };

    it('cada grupo se cruza con su malla y sale con su fecha teórica', async () => {
      const m = conDos();
      const r = await generar(m, {
        grupos: [
          { ...LIMA, grupoLeadtimeId: 'lima' },
          { ...PROVINCIA, grupoLeadtimeId: 'prov' },
        ],
      });
      const [lima, provincia] = r.grupos.map((g) => g.tiendas[0]);
      // El jueves 15 solo transfiere la de Lima, aunque las dos tengan capacidad ese día
      expect(lima.transferencia.dias[3]?.recepcion).toMatchObject({ fecha: '2026-10-26' });
      expect(provincia.transferencia.dias[3]?.recepcion ?? null).toBeNull();
      expect(lima.fechas.recepcionTeorica).toBe('2026-10-26');
      expect(provincia.fechas.recepcionTeorica).toBe('2026-10-19');
      expect(r.malla.grupos).toEqual([
        { id: 'lima', nombre: 'ST lima', de: ['LIMA'] },
        { id: 'prov', nombre: 'ST provincia', de: ['PROVINCIA'] },
      ]);
      expect(r.malla.aviso).toBeUndefined();
      expect(r.malla.cargada).toBe(true);
    });

    it('con el general, todas las tiendas usan el mismo y se lee una sola vez', async () => {
      const m = conDos();
      const r = await generar(m, { grupoLeadtimeId: 'prov', grupos: [LIMA, PROVINCIA] });
      expect(r.grupos.map((g) => g.tiendas[0].fechas.recepcionTeorica)).toEqual(['2026-10-19', '2026-10-19']);
      expect(r.malla).toMatchObject({ grupo: { nombre: 'ST provincia' }, archivo: 'prov.xlsx' });
      expect(r.malla.grupos).toBeUndefined();
      expect(m.gruposLeadtime.calcular).toHaveBeenCalledTimes(1);
    });

    it('el de un grupo manda sobre el general; sin ninguno, se avisa de qué grupo es', async () => {
      const con = await generar(conDos(), {
        grupoLeadtimeId: 'lima',
        grupos: [LIMA, { ...PROVINCIA, grupoLeadtimeId: 'prov' }],
      });
      expect(con.grupos.map((g) => g.tiendas[0].fechas.recepcionTeorica)).toEqual(['2026-10-26', '2026-10-19']);

      const sin = await generar(conDos(), { grupos: [LIMA, { ...PROVINCIA, grupoLeadtimeId: 'prov' }] });
      expect(sin.malla.aviso).toBe(
        'LIMA: Sin grupo de Lead time vinculado: se usa "ST lima". Vincúlalo en la configuración.',
      );
    });

    it('si el Lead time de un grupo falla, el otro sale igual', async () => {
      const m = conDos();
      const calcular = vi.mocked(m.gruposLeadtime.calcular as (id: string) => Promise<unknown>);
      const bien = calcular.getMockImplementation()!;
      calcular.mockImplementation(async (id: string) => {
        if (id === 'prov') throw new Error('sin versión');
        return bien(id);
      });
      const r = await generar(m, {
        grupos: [
          { ...LIMA, grupoLeadtimeId: 'lima' },
          { ...PROVINCIA, grupoLeadtimeId: 'prov' },
        ],
      });
      expect(r.grupos[0].tiendas[0].fechas.recepcionTeorica).toBe('2026-10-26');
      expect(r.grupos[1].tiendas[0].fechas.avisoTeorica).toMatch(/sin versión/);
      expect(r.cobertura.fallidas).toEqual([
        { codigo: '—', agenda: 'leadtime', error: 'PROVINCIA: No se pudo calcular el Lead time: sin versión' },
      ]);
    });

    it('los vínculos no se repiten, y un grupo sin tiendas no cuenta', () => {
      expect(
        vinculosDeLeadtime({
          grupoLeadtimeId: 'a',
          grupos: [
            LIMA,
            { ...PROVINCIA, grupoLeadtimeId: 'a' },
            { nombre: 'Vacío', grupoLeadtimeId: 'b', tiendas: [] },
          ],
        }),
      ).toEqual([{ id: 'a', grupos: ['LIMA', 'PROVINCIA'] }]);
      expect(vinculosDeLeadtime({ grupoLeadtimeId: 'a', grupos: [] })).toEqual([{ id: 'a', grupos: [] }]);
    });

    it('al guardar, el de cada grupo tiene que ser de matrices del país', async () => {
      const servicio = new ConfiguracionStService(
        {} as never,
        {} as never,
        {} as never,
        {
          gruposDeMatrices: async () => [{ id: 'a0000000-0000-4000-8000-000000000001', nombre: 'ST lima' }],
        } as never,
      );
      const guardar = (id: string) =>
        servicio.guardar(
          'PE',
          { grupos: [{ nombre: 'PROVINCIA', grupoLeadtimeId: id, tiendas: [tiendaCfg('20001')] }] },
          { id: 'u' } as never,
        );
      await expect(guardar('a0000000-0000-4000-8000-000000000009')).rejects.toThrow(
        /PROVINCIA: el grupo de Lead time no es de este país/,
      );
      await expect(guardar('cualquiera')).rejects.toThrow(/su grupo de Lead time no es válido/);
    });
  });

  it('con los ids guardados va directo a las capacidades: no vuelve a buscar agendas ni lugares', async () => {
    const t = tiendaCfg('10096');
    const ahora = '2026-10-10T00:00:00Z';
    const guardados = new Map<string, FilaIdsSt>([
      [
        firmaRecepcion(t),
        {
          firma: firmaRecepcion(t),
          tipo: 'recepcion',
          ids: { scheduleId: 'r', capacityId: 'cr-guardada', nombre: 'Recepción 10096', servicio: 'ST' },
          consultadoEn: ahora,
        },
      ],
      [
        firmaTransferencia(t),
        {
          firma: firmaTransferencia(t),
          tipo: 'transferencia',
          ids: { scheduleId: 't', capacityId: 'ct-guardada', nombre: 'CD a 10096', servicio: 'ST' },
          consultadoEn: ahora,
        },
      ],
      [
        firmaSimulacion(t, '10095'),
        {
          firma: firmaSimulacion(t, '10095'),
          tipo: 'simulacion',
          ids: {
            regionId: 'r-12',
            region: 'Magallanes',
            comunaId: 'c-pa',
            comuna: 'Punta Arenas',
            oficina: { id: 'of-10096', code: '10096' },
            almacen: { id: 'of-10095', code: '10095' },
          },
          consultadoEn: ahora,
        },
      ],
    ]);
    const m = montar({ guardados });
    const r = await m.servicio.generar({ pais: 'CL', configuracion: configuracion(), hoy: HOY });
    expect(m.recepciones.listarAgendasPorOficina).not.toHaveBeenCalled();
    expect(m.transferencias.listarAgendas).not.toHaveBeenCalled();
    expect(m.simulacion.listarRegiones).not.toHaveBeenCalled();
    expect(m.catalogos.capacidadesDeRecepcion).toHaveBeenCalledWith('cr-guardada', 'CL', '12-10-2026');
    expect(r.cobertura).toMatchObject({ idsGuardados: 2, idsConsultados: 0 });
    expect(m.datos.guardarIds).toHaveBeenCalledWith('CL', []);
  });

  it('una agenda que no existe se dice con las que hay; lo que falta configurar no cuenta como fallo', async () => {
    const m = montar();
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({
        simulacion: null,
        grupos: [{ nombre: 'Sur', tiendas: [tiendaCfg('10096', { agendaRecepcion: 'Recepción Navidad' })] }],
      }),
      hoy: HOY,
    });
    const t = r.grupos[0].tiendas[0];
    expect(t.recepcion.error).toBe(
      'La oficina 10096 no tiene la agenda de recepción "Recepción Navidad". Hay: Recepción 10096, Recepción Express.',
    );
    expect(t.recepcion.dias.every((d) => d === null)).toBe(true);
    expect(t.fechas.avisoReal).toMatch(/Falta configurar la simulación/);
    expect(r.cobertura.fallidas.map((f) => f.agenda)).toEqual(['recepcion']);
  });

  it('si la API corporativa deja de responder, no se sigue preguntando', async () => {
    const caida = new BadGatewayException(
      'La API corporativa respondió 503: la de CHILE no está respondiendo ahora mismo.',
    );
    const tiendas = ['10001', '10002', '10003', '10004', '10005'].map((c) =>
      tiendaCfg(c, { region: '', distrito: '' }),
    );
    const m = montar({
      recepcion: async () => {
        throw caida;
      },
    });
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({ grupos: [{ nombre: 'RM', tiendas }] }),
      hoy: HOY,
    });
    expect(r.cobertura.caida).toBe(true);
    // Solo el primer lote, de tres tiendas, llega a pedir la recepción
    expect(m.catalogos.capacidadesDeRecepcion).toHaveBeenCalledTimes(3);
    expect(r.grupos[0].tiendas[4].recepcion.error).toMatch(/No se consultó/);
  });

  it('lee el picking RT y DT aparte de las tiendas del ST, por nombre y servicio, y los suma por grupo', async () => {
    const m = montar();
    const tienda = tiendaCfg('10096', { nombre: 'Punta Arenas', agendaTransferencia: '' });
    const pasos: string[] = [];
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({
        grupos: [{ nombre: 'Sur', tiendas: [tienda] }],
        pickingRt: [{ grupo: 'Sur', codigo: '10096', nombre: 'Punta Arenas', agenda: 'Tienda 10096' }],
        pickingDt: [{ grupo: '', codigo: '10096', nombre: 'Punta Arenas', agenda: 'Tienda 10096' }],
      }),
      hoy: HOY,
      avance: ({ hechas, grupo }) => {
        pasos.push(`${hechas} ${grupo}`);
        return true;
      },
    });
    expect(pasos).toEqual(['1 Sur', '2 Picking RT', '3 Picking DT']);
    expect(m.catalogos.capacidadesDePicking).toHaveBeenCalledWith('rt-10096', 'CL', '12-10-2026');
    expect(m.catalogos.capacidadesDePicking).toHaveBeenCalledWith('dt-10096', 'CL', '12-10-2026');
    const rt = r.picking!.pickingRt;
    // Los pickings, en días desde hoy (7 por defecto)
    expect(r.picking).toMatchObject({ hoy: '2026-10-12', dias: 7 });
    expect(r.picking!.fechas).toHaveLength(7);
    expect(rt.grupos[0].tiendas[0].agenda.dias).toHaveLength(7);
    expect(rt.grupos.map((g) => g.nombre)).toEqual(['Sur']);
    expect(rt.grupos[0].tiendas[0].agenda.servicio).toBe('RT');
    expect(rt.grupos[0].tiendas[0].agenda.dias.slice(0, 2)).toMatchObject([
      { fecha: '2026-10-12', utilizado: 10, asignado: 40 },
      { fecha: '2026-10-13', porcentaje: 100 },
    ]);
    expect(rt.totales[0]).toMatchObject({ asignado: 40, utilizado: 10, abiertas: 1 });
    // Sin grupo: «Sin grupo»
    expect(r.picking!.pickingDt.grupos[0].nombre).toBe('Sin grupo');
    expect(r.picking!.pickingDt.grupos[0].tiendas[0].agenda.dias.every((d) => d === null)).toBe(true);
    // Sin agenda de transferencia no se lee: sale vacía y no cuenta como fallo
    expect(m.transferencias.listarAgendas).not.toHaveBeenCalled();
    expect(r.grupos[0].tiendas[0].transferencia.dias.every((d) => d === null)).toBe(true);
    expect(r.cobertura.fallidas).toEqual([]);
  });

  it('actualiza por partes: solo los pickings deja las tiendas del ST como estaban, y al revés', async () => {
    const m = montar();
    const tienda = tiendaCfg('10096', { nombre: 'Punta Arenas', agendaTransferencia: '' });
    const cfg = configuracion({
      grupos: [{ nombre: 'Sur', tiendas: [tienda] }],
      pickingRt: [{ grupo: 'Sur', codigo: '10096', nombre: 'Punta Arenas', agenda: 'Tienda 10096' }],
    });
    const todo = await m.servicio.generar({ pais: 'CL', configuracion: cfg, hoy: HOY, semanas: 2, dias: 5 });
    expect(todo.parametros.fechas).toHaveLength(14);
    expect(todo.picking!.fechas).toHaveLength(5);

    m.catalogos.capacidadesDeRecepcion.mockClear();
    m.catalogos.capacidadesDePicking.mockClear();
    const soloPicking = await m.servicio.generar({
      pais: 'CL',
      configuracion: cfg,
      hoy: '2026-10-13',
      alcance: 'picking',
      dias: 10,
      anterior: todo,
    });
    expect(m.catalogos.capacidadesDeRecepcion).not.toHaveBeenCalled();
    expect(m.catalogos.capacidadesDePicking).toHaveBeenCalledWith('rt-10096', 'CL', '13-10-2026');
    expect(soloPicking.parametros).toBe(todo.parametros);
    expect(soloPicking.grupos).toBe(todo.grupos);
    expect(soloPicking.picking).toMatchObject({ hoy: '2026-10-13', dias: 10 });

    m.catalogos.capacidadesDePicking.mockClear();
    const soloSt = await m.servicio.generar({
      pais: 'CL',
      configuracion: cfg,
      hoy: '2026-10-14',
      alcance: 'st',
      semanas: 1,
      anterior: soloPicking,
    });
    expect(m.catalogos.capacidadesDePicking).not.toHaveBeenCalled();
    expect(soloSt.parametros).toMatchObject({ hoy: '2026-10-14', semanas: 1 });
    expect(soloSt.picking).toBe(soloPicking.picking);

    // Sin reporte guardado, una parte sola actualiza todo
    m.catalogos.capacidadesDeRecepcion.mockClear();
    await m.servicio.generar({ pais: 'CL', configuracion: cfg, hoy: HOY, alcance: 'picking' });
    expect(m.catalogos.capacidadesDeRecepcion).toHaveBeenCalled();
  });

  it('el distrito puede ir con su código (el IDENTIFIER del Excel): no hace falta la región', async () => {
    const m = montar();
    m.simulacion.regionDetalle.mockResolvedValue({
      id: 'r-12',
      name: 'Magallanes',
      provinces: [
        { name: 'Magallanes', communes: [{ id: 'c-pa', name: 'Punta Arenas', code: '12101', identifier: '12101' }] },
      ],
    } as never);
    m.simulacion.listarRegiones.mockResolvedValue([
      { id: 'r-8', nombre: 'Biobío', code: '8' },
      { id: 'r-12', nombre: 'Magallanes', code: '12' },
    ] as never);
    const tienda = tiendaCfg('10096', { region: '', distrito: '12101' });
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({ grupos: [{ nombre: 'Sur', tiendas: [tienda] }] }),
      hoy: HOY,
    });
    // Se busca primero en la región que empieza igual (la 12)
    expect(m.simulacion.regionDetalle).toHaveBeenCalledTimes(1);
    expect(r.grupos[0].tiendas[0].fechas.despachoReal).toBe('2026-11-04');
    expect(m.simulacion.simularResuelto).toHaveBeenCalledWith(
      expect.objectContaining({ comuna: expect.objectContaining({ id: 'c-pa' }) }),
    );
  });

  it('pasada la hora de corte (en la hora del país), la fecha teórica es la de una venta de mañana', async () => {
    const cfg = configuracion({ grupos: [{ nombre: 'Sur', tiendas: [tiendaCfg('10096')] }] });
    const antes = montar();
    const r1 = await antes.servicio.generar({
      pais: 'CL',
      configuracion: { ...cfg, horaCorte: '22:00' },
      hoy: HOY,
      hora: '21:59',
    });
    expect(antes.gruposLeadtime.calcular).toHaveBeenCalledWith(expect.anything(), HOY);
    expect(r1.parametros).toMatchObject({ venta: HOY, horaCorte: '22:00' });

    const despues = montar();
    const r2 = await despues.servicio.generar({
      pais: 'CL',
      configuracion: { ...cfg, horaCorte: '22:00' },
      hoy: HOY,
      hora: '22:00',
    });
    expect(despues.gruposLeadtime.calcular).toHaveBeenCalledWith(expect.anything(), '2026-10-13');
    expect(r2.parametros.venta).toBe('2026-10-13');

    // Sin hora de corte, siempre hoy
    const sin = montar();
    await sin.servicio.generar({ pais: 'CL', configuracion: cfg, hoy: HOY, hora: '23:59' });
    expect(sin.gruposLeadtime.calcular).toHaveBeenCalledWith(expect.anything(), HOY);
  });

  it('si la base no guarda los ids, la actualización lo dice', async () => {
    const m = montar();
    m.datos.guardarIds.mockResolvedValue('No se guardaron los ids de picking (1): check constraint' as never);
    const r = await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({
        grupos: [{ nombre: 'Sur', tiendas: [tiendaCfg('10096')] }],
        pickingRt: [{ grupo: 'Sur', codigo: '10096', nombre: 'Tienda 10096', agenda: 'Tienda 10096' }],
      }),
      hoy: HOY,
    });
    expect(r.cobertura.fallidas).toContainEqual(expect.objectContaining({ agenda: 'ids' }));
  });

  it('Chile va de la región a la comuna: las comunas sueltas, sin provincias, por nombre o por código', async () => {
    // Así responde Ripley en Chile: provinces vacío y las comunas en communes
    const magallanes = {
      id: 'r-12',
      name: 'Magallanes',
      provinces: [],
      communes: [{ id: 'c-pa', name: 'Punta Arenas', code: '12101', identifier: '12101', province: null }],
    };
    for (const datos of [
      { region: 'Magallanes', provincia: 'Magallanes', distrito: 'Punta Arenas' },
      { region: '', provincia: '', distrito: '12101' },
    ]) {
      const m = montar();
      m.simulacion.regionDetalle.mockResolvedValue(magallanes as never);
      m.simulacion.listarRegiones.mockResolvedValue([{ id: 'r-12', nombre: 'Magallanes', code: '12' }] as never);
      const r = await m.servicio.generar({
        pais: 'CL',
        configuracion: configuracion({ grupos: [{ nombre: 'Sur', tiendas: [tiendaCfg('10096', datos)] }] }),
        hoy: HOY,
      });
      expect(r.grupos[0].tiendas[0].fechas.despachoReal).toBe('2026-11-04');
      expect(m.simulacion.simularResuelto).toHaveBeenCalledWith(
        expect.objectContaining({ comuna: expect.objectContaining({ id: 'c-pa' }) }),
      );
    }
  });

  it('anota cada petición a Ripley de cada tienda, en orden, con cómo salió y de dónde salieron sus ids', async () => {
    const m = montar();
    const vistas: PeticionSt[][] = [];
    const tienda = tiendaCfg('10096');
    await m.servicio.generar({
      pais: 'CL',
      configuracion: configuracion({
        grupos: [{ nombre: 'Sur', tiendas: [tienda] }],
        pickingRt: [{ grupo: 'Sur', codigo: '10096', nombre: 'Tienda 10096', agenda: 'Tienda 10096' }],
      }),
      hoy: HOY,
      avance: ({ peticiones }) => {
        vistas.push(peticiones);
        return true;
      },
    });
    const ps = vistas.flat().sort((a, b) => a.orden - b.orden);
    expect(ps.map((x) => [x.tipo, x.estado, x.meta?.ids, x.orden])).toEqual([
      ['recepcion', 'ok', 'consultados', 1],
      ['transferencia', 'ok', 'consultados', 2],
      ['simulacion', 'ok', 'consultados', 3],
      ['pickingRt', 'ok', 'consultados', 4],
    ]);
    expect(ps[0]).toMatchObject({
      grupo: 'Sur',
      codigo: '10096',
      pedido: { codigo: '10096', servicio: 'ST', agenda: 'Recepción 10096' },
      mensaje: '1 día con capacidad',
    });
    expect(ps[2].mensaje).toBe('Fecha 2026-11-04 · ST Punta Arenas');
  });
});

describe('Los ids de las agendas elegidas en el editor', () => {
  const c: ConfiguracionSt = {
    version: 4,
    grupoLeadtimeId: null,
    simulacion: null,
    bloqueos: [],
    grupos: [{ nombre: 'RM', tiendas: [tiendaCfg('10012')] }],
    pickingRt: [{ grupo: 'RM', codigo: '10012', nombre: 'Parque Arauco', agenda: 'Parque Arauco' }],
    pickingDt: [],
  };

  it('se guardan con la firma de la tienda solo si el nombre es el de la agenda configurada', () => {
    const t = c.grupos[0].tiendas[0];
    const filas = idsElegidos(
      c,
      [
        {
          codigo: '10012',
          tabla: 'recepcion',
          ids: { scheduleId: 's1', capacityId: 'c1', nombre: t.agendaRecepcion, servicio: 'ST' },
        },
        { codigo: '10012', tabla: 'pickingRt', ids: { scheduleId: 'p1', nombre: 'PARQUE ARAUCO' } },
        // Otro nombre, otra tienda, o sin capacidad: se ignoran y se consultan al actualizar
        { codigo: '10012', tabla: 'transferencia', ids: { scheduleId: 't1', capacityId: 'ct1', nombre: 'Otra' } },
        { codigo: '99999', tabla: 'recepcion', ids: { scheduleId: 's2', capacityId: 'c2', nombre: 'X' } },
        { codigo: '10012', tabla: 'pickingDt', ids: { scheduleId: 'd1', nombre: 'Parque Arauco' } },
      ],
      '2026-12-01T00:00:00Z',
    );
    expect(filas).toEqual([
      {
        firma: firmaRecepcion(t),
        tipo: 'recepcion',
        ids: { scheduleId: 's1', capacityId: 'c1', nombre: t.agendaRecepcion, servicio: 'ST' },
        consultadoEn: '2026-12-01T00:00:00Z',
      },
      {
        firma: firmaPicking('10012', 'RT', 'Parque Arauco'),
        tipo: 'picking',
        ids: { scheduleId: 'p1', capacityId: 'p1', nombre: 'PARQUE ARAUCO', servicio: 'RT' },
        consultadoEn: '2026-12-01T00:00:00Z',
      },
    ]);
    expect(idsElegidos(c, 'nada', '')).toEqual([]);
  });

  it('el editor sabe qué ids tiene guardados cada tienda', () => {
    const t = c.grupos[0].tiendas[0];
    const r = resumenIds(c, new Map([[firmaRecepcion(t), {}]]));
    expect(r.porTienda['10012']).toEqual({ recepcion: true, transferencia: false, simulacion: null });
    expect(r.porPicking).toEqual({ pickingRt: { '10012': false }, pickingDt: {} });
    expect(r).toMatchObject({ tiendas: 1, conIds: 0, porConsultar: 1, items: 3, guardados: 1 });
  });
});

describe('La hora de corte del ST', () => {
  it('se escribe en 24 horas y se guarda como HH:MM', () => {
    expect(normalizarConfiguracionSt({ horaCorte: '9:30' }).configuracion.horaCorte).toBe('09:30');
    expect(normalizarConfiguracionSt({ horaCorte: '22:00:00' }).configuracion.horaCorte).toBe('22:00');
    expect(normalizarConfiguracionSt({ horaCorte: '' }).configuracion.horaCorte).toBeNull();
    expect(normalizarConfiguracionSt({ horaCorte: '25:00' }).errores).toContain(
      'La hora de corte va en 24 horas, como 22:00.',
    );
  });

  it('el día de venta: hoy hasta la hora de corte, mañana desde ella', () => {
    expect(diaDeVenta('2026-12-31', '21:59', '22:00')).toBe('2026-12-31');
    expect(diaDeVenta('2026-12-31', '22:00', '22:00')).toBe('2027-01-01');
    expect(diaDeVenta('2026-12-31', '23:59', null)).toBe('2026-12-31');
  });

  it('la hora es la del país que se mira, no la del servidor', () => {
    const instante = new Date('2026-12-02T01:30:00Z');
    expect(horaEnPais('CL', instante)).toBe('22:30');
    expect(horaEnPais('PE', instante)).toBe('20:30');
  });

  it('va y vuelve en el Excel de la configuración', async () => {
    const c = normalizarConfiguracionSt({ horaCorte: '22:00' }).configuracion;
    const libro = await configuracionStAXlsx(c, 'CL', new Map());
    const { entrada } = await xlsxAConfiguracionSt(libro);
    expect(normalizarConfiguracionSt(entrada).configuracion.horaCorte).toBe('22:00');
  });
});

describe('Guardar los ids del Reporte ST', () => {
  /** Una base que no acepta el tipo «picking», como la creada antes de los pickings */
  function base() {
    const guardadas: Array<{ tipo: string }> = [];
    const upsert = vi.fn(async (filas: Array<{ tipo: string }>) => {
      if (filas.some((f) => f.tipo === 'picking'))
        return { error: { code: '23514', message: 'new row violates check constraint "st_ids_tipo_check"' } };
      guardadas.push(...filas);
      return { error: null };
    });
    const supabase = { admin: { from: () => ({ upsert }) } };
    const datos = new DatosStService(supabase as never);
    return { datos, guardadas, upsert };
  }
  const fila = (tipo: FilaIdsSt['tipo'], firma: string): FilaIdsSt => ({
    firma,
    tipo,
    ids: {},
    consultadoEn: '2026-12-02T00:00:00Z',
  });

  it('un tipo que la base no acepta no tumba a los demás, y se dice cuál', async () => {
    const { datos, guardadas } = base();
    const aviso = await datos.guardarIds('CL', [
      fila('recepcion', 'r1'),
      fila('picking', 'p1'),
      fila('simulacion', 's1'),
    ]);
    expect(guardadas.map((f) => f.tipo).sort()).toEqual(['recepcion', 'simulacion']);
    expect(aviso).toMatch(/picking \(1\)/);
    expect(aviso).toMatch(/actualizar-base-existente\.sql/);
  });

  it('si entra todo de una vez, no avisa', async () => {
    const { datos, upsert } = base();
    expect(await datos.guardarIds('CL', [fila('recepcion', 'r1')])).toBeNull();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});
