import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { interpretarTienda } from '../../../src/lead_time/matrices/matriz.calculo.js';
import type { ConfiguracionStService } from '../../../src/reportes/st/configuracion-st.service.js';
import { ConsultaFechasStService } from '../../../src/reportes/st/consulta-fechas-st.service.js';
import { ConsultarFechasStDto } from '../../../src/reportes/st/dto/reporte-st.dto.js';
import { leerCodigoTienda, leerFecha, ordenDeFechas } from '../../../src/reportes/st/fechas-malla-st.js';
import type { BloqueoSt } from '../../../src/reportes/st/interfaces/reporte-st.interface.js';
import { mallaDeTienda } from '../../../src/reportes/st/reporte-st.calculo.js';
import type { MallasDelPais, ReporteStService } from '../../../src/reportes/st/reporte-st.service.js';

/**
 * La consulta de fechas por malla: lo que se pega de un Excel, y que ida y
 * vuelta (transferencia ↔ recepción) digan lo mismo que el reporte.
 */

const _ = null;
type Celdas = (string | null)[];
const malla = (codigo: string, tienda: string, transferencia: Celdas, recepcion: Celdas) =>
  mallaDeTienda(
    interpretarTienda({ codigo, tienda, desfase: 0, transferencia, intermedio: [_, _, _, _, _, _, _], recepcion }),
  );

// Transfiere L, M, W, J y D; recepciona L, M, W, J y V
const CONCEPCION = malla(
  '10002',
  'Mall Concepcion',
  ['B', 'P-A-11', 'C', 'P-C-28', _, _, 'A'],
  ['P-C-28', 'A', 'B', 'P-A-11', 'C', _, _],
);
const PUNTA_ARENAS = malla('10096', 'Punta Arenas', [_, _, _, 'A', _, _, _], ['A+7', _, _, _, _, _, _]);
// El lunes y el martes llegan los dos el jueves
const DOBLE = malla('10050', 'Doble', ['A', 'A', _, _, _, _, _], [_, _, _, 'A', _, _, _]);
// Una suma que no es de semanas enteras: el lunes llega el miércoles + 1 = jueves
const MAS_UNO = malla('10051', 'Más uno', ['A', _, _, _, _, _, _], [_, _, 'A+1', _, _, _, _]);
// En el evento, Concepción solo transfiere el viernes para recepcionar el lunes
const CONCEPCION_EVENTO = malla('10002', 'Mall Concepcion', [_, _, _, _, 'X', _, _], ['X', _, _, _, _, _, _]);

function servicio(extra: Partial<MallasDelPais> = {}, bloqueos: BloqueoSt[] = []) {
  const mallas: MallasDelPais = {
    valle: new Map([
      ['10002', CONCEPCION],
      ['10096', PUNTA_ARENAS],
      ['10050', DOBLE],
      ['10051', MAS_UNO],
    ]),
    eventos: [],
    info: { cargada: true, base: 'Valle', grupo: { id: 'g', nombre: 'Matriz ST' }, eventos: [] },
    ...extra,
  };
  const configuracion = {
    grupoLeadtimeId: 'g',
    bloqueos,
    grupos: [{ nombre: 'Sur', tiendas: [{ codigo: '10002', nombre: 'Concepción' }] }],
  };
  return new ConsultaFechasStService(
    { actual: async () => ({ configuracion }) } as unknown as ConfiguracionStService,
    {
      mallasPorGrupo: async () => ({ vinculos: [], todas: [mallas], deGrupo: () => mallas, info: mallas.info }),
    } as unknown as ReporteStService,
  );
}
const HOY = '2026-12-23';

describe('Lo que se pega de Excel', () => {
  it('lee la fecha en cualquiera de las formas en que Excel la copia', () => {
    for (const t of [
      '24/12/2026',
      '24-12-2026',
      '24.12.26',
      ' 24/12/2026 0:00:00 ',
      '2026-12-24',
      '2026-12-24T00:00:00',
      '24-dic-26',
      '24-dic',
      '24 dic. 2026',
      '24/12',
      'jueves, 24 de diciembre de 2026',
      '24-Dec-2026',
      '46380',
    ])
      expect(leerFecha(t, 'dma', HOY), t).toBe('2026-12-24');
  });

  it('sin año, la más cercana a hoy: a fin de año, enero es el que viene', () => {
    expect(leerFecha('05/01', 'dma', HOY)).toBe('2027-01-05');
    expect(leerFecha('28-dic', 'dma', '2027-01-03')).toBe('2026-12-28');
  });

  it('lo que no existe en el calendario o no es una fecha no se adivina', () => {
    for (const t of ['31/02/2026', '32/12/2026', '24/13/2026', 'mañana', '12345', '24 xyz 2026', ''])
      expect(leerFecha(t, 'dma', HOY), t).toBeNull();
  });

  it('el orden sale de toda la columna: un Excel en inglés copia mes/día/año', () => {
    expect(ordenDeFechas(['12/05/2026', '12/24/2026'])).toBe('mda');
    expect(leerFecha('12/05/2026', 'mda', HOY)).toBe('2026-12-05');
    expect(ordenDeFechas(['05/12/2026', '06/12/2026'])).toBe('dma');
    // Se contradicen: día/mes, y la otra queda como error
    expect(ordenDeFechas(['24/12/2026', '12/24/2026'])).toBe('dma');
  });

  it('el código puede venir con el nombre de la tienda', () => {
    expect(['10002', ' 10002 - Mall', '10002.0', 'Mall', '1234567', ''].map(leerCodigoTienda)).toEqual([
      '10002',
      '10002',
      '10002',
      null,
      null,
      null,
    ]);
  });
});

