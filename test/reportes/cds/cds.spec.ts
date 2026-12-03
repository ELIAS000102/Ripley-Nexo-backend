import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { SupabaseService } from '../../../src/nucleo/supabase/supabase.service.js';
import type { ContextoAgenteService } from '../../../src/agente/contexto.service.js';
import { ReporteAgenteService } from '../../../src/agente/consultas/reporte/reporte.service.js';
import { ConfiguracionReportesService } from '../../../src/reportes/comun/configuracion-reportes.service.js';
import { CdsService } from '../../../src/reportes/cds/cds.service.js';
import { ConfiguracionCdsService } from '../../../src/reportes/cds/configuracion-cds.service.js';
import type { Cd, IdsCd, PeticionCds } from '../../../src/reportes/cds/interfaces/reporte-cds.interface.js';
import type { IdsCdsService } from '../../../src/reportes/cds/ids-cds.service.js';
import { CDS_DE_PRUEBA, configuracionCdsFalsa } from '../../fixtures/cds.js';

/**
 * El reporte de los CDs con su configuración en la base de datos: qué CDs y qué
 * jornadas lo forman lo elige la operación, y nada de eso está en el código.
 */

const USUARIO = { id: 'u-1', email: 'u@ripley.cl' };
const cd = (code: string, jornadas: string[], extra: Partial<Cd> = {}): Cd => ({
  code,
  nombre: `CD ${code}`,
  jornadas,
  alias: [],
  libres: [],
  cruzanFecha: [],
  ...extra,
});

/** Una tabla "reportes" en memoria, con el mismo contrato que Supabase */
function tablaFalsa(inicial: Array<{ tipo: string; pais: string; configuracion: unknown }> = []) {
  const filas = [...inicial];
  const lecturas = { n: 0 };
  const consulta = () => {
    const filtros: Record<string, string> = {};
    let pendiente: unknown = null;
    const metodos = {
      select: () => cadena(),
      eq: (c: string, v: string) => {
        filtros[c] = v;
        return cadena();
      },
      maybeSingle: async () => {
        lecturas.n++;
        return { data: filas.find((f) => f.tipo === filtros.tipo && f.pais === filtros.pais) ?? null, error: null };
      },
      upsert: (fila: { tipo: string; pais: string; configuracion: unknown }) => {
        const i = filas.findIndex((f) => f.tipo === fila.tipo && f.pais === fila.pais);
        if (i >= 0) filas[i] = fila;
        else filas.push(fila);
        pendiente = { actualizado_en: '2026-10-09T12:00:00Z' };
        return cadena();
      },
      single: async () => ({ data: pendiente, error: null }),
    };
    // Como el constructor de Supabase: se encadena y también se espera —leerTodas
    // la espera sin maybeSingle—. Es una promesa de verdad con los métodos encima;
    // la lista se arma al resolverse, cuando ya se aplicaron todos los filtros
    function cadena() {
      const lista = Promise.resolve().then(() => {
        lecturas.n++;
        return { data: filas.filter((f) => f.tipo === filtros.tipo), error: null };
      });
      lista.catch(() => {});
      return Object.assign(lista, metodos);
    }
    return metodos;
  };
  const supabase = { admin: { from: () => consulta() } } as unknown as SupabaseService;
  return { supabase, filas, lecturas };
}

function configuracion(inicial?: Parameters<typeof tablaFalsa>[0]) {
  const tabla = tablaFalsa(inicial);
  const auditoria = { registrarCambio: vi.fn() } as unknown as ContextoPeticion;
  return {
    servicio: new ConfiguracionCdsService(new ConfiguracionReportesService(tabla.supabase), auditoria),
    ...tabla,
    auditoria,
  };
}

