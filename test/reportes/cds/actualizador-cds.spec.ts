import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { SupabaseService } from '../../../src/nucleo/supabase/supabase.service.js';
import { ActualizadorCdsService } from '../../../src/reportes/cds/actualizador-cds.service.js';
import type { CdsService, SeguimientoCds } from '../../../src/reportes/cds/cds.service.js';
import type { ConfiguracionCdsService } from '../../../src/reportes/cds/configuracion-cds.service.js';
import {
  DatosCdsService,
  type ActualizacionCds,
  type ReporteCdsGuardado,
} from '../../../src/reportes/cds/datos-cds.service.js';
import type { Cd, ReporteCds } from '../../../src/reportes/cds/interfaces/reporte-cds.interface.js';
import { otroReporteEnCurso } from '../../../src/reportes/comun/turno-pais.js';

/*
 * El Reporte de CDs con carga en vivo, como el ST y el G12: el servidor lo arma
 * en segundo plano con el token de quien lo pidió, deja su avance por CD y al
 * terminar lo guarda para todo el equipo. Uno a la vez por país, y ninguno
 * mientras otro reporte del mismo país se actualiza; Perú y Chile, cada uno
 * por su lado.
 */

const ANA = { id: 'u1', email: 'ana@ripley.pe' };
const cd = (code: string, nombre: string, alias: string[] = []): Cd => ({
  code,
  nombre,
  alias,
  jornadas: ['AM'],
  libres: [],
  cruzanFecha: [],
});
const CDS = [cd('20026', 'CD Lurín', ['Lurín']), cd('20027', 'CD Huachipa')];

/** Las actualizaciones y el reporte guardado, en memoria */
function datosFalsos() {
  const filas: ActualizacionCds[] = [];
  const guardados: Record<string, ReporteCdsGuardado> = {};
  const latidos: Array<{ hechas?: number; total?: number; pasos?: unknown }> = [];
  const peticiones: Array<{ id: string; orden: number; estado: string }> = [];
  let n = 0;
  const datos = {
    enCurso: vi.fn(async (pais: string) => filas.find((f) => f.pais === pais && f.estado === 'en_curso') ?? null),
    ultimas: vi.fn(async (pais: string) => ({
      ultima: filas.filter((f) => f.pais === pais && f.estado !== 'en_curso').at(-1) ?? null,
      cambio: null,
    })),
    crear: vi.fn(async (pais: string, usuario: { email: string }, parametros: { dias: number; desde: string }) => {
      if (filas.some((f) => f.pais === pais && f.estado === 'en_curso'))
        throw new ConflictException('Alguien ya está actualizando');
      const f: ActualizacionCds = {
        id: `a${++n}`,
        pais,
        tipo: 'actualizacion',
        estado: 'en_curso',
        usuarioEmail: usuario.email,
        inicio: new Date().toISOString(),
        fin: null,
        latido: null,
        hechas: 0,
        total: 0,
        actual: 'Buscando las agendas de los CDs',
        error: null,
        pasos: [],
        parametros,
        resumen: null,
      };
      filas.push(f);
      return { ...f };
    }),
    latir: vi.fn(async (id: string, avance: Partial<ActualizacionCds> = {}) => {
      const f = filas.find((x) => x.id === id);
      if (!f || f.estado !== 'en_curso') return false;
      latidos.push(structuredClone(avance));
      Object.assign(f, structuredClone(avance));
      return true;
    }),
    terminar: vi.fn(
      async (id: string, estado: ActualizacionCds['estado'], error?: string | null, resumen?: unknown) => {
        const f = filas.find((x) => x.id === id);
        if (f && f.estado === 'en_curso')
          Object.assign(f, { estado, error: error ?? null, fin: new Date().toISOString(), resumen: resumen ?? null });
      },
    ),
    guardarPeticiones: vi.fn(async (id: string, lote: Array<{ orden: number; estado: string }>) => {
      peticiones.push(...lote.map((p) => ({ id, orden: p.orden, estado: p.estado })));
    }),
    guardarReporte: vi.fn(async (pais: string, r: ReporteCdsGuardado) => {
      guardados[pais] = r;
    }),
    versionReporte: vi.fn(async (pais: string) => guardados[pais]?.generado ?? null),
  };
  return { datos: datos as unknown as DatosCdsService, filas, guardados, latidos, peticiones, espias: datos };
}