describe('La consulta', () => {
  it('de la recepción a su transferencia, en el orden en que se pegó', async () => {
    const r = await servicio().consultar(
      'CL',
      'transferencia',
      [
        { codigo: '10096', fecha: '26/10/2026' },
        { codigo: '10002', fecha: '14/10/2026' },
        { codigo: '10051', fecha: '15/10/2026' },
      ],
      HOY,
    );
    expect(r.filas.map((f) => [f.codigo, f.tienda, f.dada, f.resultado?.fecha, f.resultado?.dias, f.error])).toEqual([
      ['10096', 'Punta Arenas', '2026-10-26', '2026-10-15', 11, null],
      ['10002', 'Concepción', '2026-10-14', '2026-10-12', 2, null],
      ['10051', 'Más uno', '2026-10-15', '2026-10-12', 3, null],
    ]);
  });

  it('ida y vuelta coinciden todos los días del año', async () => {
    const s = servicio();
    const dias = Array.from({ length: 365 }, (_x, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    for (const codigo of ['10002', '10096', '10050', '10051']) {
      const ida = await s.consultar(
        'CL',
        'recepcion',
        dias.map((fecha) => ({ codigo, fecha })),
        HOY,
      );
      const validas = ida.filas.filter((f) => f.resultado);
      expect(validas.length).toBeGreaterThan(50);
      const vuelta = await s.consultar(
        'CL',
        'transferencia',
        validas.map((f) => ({ codigo, fecha: f.resultado!.fecha })),
        HOY,
      );
      vuelta.filas.forEach((v, i) =>
        expect([v.resultado!.fecha, ...v.resultado!.otras], codigo).toContain(validas[i].dada),
      );
    }
  });

  it('con varias transferencias para la misma recepción, la última, y dice las demás', async () => {
    const r = await servicio().consultar('CL', 'transferencia', [{ codigo: '10050', fecha: '15/10/2026' }], HOY);
    expect(r.filas[0].resultado).toMatchObject({ fecha: '2026-10-13', otras: ['2026-10-12'] });
  });

  it('un día en que la tienda no recepciona o no transfiere se dice, con los que sí', async () => {
    const s = servicio();
    const a = await s.consultar('CL', 'transferencia', [{ codigo: '10002', fecha: '17/10/2026' }], HOY);
    expect(a.filas[0].error).toBe(
      'Los sábados no recepciona según Valle: recepciona lunes, martes, miércoles, jueves y viernes.',
    );
    const b = await s.consultar('CL', 'recepcion', [{ codigo: '10096', fecha: '12/10/2026' }], HOY);
    expect(b.filas[0].error).toBe('Los lunes no transfiere según Valle: transfiere jueves.');
  });

  it('en la vigencia de un evento manda su malla, y fuera la base', async () => {
    const s = servicio({
      eventos: [
        {
          nombre: 'CYBER',
          cargadaEn: '2026-10-01',
          porCodigo: new Map([['10002', CONCEPCION_EVENTO]]),
          vigencias: new Map([['10002', { codigo: '10002', desde: '2026-10-19', hasta: '2026-10-23' }]]),
        },
      ],
    } as unknown as Partial<MallasDelPais>);
    const r = await s.consultar(
      'CL',
      'transferencia',
      [
        { codigo: '10002', fecha: '19/10/2026' },
        { codigo: '10002', fecha: '21/10/2026' },
        { codigo: '10002', fecha: '14/10/2026' },
      ],
      HOY,
    );
    expect(r.filas[0].resultado).toMatchObject({ fecha: '2026-10-16', malla: 'CYBER' });
    expect(r.filas[2].resultado).toMatchObject({ fecha: '2026-10-12', malla: 'Valle' });
    const v = await s.consultar('CL', 'recepcion', [{ codigo: '10002', fecha: '16/10/2026' }], HOY);
    expect(v.filas[0].resultado).toMatchObject({ fecha: '2026-10-19', malla: 'CYBER' });
  });

  it('con una malla por grupo, cada tienda usa la suya; una de fuera del reporte, la que la tenga', async () => {
    const de = (nombre: string, tiendas: [string, ReturnType<typeof malla>][]): MallasDelPais => ({
      valle: new Map(tiendas),
      eventos: [],
      info: { cargada: true, base: 'Regular', grupo: { id: nombre, nombre }, eventos: [] },
    });
    const lima = de('ST lima', [['10002', CONCEPCION]]);
    // Concepción también está en la de provincia, con otros días: no es la suya
    const provincia = de('ST provincia', [
      ['10002', CONCEPCION_EVENTO],
      ['10096', PUNTA_ARENAS],
      ['10050', DOBLE],
    ]);
    const s = new ConsultaFechasStService(
      {
        actual: async () => ({
          configuracion: {
            grupoLeadtimeId: null,
            bloqueos: [],
            grupos: [
              { nombre: 'LIMA', grupoLeadtimeId: 'ST lima', tiendas: [{ codigo: '10002', nombre: 'Concepción' }] },
              { nombre: 'PROV', grupoLeadtimeId: 'ST provincia', tiendas: [{ codigo: '10096', nombre: 'P. Arenas' }] },
            ],
          },
        }),
      } as unknown as ConfiguracionStService,
      {
        mallasPorGrupo: async () => ({
          vinculos: [],
          todas: [lima, provincia],
          deGrupo: (g: string) => (g === 'LIMA' ? lima : provincia),
          info: {
            ...lima.info,
            grupos: [
              { id: 'l', nombre: 'ST lima', de: ['LIMA'] },
              { id: 'p', nombre: 'ST provincia', de: ['PROV'] },
            ],
          },
        }),
      } as unknown as ReporteStService,
    );
    const r = await s.consultar(
      'PE',
      'recepcion',
      [
        { codigo: '10002', fecha: '12/10/2026' },
        { codigo: '10096', fecha: '15/10/2026' },
        { codigo: '10050', fecha: '12/10/2026' },
        { codigo: '10051', fecha: '12/10/2026' },
      ],
      HOY,
    );
    expect(r.filas.map((f) => [f.leadtime, f.resultado?.fecha ?? f.error])).toEqual([
      ['ST lima', '2026-10-14'],
      ['ST provincia', '2026-10-26'],
      ['ST provincia', '2026-10-15'],
      [null, 'La tienda no está en ninguna de las mallas vinculadas ("ST lima", "ST provincia").'],
    ]);
  });

  it('la recepción en un inventario se avisa sin cambiar la fecha de la malla', async () => {
    const s = servicio({}, [{ codigo: '10002', tipo: 'inventario', desde: '2026-10-14', hasta: '2026-10-16' }]);
    const r = await s.consultar('CL', 'recepcion', [{ codigo: '10002', fecha: '12/10/2026' }], HOY);
    expect(r.filas[0]).toMatchObject({
      resultado: { fecha: '2026-10-14' },
      bloqueo: { tipo: 'inventario', desde: '2026-10-14', hasta: '2026-10-16', pasaA: '2026-10-19' },
    });
  });

  it('una fila mala dice qué le pasa y no detiene a las demás', async () => {
    const r = await servicio().consultar(
      'CL',
      'transferencia',
      [
        { codigo: '99999', fecha: '14/10/2026' },
        { codigo: 'Mall', fecha: '14/10/2026' },
        { codigo: '10002', fecha: 'pronto' },
        { codigo: '10002' },
        { fecha: '14/10/2026' },
        { codigo: '10002', fecha: '14/10/2026' },
      ],
      HOY,
    );
    expect(r.filas.map((f) => f.error)).toEqual([
      'La tienda no está en la malla "Matriz ST".',
      'No es un código de tienda (de 3 a 6 cifras).',
      '"pronto" no es una fecha: usa día/mes/año.',
      'Falta la fecha.',
      'Falta el código de tienda.',
      null,
    ]);
  });

  it('sin ninguna malla cargada lo dice una vez', async () => {
    const s = servicio({
      valle: new Map(),
      info: {
        cargada: false,
        base: 'Valle',
        grupo: null,
        eventos: [],
        aviso: 'No hay ningún grupo de matrices en CL.',
      },
    });
    await expect(s.consultar('CL', 'recepcion', [{ codigo: '10002', fecha: '12/10/2026' }], HOY)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('el cuerpo se comprueba: qué se busca y cuántas filas', async () => {
    const fallos = async (x: unknown) => (await validate(plainToInstance(ConsultarFechasStDto, x) as object)).length;
    expect(await fallos({ buscar: 'recepcion', filas: [{ codigo: '10002', fecha: '' }] })).toBe(0);
    expect(await fallos({ buscar: 'otra', filas: [{ codigo: '1' }] })).toBe(1);
    expect(await fallos({ buscar: 'recepcion', filas: [] })).toBe(1);
    expect(await fallos({ buscar: 'recepcion', filas: Array.from({ length: 1001 }, () => ({})) })).toBe(1);
  });
});