describe('La configuración de los CDs', () => {
  it('se guarda por país en la tabla de los reportes, con las jornadas en mayúsculas y los alias como se escribieron, sin repetir', async () => {
    const { servicio, filas } = configuracion();
    await servicio.guardar(
      'PE',
      {
        cds: [
          {
            code: '20026',
            nombre: ' CD Villa ',
            jornadas: ['st', 'S', 'ST'],
            alias: [' Villa El Salvador ', 'VES', 'villa el salvador'],
            libres: ['st'],
          },
        ],
      } as never,
      USUARIO,
    );
    expect(filas).toEqual([
      expect.objectContaining({
        tipo: 'cd',
        pais: 'PE',
        configuracion: {
          cds: [
            {
              code: '20026',
              nombre: 'CD Villa',
              jornadas: ['ST', 'S'],
              alias: ['Villa El Salvador', 'VES'],
              libres: ['ST'],
              cruzanFecha: [],
            },
          ],
        },
      }),
    ]);
  });

  it('rechaza un CD repetido, uno que ya es de otro país, reglas con jornadas que no son suyas y un alias en dos CDs', async () => {
    const { servicio, filas } = configuracion([
      { tipo: 'cd', pais: 'CL', configuracion: { cds: [cd('10095', ['ST'])] } },
    ]);
    const error = await servicio
      .guardar(
        'PE',
        {
          cds: [
            cd('20026', ['ST', 'S'], { libres: ['RC'], alias: ['villa'] }),
            cd('20026', ['ST']),
            cd('10095', ['S'], { cruzanFecha: ['DX'] }),
            cd('20096', ['S'], { alias: ['Villa'] }),
          ],
        } as never,
        USUARIO,
      )
      .catch((e: Error) => e.message);
    for (const motivo of [
      '20026 está dos veces',
      '10095 ya está configurado en CL',
      'RC no es una jornada',
      'DX no es una jornada',
      '"Villa" está en 20026 y en 20096',
    ]) {
      expect(error).toContain(motivo);
    }
    expect(filas).toHaveLength(1);
  });

  it('los dos países se leen de una vez y se guardan un minuto; guardar los vuelve a leer', async () => {
    const { servicio } = configuracion([{ tipo: 'cd', pais: 'PE', configuracion: { cds: [cd('20026', ['ST'])] } }]);
    const leerTodas = vi.spyOn(
      (servicio as unknown as { configuraciones: ConfiguracionReportesService }).configuraciones,
      'leerTodas',
    );
    expect((await servicio.todos()).PE.map((c) => c.code)).toEqual(['20026']);
    await servicio.cds('PE');
    await servicio.cds('CL');
    expect(leerTodas).toHaveBeenCalledTimes(1);
    await servicio.guardar('PE', { cds: [cd('20026', ['ST']), cd('20096', ['S'])] } as never, USUARIO);
    expect((await servicio.cds('PE')).map((c) => c.code)).toEqual(['20026', '20096']);
  });

  it('lo guardado antes de un campo nuevo se completa al leer', async () => {
    const { servicio } = configuracion([
      { tipo: 'cd', pais: 'PE', configuracion: { cds: [{ code: '20026', nombre: 'CD Villa', jornadas: ['st'] }] } },
    ]);
    expect(await servicio.cds('PE')).toEqual([
      { code: '20026', nombre: 'CD Villa', jornadas: ['ST'], alias: [], libres: [], cruzanFecha: [] },
    ]);
  });
});