/**
 * Un CdsService que «consulta» dos agendas por CD, avisando a quien lo sigue,
 * y se detiene si le dicen que pare (como el de verdad).
 */
function cdsFalso(o: { falla?: string; tras?: (hechas: number) => void } = {}) {
  const reporte = vi.fn(async (pais: string, dias: number, desde: string, seguir?: SeguimientoCds) => {
    const tareas = CDS.flatMap((c) => [c.code, c.code]);
    await seguir?.agendas?.(CDS.map((c) => ({ cd: c, total: 2 })));
    const fallidas: Array<{ cd: string; jornada: string; error: string }> = [];
    let hechas = 0;
    for (const [i, code] of tareas.entries()) {
      const ok = !(o.falla === code && i % 2 === 1);
      if (!ok) fallidas.push({ cd: code, jornada: 'AM', error: 'HTTP 500' });
      seguir?.peticion?.({
        orden: i + 1,
        cd: code,
        cdNombre: code,
        tipo: 'capacidad',
        jornada: 'AM',
        agenda: `${code} AM`,
        pedido: { codigo: code },
        estado: ok ? 'ok' : 'error',
        mensaje: ok ? null : 'HTTP 500',
        meta: { inicio: new Date().toISOString(), ms: 5, ids: i < 2 ? 'consultados' : 'guardados' },
      });
      hechas++;
      o.tras?.(hechas);
      if (seguir?.agenda && !(await seguir.agenda({ cd: code, ok }))) break;
    }
    return {
      parametros: { dias, desde, fechas: [desde] },
      cds: CDS,
      registros: [],
      excluidas: {},
      cobertura: { agendas: tareas.length, exitosas: tareas.length - fallidas.length, vacias: 0, fallidas },
      pais,
    } as unknown as ReporteCds;
  });
  return { cds: { reporte } as unknown as CdsService, reporte };
}

function montar(o: { falla?: string; cdsConfigurados?: Cd[]; tras?: (hechas: number) => void; otro?: boolean } = {}) {
  const d = datosFalsos();
  const c = cdsFalso(o);
  const configuracion = { cds: vi.fn(async () => o.cdsConfigurados ?? CDS) } as unknown as ConfiguracionCdsService;
  const contexto = {
    identificarUsuario: vi.fn(),
    ejecutar: (fn: () => unknown) => fn(),
  } as unknown as ContextoPeticion;
  const supabase = { admin: supabaseFalso(o.otro ? { st_actualizaciones: [filaViva('ana@ripley.pe')] } : {}) };
  const s = new ActualizadorCdsService(c.cds, configuracion, d.datos, contexto, supabase as unknown as SupabaseService);
  const lanzar = async (pais = 'PE', p: { dias?: number; desde?: string } = {}) => {
    const fila = await s.lanzar(ANA, pais, p);
    await s.terminado(fila.id);
    return fila;
  };
  return { s, lanzar, contexto, ...d, ...c };
}

/** Las tablas de actualizaciones de Supabase, solo para leer (lo que mira el turno del país) */
function supabaseFalso(tablas: Record<string, unknown[] | { error: unknown }>) {
  return {
    from: (tabla: string) => {
      const t = tablas[tabla];
      const resultado = Array.isArray(t) ? { data: t, error: null } : t ? { data: null, error: t.error } : { data: [], error: null };
      const cadena: Record<string, unknown> = {
        select: () => cadena,
        eq: () => cadena,
        neq: () => cadena,
        order: () => cadena,
        limit: () => cadena,
        insert: () => cadena,
        delete: () => cadena,
        lt: () => cadena,
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (ok: (v: unknown) => unknown, mal?: (e: unknown) => unknown) => Promise.resolve(resultado).then(ok, mal),
      };
      return cadena;
    },
  } as never;
}
/** Una fila en curso; la de Ana (u1) si no se dice otra cosa */
const filaViva = (email: string, extra: Record<string, unknown> = {}) => ({
  usuario_id: email.startsWith('ana@') ? 'u1' : 'u2',
  usuario_email: email,
  inicio: new Date().toISOString(),
  latido: new Date().toISOString(),
  ...extra,
});

describe('Actualizar el Reporte de CDs en segundo plano', () => {
  it('deja un paso por CD con sus agendas, avanza agenda por agenda y guarda el reporte para todos', async () => {
    const m = montar();
    const fila = await m.lanzar('PE', { dias: 5, desde: '2099-01-10' });
    expect(m.contexto.identificarUsuario).toHaveBeenCalledWith('u1', 'ana@ripley.pe');
    expect(m.reporte).toHaveBeenCalledWith('PE', 5, '2099-01-10', expect.anything());
    // Primero las agendas de cada CD (con el primer alias como nombre), luego una a una
    expect(m.latidos[0]).toMatchObject({
      total: 4,
      hechas: 0,
      pasos: [
        { clave: '20026', titulo: 'Lurín', total: 2, hechas: 0 },
        { clave: '20027', titulo: 'CD Huachipa', total: 2, hechas: 0 },
      ],
    });
    expect(m.latidos.filter((l) => l.hechas).map((l) => l.hechas)).toEqual([1, 2, 3, 4]);
    expect(m.filas[0]).toMatchObject({ estado: 'terminada', error: null, hechas: 4, total: 4 });
    expect(m.guardados.PE).toMatchObject({ usuarioEmail: 'ana@ripley.pe', actualizacionId: fila.id });
    expect(m.guardados.PE.generado).toEqual(expect.any(String));
  });

  it('cada petición a Ripley queda en «Solicitudes» según termina, con el resumen al final', async () => {
    const m = montar({ falla: '20027' });
    const fila = await m.lanzar();
    expect(m.peticiones.map((p) => p.orden)).toEqual([1, 2, 3, 4]);
    expect(m.peticiones.every((p) => p.id === fila.id)).toBe(true);
    // Se van guardando agenda por agenda, no todas al final
    expect(m.espias.guardarPeticiones.mock.calls.filter(([, lote]) => lote.length).length).toBe(4);
    expect(m.filas[0].resumen).toEqual({ total: 4, error: 1, sinDatos: 0, omitidas: 0, consultados: 2 });
  });

  it('las agendas que no responden quedan en su CD y en el error, pero el reporte se guarda igual', async () => {
    const m = montar({ falla: '20027' });
    await m.lanzar();
    expect(m.filas[0]).toMatchObject({ estado: 'terminada', error: '1 agenda falló.' });
    expect(m.filas[0].pasos.find((p) => p.clave === '20027')).toMatchObject({ hechas: 2, errores: 1 });
    expect(m.guardados.PE).toBeDefined();
  });

  it('desde antes de hoy se toma desde hoy, y sin días se piden 3', async () => {
    const m = montar();
    await m.lanzar('PE', { desde: '2000-01-01' });
    const [, dias, desde] = m.reporte.mock.calls[0];
    expect(dias).toBe(3);
    expect(desde > '2000-01-01').toBe(true);
  });

  it('sin CDs configurados no empieza y dice dónde se configuran', async () => {
    const m = montar({ cdsConfigurados: [] });
    await expect(m.s.lanzar(ANA, 'CL')).rejects.toThrow(BadRequestException);
    expect(m.espias.crear).not.toHaveBeenCalled();
  });

  it('cancelada a mitad: las agendas que faltan no se piden y el reporte anterior se queda', async () => {
    let s: ActualizadorCdsService | null = null;
    let id = '';
    const m = montar({
      tras: (hechas) => {
        if (hechas === 2) void s!.cancelar('PE', id, ANA);
      },
    });
    s = m.s;
    const fila = await m.s.lanzar(ANA, 'PE');
    id = fila.id;
    await m.s.terminado(fila.id);
    expect(m.filas[0]).toMatchObject({ estado: 'cancelada', error: 'Cancelada por ana@ripley.pe.' });
    expect(m.filas[0].hechas).toBeLessThan(4);
    expect(m.guardados.PE).toBeUndefined();
  });

  it('si la dieron por abandonada mientras tanto, no pisa el reporte', async () => {
    const m = montar({
      tras: (hechas) => {
        if (hechas === 4) m.filas[0].estado = 'abandonada';
      },
    });
    await m.lanzar();
    expect(m.guardados.PE).toBeUndefined();
  });

  it('Perú y Chile se actualizan a la vez; dos veces el mismo país, no', async () => {
    const m = montar();
    const pe = await m.s.lanzar(ANA, 'PE');
    const cl = await m.s.lanzar(ANA, 'CL');
    await Promise.all([m.s.terminado(pe.id), m.s.terminado(cl.id)]);
    expect(Object.keys(m.guardados).sort()).toEqual(['CL', 'PE']);

    m.filas.push({ ...m.filas[0], id: 'otra', estado: 'en_curso' });
    await expect(m.s.lanzar(ANA, 'PE')).rejects.toThrow(ConflictException);
  });

  it('el estado le dice a cada uno qué otro reporte del país está actualizando él mismo', async () => {
    const m = montar({ otro: true });
    const e = await m.s.estado('PE', 'u1');
    expect(e.otroReporte).toMatchObject({ reporte: 'st', usuarioEmail: 'ana@ripley.pe', que: 'actualizando el Reporte ST' });
    expect(e.enCurso).toBeNull();
    // A otra persona no le frena: puede actualizar los CDs mientras Ana actualiza el ST
    expect((await m.s.estado('PE', 'u2')).otroReporte).toBeNull();
  });
});