/** Ripley: el 20026 con agendas ST, S y RL; solo ST y S están configuradas */
function ripley() {
  const servicios = new Map([
    ['s-st', 'ST'],
    ['s-s', 'S'],
    ['s-rl', 'RL'],
  ]);
  const agenda = (id: string, servicio: string) => ({
    _id: id,
    name: `Agenda ${id}`,
    active: true,
    services: [servicio],
    capacities: [{ warehouseId: 'w-20026', capacityId: `c-${id}` }],
  });
  const capacidadesDePicking = vi.fn(async (id: string) => ({
    capacityByDayArray: [
      {
        day: '2026-10-09T05:00:00.000Z',
        active: true,
        assigned: id === 'c-st' ? 1000 : 0,
        occupied: id === 'c-st' ? 862 : 0,
      },
      { day: '2026-10-10T05:00:00.000Z', active: id !== 'c-st', assigned: id === 'c-st' ? 1000 : 0, occupied: 0 },
    ],
  }));
  const catalogos = {
    mapaServicios: async () => servicios,
    oficinaPorCodigo: async () => ({ id: 'w-20026', code: '20026' }),
    agendasDePicking: async () => [agenda('st', 's-st'), agenda('s', 's-s'), agenda('rl', 's-rl')],
    capacidadesDePicking,
  } as unknown as CatalogosRipleyService;
  return { catalogos, capacidadesDePicking };
}

describe('El reporte de los CDs', () => {
  const villa = { PE: [cd('20026', ['ST', 'S'])] };

  it('solo consulta las jornadas configuradas, y dice cuáles tiene el CD que no entran', async () => {
    const { catalogos, capacidadesDePicking } = ripley();
    const r = await new CdsService(catalogos, configuracionCdsFalsa(villa)).reporte('PE', 2, '2026-10-09');
    expect(capacidadesDePicking.mock.calls.map((c) => c[0]).sort()).toEqual(['c-s', 'c-st']);
    expect([...new Set(r.registros.map((x) => x.jornada))].sort()).toEqual(['S', 'ST']);
    expect(r.excluidas).toEqual({ 20026: ['RL'] });
  });

  it('quien lo sigue (la actualización en segundo plano) sabe cuántas agendas tiene cada CD y cada una que termina', async () => {
    const agendas = vi.fn(async () => undefined);
    const agenda = vi.fn(async () => true);
    await new CdsService(ripley().catalogos, configuracionCdsFalsa(villa)).reporte('PE', 2, '2026-10-09', {
      agendas,
      agenda,
    });
    expect(agendas).toHaveBeenCalledWith([{ cd: expect.objectContaining({ code: '20026' }), total: 2 }]);
    expect(agenda.mock.calls).toEqual([[{ cd: '20026', ok: true }], [{ cd: '20026', ok: true }]]);
  });

  it('sin CDs configurados para el país, dice dónde se configuran', async () => {
    await expect(new CdsService(ripley().catalogos, configuracionCdsFalsa({})).reporte('CL', 1)).rejects.toThrow(
      /Configurar CDs/,
    );
  });
});

describe('El reporte de los CDs para la agente', () => {
  // El reporte sube un 'desde' pasado a hoy: se fija hoy en el día del ejemplo
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-10-09T15:00:00Z'), toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function consultar(cds = { PE: [cd('20026', ['ST', 'S', 'AT'])] }) {
    const { catalogos } = ripley();
    const config = configuracionCdsFalsa(cds);
    const contexto = {
      armar: async (_u: unknown, pais?: string) => ({ pais: pais ?? 'PE' }),
    } as unknown as ContextoAgenteService;
    const servicio = new ReporteAgenteService(new CdsService(catalogos, config), contexto, config);
    return servicio.consultar(USUARIO as never, { pais: 'PE', dias: 2, desde: '2026-10-09' } as never);
  }

  it('cada celda lleva asignado, ocupado, disponible, uso y si el día está abierto', async () => {
    const r = await consultar();
    const st = r.cds[0].jornadas.find((j) => j.jornada === 'ST')!;
    expect(st.dias).toEqual([
      [1000, 862, 138, 86, 1],
      [1000, 0, 1000, 0, 0],
    ]);
    // El 10-10 la ST está cerrada y es la única con capacidad: el total también
    expect(r.cds[0].total).toEqual([
      [1000, 862, 138, 86, 1],
      [1000, 0, 1000, 0, 0],
    ]);
  });

  it('las jornadas sin capacidad en el rango no van en la tabla: se nombran aparte', async () => {
    const r = await consultar();
    expect([r.cds[0].jornadas.map((j) => j.jornada), r.cds[0].sinCapacidad]).toEqual([['ST'], ['S', 'AT']]);
  });

  it('dice la jornada más cargada y lo que el CD tiene fuera del reporte', async () => {
    const r = await consultar();
    expect([r.cds[0].masCargada, r.cds[0].excluidas]).toEqual([{ jornada: 'ST', fecha: '09/10', uso: 86 }, ['RL']]);
  });

  it('el CD por un alias de la configuración, y si no lo reconoce dice cuáles hay', async () => {
    const { catalogos } = ripley();
    const config = configuracionCdsFalsa(CDS_DE_PRUEBA);
    const contexto = {
      armar: async (_u: unknown, pais?: string) => ({ pais: pais ?? 'PE' }),
    } as unknown as ContextoAgenteService;
    const servicio = new ReporteAgenteService(new CdsService(catalogos, config), contexto, config);
    const villa = await servicio.consultar(USUARIO as never, { pais: 'PE', dias: 1, cd: 'villa' } as never);
    expect(villa.cds.map((c) => c.cd)).toEqual(['20026']);
    await expect(servicio.consultar(USUARIO as never, { pais: 'PE', dias: 1, cd: 'lurin' } as never)).rejects.toThrow(
      'Los que hay: 20026 (CD Villa El Salvador), 20096 (CD Aldea 6)',
    );
  });
});

/** Los ids guardados de los CDs, en memoria */
function idsFalsos(inicial: IdsCd[] = []) {
  const filas = new Map(inicial.map((x) => [x.code, x]));
  const servicio = {
    cargar: vi.fn(async () => new Map(filas)),
    guardar: vi.fn(async (_pais: string, lista: IdsCd[]) => {
      for (const x of lista) filas.set(x.code, x);
      return null;
    }),
    olvidar: vi.fn(async (_pais: string, codes?: string[]) => {
      for (const c of codes ?? [...filas.keys()]) filas.delete(c);
      return 1;
    }),
  };
  return { servicio: servicio as unknown as IdsCdsService, filas, espias: servicio };
}

describe('Los ids de Ripley de los CDs', () => {
  const villa = { PE: [cd('20026', ['ST', 'S'])] };
  const guardadosVilla = (extra: Partial<IdsCd> = {}): IdsCd => ({
    code: '20026',
    firma: '20026|S,ST',
    warehouseId: 'w-20026',
    agendas: [
      { jornada: 'ST', scheduleId: 'c-st', nombre: 'Agenda st', activa: true },
      { jornada: 'S', scheduleId: 'c-s', nombre: 'Agenda s', activa: true },
    ],
    excluidas: ['RL'],
    sinCapacidad: [],
    todas: ['ST', 'S', 'RL'],
    consultadoEn: new Date().toISOString(),
    ...extra,
  });

  it('la primera vez los busca (almacén, agendas y servicios), los guarda y anota la petición', async () => {
    const { catalogos } = ripley();
    const espiaOficina = vi.spyOn(catalogos, 'oficinaPorCodigo');
    const ids = idsFalsos();
    const peticiones: PeticionCds[] = [];
    await new CdsService(catalogos, configuracionCdsFalsa(villa), ids.servicio).reporte('PE', 2, '2026-10-09', {
      peticion: (p) => peticiones.push(p),
    });
    expect(espiaOficina).toHaveBeenCalledTimes(1);
    expect(ids.filas.get('20026')).toMatchObject({
      firma: '20026|S,ST',
      warehouseId: 'w-20026',
      excluidas: ['RL'],
      agendas: [
        expect.objectContaining({ jornada: 'ST', scheduleId: 'c-st' }),
        expect.objectContaining({ jornada: 'S', scheduleId: 'c-s' }),
      ],
    });
    expect(peticiones.map((p) => [p.orden, p.tipo, p.meta?.ids])).toEqual([
      [1, 'agendas', 'consultados'],
      [2, 'capacidad', 'consultados'],
      [3, 'capacidad', 'consultados'],
    ]);
  });

  it('con los ids guardados pide directo los días de cada agenda, sin buscar el almacén ni el catálogo', async () => {
    const { catalogos, capacidadesDePicking } = ripley();
    const oficina = vi.spyOn(catalogos, 'oficinaPorCodigo');
    const servicios = vi.spyOn(catalogos, 'mapaServicios');
    const ids = idsFalsos([guardadosVilla()]);
    const peticiones: PeticionCds[] = [];
    const r = await new CdsService(catalogos, configuracionCdsFalsa(villa), ids.servicio).reporte(
      'PE',
      2,
      '2026-10-09',
      { peticion: (p) => peticiones.push(p) },
    );
    expect(oficina).not.toHaveBeenCalled();
    expect(servicios).not.toHaveBeenCalled();
    expect(capacidadesDePicking.mock.calls.map((c) => c[0]).sort()).toEqual(['c-s', 'c-st']);
    expect(r.excluidas).toEqual({ 20026: ['RL'] });
    expect(peticiones.every((p) => p.tipo === 'capacidad' && p.meta?.ids === 'guardados')).toBe(true);
    expect(ids.espias.guardar).not.toHaveBeenCalled();
  });

  it('se vuelven a buscar si cambian las jornadas del CD o tienen más de una semana', async () => {
    for (const viejo of [
      guardadosVilla({ firma: '20026|ST' }),
      guardadosVilla({ consultadoEn: new Date(Date.now() - 8 * 86_400_000).toISOString() }),
    ]) {
      const { catalogos } = ripley();
      const oficina = vi.spyOn(catalogos, 'oficinaPorCodigo');
      await new CdsService(catalogos, configuracionCdsFalsa(villa), idsFalsos([viejo]).servicio).reporte(
        'PE',
        2,
        '2026-10-09',
      );
      expect(oficina).toHaveBeenCalledTimes(1);
    }
  });

  it('una agenda guardada que da error deja el CD para buscarlo de nuevo la próxima vez', async () => {
    const { catalogos, capacidadesDePicking } = ripley();
    capacidadesDePicking.mockRejectedValueOnce(new Error('HTTP 400'));
    const ids = idsFalsos([guardadosVilla()]);
    const peticiones: PeticionCds[] = [];
    await new CdsService(catalogos, configuracionCdsFalsa(villa), ids.servicio).reporte('PE', 2, '2026-10-09', {
      peticion: (p) => peticiones.push(p),
    });
    expect(ids.espias.olvidar).toHaveBeenCalledWith('PE', ['20026']);
    expect(peticiones.filter((p) => p.estado === 'error')).toHaveLength(1);
  });

  it('al guardar la configuración se buscan los que faltan; un CD que falla no frena a los demás', async () => {
    const { catalogos } = ripley();
    const oficina = vi.spyOn(catalogos, 'oficinaPorCodigo').mockImplementation(async (code: string) => {
      if (code === '20099') throw new Error('No existe el almacén 20099');
      return { id: 'w-20026', code: '20026' } as never;
    });
    const config = configuracionCdsFalsa({ PE: [cd('20026', ['ST', 'S']), cd('20099', ['ST'])] });
    const ids = idsFalsos();
    const r = await new CdsService(catalogos, config, ids.servicio).asegurarIds('PE');
    expect(r).toEqual({ guardados: 1, buscados: 1, errores: ['20099 CD 20099: No existe el almacén 20099'] });
    expect([...ids.filas.keys()]).toEqual(['20026']);
    // Ya guardados: no se vuelven a buscar
    oficina.mockClear();
    expect(await new CdsService(catalogos, config, ids.servicio).asegurarIds('PE')).toMatchObject({ buscados: 0 });
    expect(oficina).toHaveBeenCalledTimes(1);
  });
});