describe('El turno del país entre reportes', () => {
  it('ve lo que la misma persona tiene en curso en otro reporte del país, no en el propio', async () => {
    const sb = supabaseFalso({ g12_actualizaciones: [filaViva('ana@ripley.pe')], cds_actualizaciones: [filaViva('ana@ripley.pe')] });
    expect(await otroReporteEnCurso(sb, 'PE', 'cds', 'u1')).toMatchObject({ reporte: 'g12', nombre: 'el G12' });
    expect(await otroReporteEnCurso(sb, 'PE', 'g12', 'u1')).toMatchObject({ reporte: 'cds' });
  });

  it('lo que actualiza otra persona no frena', async () => {
    const sb = supabaseFalso({ g12_actualizaciones: [filaViva('beto@ripley.pe')], st_actualizaciones: [filaViva('beto@ripley.pe')] });
    expect(await otroReporteEnCurso(sb, 'PE', 'cds', 'u1')).toBeNull();
    expect(await otroReporteEnCurso(sb, 'PE', 'cds', 'u2')).toMatchObject({ usuarioEmail: 'beto@ripley.pe' });
  });

  it('un cambio de días de RT o DT en el ST también ocupa el turno', async () => {
    const sb = supabaseFalso({ st_actualizaciones: [filaViva('ana@ripley.cl', { pasos: [{ clave: 'cambio:pickingRt:0' }] })] });
    expect((await otroReporteEnCurso(sb, 'CL', 'cds', 'u1'))?.que).toBe('cambiando días del picking en el Reporte ST');
  });

  it('no frena una sin latido hace más de 3 minutos, ni una tabla que falta o falla', async () => {
    const vieja = new Date(Date.now() - 4 * 60_000).toISOString();
    const sb = supabaseFalso({
      g12_actualizaciones: [{ usuario_id: 'u1', usuario_email: 'x', inicio: vieja, latido: vieja }],
      st_actualizaciones: { error: { code: '42P01', message: 'no existe' } },
    });
    expect(await otroReporteEnCurso(sb, 'PE', 'cds', 'u1')).toBeNull();
  });

  it('crear una actualización de CDs da 409 si la misma persona ya actualiza otro reporte del país', async () => {
    const sb = supabaseFalso({ st_actualizaciones: [filaViva('ana@ripley.pe')] });
    const datos = new DatosCdsService({ admin: sb } as unknown as SupabaseService);
    await expect(datos.crear('PE', ANA, { dias: 3, desde: '2099-01-01' })).rejects.toThrow(
      /Ya estás actualizando el Reporte ST de PE/,
    );
  });

  it('crear no da 409 si el otro reporte lo actualiza otra persona', async () => {
    const sb = supabaseFalso({ st_actualizaciones: [filaViva('beto@ripley.pe')] });
    const datos = new DatosCdsService({ admin: sb } as unknown as SupabaseService);
    // Pasa el turno; el falso no guarda la fila, así que falla después y por otra cosa
    await expect(datos.crear('PE', ANA, { dias: 3, desde: '2099-01-01' })).rejects.not.toThrow(/Ya estás/);
  });
});
