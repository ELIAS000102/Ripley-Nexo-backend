import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { RutaDistrito } from '../../src/configuracion/rutas/interfaces/rutas.interface.js';
import type { RutasService } from '../../src/configuracion/rutas/rutas.service.js';
import { ActualizadorMapaRutasService } from '../../src/mapa-rutas/actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from '../../src/mapa-rutas/configuracion-mapa-rutas.service.js';
import type { ActualizacionMapa, DatosMapaRutasService } from '../../src/mapa-rutas/datos-mapa-rutas.service.js';
import type { DiagnosticoMapaRutasService } from '../../src/mapa-rutas/diagnostico-mapa-rutas.service.js';
import { GuardarConfiguracionMapaRutasDto } from '../../src/mapa-rutas/dto/mapa-rutas.dto.js';
import type { FotoMapaRutas, OplMapa } from '../../src/mapa-rutas/interfaces/mapa-rutas.interface.js';
import type { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import type { ConfiguracionReportesService } from '../../src/reportes/comun/configuracion-reportes.service.js';
import type { CatalogosRipleyService } from '../../src/ripley/catalogos.service.js';

/*
 * El mapa de rutas: solo los OPL de su configuración, y una foto que cambia
 * únicamente cuando alguien pulsa «Actualizar rutas» (todo el país o un OPL).
 */

const ANA = { id: 'u1', email: 'ana@ripley.pe' };

const opl = (code: string, zonas: string[], extra: Partial<OplMapa> = {}): OplMapa => ({
  code,
  nombre: `OPL ${code}`,
  id: `id-${code}`,
  zonas: zonas.map((z) => ({ mainZone: z, nombre: `Zona ${z}` })),
  elegidas: null,
  color: null,
  ...extra,
});

const ruta = (mainZone: string, mainRoute: string, distrito: string, activa = true): RutaDistrito => ({
  mainZone,
  mainRoute,
  distrito: { id: distrito, nombre: `Distrito ${distrito}` },
  formato: { id: 1, nombre: 'Días' },
  ultimaMilla: 1,
  frecuencia: [1, 3, 5],
  volumenMin: { id: 's1', nombre: 'Super Pequeño', code: '5' },
  volumenMax: { id: 's4', nombre: 'Chico', code: '25' },
  activa,
});

/** Supabase solo para el turno del país (nadie actualiza otro reporte) */
const supabaseVacio = {
  admin: {
    from: () => {
      const cadena: Record<string, unknown> = {
        select: () => cadena,
        eq: () => cadena,
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      return cadena;
    },
  },
} as unknown as SupabaseService;

// ───────── Configuración ─────────

function montarConfiguracion(o: { guardada?: OplMapa[]; enCurso?: boolean } = {}) {
  let guardada: { opls: OplMapa[] } | null = o.guardada ? { opls: o.guardada } : null;
  const configuraciones = {
    leer: vi.fn(async () => ({ configuracion: guardada, actualizadoPor: null, actualizadoEn: null })),
    guardar: vi.fn(async (_t: string, _p: string, c: { opls: OplMapa[] }) => {
      guardada = c;
      return '2026-12-20T10:00:00Z';
    }),
  };
  const oficinaExacta = vi.fn(async (code: string) =>
    code === '9999' ? null : { id: `id-${code}`, code, name: `OPL ${code}` },
  );
  const listarZonas = vi.fn(async (id: string) => [
    { mainZone: `${id}-Z1`, nombre: 'Zona 1' },
    { mainZone: `${id}-Z2`, nombre: 'Zona 2' },
  ]);
  const datos = {
    enCurso: vi.fn(async () => (o.enCurso ? ({ usuarioEmail: 'beto@ripley.pe', pais: 'PE', hechas: 1, total: 4 } as ActualizacionMapa) : null)),
  };
  const registrarCambio = vi.fn();
  const s = new ConfiguracionMapaRutasService(
    configuraciones as unknown as ConfiguracionReportesService,
    { oficinaExacta } as unknown as CatalogosRipleyService,
    { listarZonas } as unknown as RutasService,
    datos as unknown as DatosMapaRutasService,
    { registrarCambio } as unknown as ContextoPeticion,
  );
  return { s, configuraciones, oficinaExacta, listarZonas, registrarCambio, guardada: () => guardada };
}

const dto = (opls: GuardarConfiguracionMapaRutasDto['opls'], extra: Partial<GuardarConfiguracionMapaRutasDto> = {}) =>
  ({ pais: 'PE', opls, ...extra }) as GuardarConfiguracionMapaRutasDto;

describe('Configuración del mapa de rutas', () => {
  it('resuelve el id y las zonas de un OPL nuevo y conserva los del que ya estaba', async () => {
    const m = montarConfiguracion({ guardada: [opl('1130', ['A', 'B'], { id: 'viejo' })] });
    const r = await m.s.guardar('PE', dto([{ code: '1130', color: '#ff0000' }, { code: ' 2040 ', zonas: ['id-2040-Z2'] }]), ANA);
    expect(m.oficinaExacta).toHaveBeenCalledTimes(1);
    expect(m.oficinaExacta).toHaveBeenCalledWith('2040', 'PE', 'opl');
    expect(r.opls).toEqual([
      { ...opl('1130', ['A', 'B'], { id: 'viejo' }), color: '#ff0000' },
      {
        code: '2040',
        nombre: 'OPL 2040',
        id: 'id-2040',
        zonas: [
          { mainZone: 'id-2040-Z1', nombre: 'Zona 1' },
          { mainZone: 'id-2040-Z2', nombre: 'Zona 2' },
        ],
        elegidas: ['id-2040-Z2'],
        color: null,
      },
    ]);
    expect(m.registrarCambio).toHaveBeenCalledWith(
      { pais: 'PE', opls: ['1130'] },
      { pais: 'PE', opls: ['1130', '2040 (1 zonas)'] },
    );
  });

  it('pasa la versión leída para el 409, salvo que se fuerce', async () => {
    const m = montarConfiguracion();
    await m.s.guardar('PE', dto([], { version: 'v1' }), ANA);
    expect(m.configuraciones.guardar).toHaveBeenLastCalledWith('mapa_rutas', 'PE', { opls: [] }, ANA, { esperado: 'v1' });
    await m.s.guardar('PE', dto([], { version: 'v1', forzar: true }), ANA);
    expect(m.configuraciones.guardar).toHaveBeenLastCalledWith('mapa_rutas', 'PE', { opls: [] }, ANA, { esperado: undefined });
  });

  it('rechaza repetidos, códigos que Ripley no conoce y zonas ajenas, sin guardar', async () => {
    const m = montarConfiguracion();
    await expect(m.s.guardar('PE', dto([{ code: '1' }, { code: '1' }]), ANA)).rejects.toThrow('está dos veces');
    await expect(m.s.guardar('PE', dto([{ code: '9999' }]), ANA)).rejects.toThrow(BadRequestException);
    await expect(m.s.guardar('PE', dto([{ code: '1130', zonas: ['otra'] }]), ANA)).rejects.toThrow('no es del OPL');
    expect(m.configuraciones.guardar).not.toHaveBeenCalled();
  });

  it('no se guarda mientras alguien actualiza las rutas', async () => {
    const m = montarConfiguracion({ enCurso: true });
    await expect(m.s.guardar('PE', dto([{ code: '1130' }]), ANA)).rejects.toThrow(ConflictException);
  });

  it('el DTO valida el color y el tope de OPL', async () => {
    const mal = plainToInstance(GuardarConfiguracionMapaRutasDto, { pais: 'PE', opls: [{ code: '1', color: 'rojo' }] });
    expect((await validate(mal)).length).toBe(1);
    const bien = plainToInstance(GuardarConfiguracionMapaRutasDto, {
      pais: 'CL',
      opls: [{ code: '1', color: '#00aa11', zonas: null }],
    });
    expect(await validate(bien)).toEqual([]);
  });
});

// ───────── Actualización y foto ─────────

function montarActualizador(o: {
  configurados: OplMapa[];
  previa?: FotoMapaRutas | null;
  rutasPorZona: Record<string, RutaDistrito[] | Error>;
  servicios?: Array<{ id: string; typeOfService: string }>;
  geografia?: Array<{ id: string; region: string; provincia: string | null; distrito: string }>;
}) {
  const filas: ActualizacionMapa[] = [];
  let foto: FotoMapaRutas | null = o.previa ?? null;
  const datos = {
    enCurso: vi.fn(async () => filas.find((f) => f.estado === 'en_curso') ?? null),
    ultima: vi.fn(async () => filas.filter((f) => f.estado !== 'en_curso').at(-1) ?? null),
    crear: vi.fn(async (pais: string, u: { email: string }, oplCode: string | null, pasos: unknown[]) => {
      if (filas.some((f) => f.estado === 'en_curso')) throw new ConflictException('ocupado');
      const f = {
        id: `a${filas.length + 1}`,
        pais,
        estado: 'en_curso',
        usuarioEmail: u.email,
        inicio: new Date().toISOString(),
        fin: null,
        latido: null,
        hechas: 0,
        total: 0,
        actual: null,
        error: null,
        pasos,
        parametros: { opl: oplCode },
      } as ActualizacionMapa;
      filas.push(f);
      return { ...f };
    }),
    latir: vi.fn(async (id: string, avance: Partial<ActualizacionMapa> = {}) => {
      const f = filas.find((x) => x.id === id);
      if (!f || f.estado !== 'en_curso') return false;
      Object.assign(f, structuredClone(avance));
      return true;
    }),
    terminar: vi.fn(async (id: string, estado: ActualizacionMapa['estado'], error?: string | null) => {
      const f = filas.find((x) => x.id === id);
      if (f?.estado === 'en_curso') Object.assign(f, { estado, error: error ?? null });
    }),
    leerFoto: vi.fn(async () => foto),
    guardarFoto: vi.fn(async (f: FotoMapaRutas) => {
      foto = f;
    }),
    versionFoto: vi.fn(async () => foto?.generado ?? null),
  };
  const configuracion = {
    opls: vi.fn(async () => o.configurados),
    // Un OPL sin zonas es uno buscado: Ripley le da las suyas (el 7777 no existe)
    refrescarZonas: vi.fn(async (_p: string, x: OplMapa) => {
      if (x.code === '7777') throw new Error('No hay un OPL con código 7777 en Ripley PE.');
      return x.zonas.length ? x : { ...x, id: `id-${x.code}`, nombre: `OPL ${x.code}`, zonas: [{ mainZone: 'Z9', nombre: 'Zona Z9' }] };
    }),
  };
  const listarRutas = vi.fn(async (zonas: string[]) => {
    const r = o.rutasPorZona[zonas[0]] ?? [];
    if (r instanceof Error) throw r;
    return { total: r.length, activas: 0, rutas: r };
  });
  const diagnostico = {
    servicios: vi.fn(async () => ({ filas: o.servicios ?? [], consultas: [{ error: null }] })),
    geografia: vi.fn(async () => (o.geografia ?? []).map((g) => ({ ...g, identifier: '' }))),
  };
  const contexto = { identificarUsuario: vi.fn(), ejecutar: (fn: () => unknown) => fn() };
  const s = new ActualizadorMapaRutasService(
    configuracion as never,
    datos as unknown as DatosMapaRutasService,
    { listarRutas } as unknown as RutasService,
    diagnostico as unknown as DiagnosticoMapaRutasService,
    contexto as unknown as ContextoPeticion,
    supabaseVacio,
  );
  const lanzar = async (oplCode?: string) => {
    const a = await s.lanzar(ANA, 'PE', oplCode);
    await s.terminado(a.id);
    return filas.find((f) => f.id === a.id)!;
  };
  return { s, lanzar, datos, diagnostico, listarRutas, foto: () => foto, contexto };
}

const GEO = [
  { id: 'd1', region: 'Lima', provincia: 'Lima', distrito: 'Miraflores' },
  { id: 'd2', region: 'Lima', provincia: 'Lima', distrito: 'Barranco' },
  { id: 'd3', region: 'Callao', provincia: 'Prov. Const. del Callao', distrito: 'Bellavista' },
];

describe('Actualizar las rutas del mapa (solo a mano)', () => {
  it('lee las zonas de cada OPL configurado, pone servicios y lugares, y publica la foto', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1', 'Z2'], { color: '#112233' }), opl('2040', ['Z3'])],
      rutasPorZona: {
        Z1: [ruta('Z1', 'R1', 'd1'), ruta('Z1', 'R1', 'd2', false)],
        Z2: [ruta('Z2', 'R2', 'd3')],
        Z3: [ruta('Z3', 'R3', 'd1')],
      },
      servicios: [
        { id: 'R1', typeOfService: 'SE' },
        { id: 'R1', typeOfService: 'ST' },
        { id: 'R3', typeOfService: 'SE' },
      ],
      geografia: GEO,
    });
    const a = await m.lanzar();
    expect(a.estado).toBe('terminada');
    expect(a.error).toBeNull();
    expect(m.contexto.identificarUsuario).toHaveBeenCalledWith('u1', 'ana@ripley.pe');
    expect(m.diagnostico.servicios).toHaveBeenCalledWith(['id-1130', 'id-2040'], 'PE', ['DP']);

    const f = m.foto()!;
    expect(f.opls.map((o) => [o.code, o.color, o.error])).toEqual([
      ['1130', '#112233', null],
      ['2040', null, null],
    ]);
    expect(f.rutas).toHaveLength(4);
    expect(f.rutas[0]).toEqual({
      opl: '1130',
      mainZone: 'Z1',
      mainRoute: 'R1',
      distrito: 'd1',
      nombre: 'Distrito d1',
      activa: true,
      frecuencia: [1, 3, 5],
      ultimaMilla: 1,
      formato: 'Días',
      volumenMin: 'Super Pequeño',
      volumenMax: 'Chico',
      servicios: ['SE', 'ST'],
    });
    expect(f.rutas.find((r) => r.mainRoute === 'R2')!.servicios).toEqual([]);
    expect(Object.keys(f.lugares).sort()).toEqual(['d1', 'd2', 'd3']);
    expect(f.lugares.d3).toEqual({ region: 'Callao', provincia: 'Prov. Const. del Callao', distrito: 'Bellavista', identifier: '' });
    expect(f.avisos).toEqual([]);
  });

  it('solo las zonas elegidas del OPL', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1', 'Z2'], { elegidas: ['Z2'] })],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z2: [ruta('Z2', 'R2', 'd3')] },
      geografia: GEO,
    });
    await m.lanzar();
    expect(m.listarRutas).toHaveBeenCalledTimes(1);
    expect(m.foto()!.rutas.map((r) => r.mainZone)).toEqual(['Z2']);
    expect(m.foto()!.opls[0].zonas).toEqual([{ mainZone: 'Z2', nombre: 'Zona Z2' }]);
  });

  it('un OPL: solo lee ese y deja los demás como estaban en la foto anterior, sin releer la geografía', async () => {
    const previa: FotoMapaRutas = {
      pais: 'PE',
      generado: '2026-12-19T00:00:00Z',
      usuarioEmail: null,
      actualizacionId: null,
      opls: [{ code: '2040', nombre: 'OPL 2040', color: null, zonas: [], leidoEn: '2026-12-19T00:00:00Z', error: null, buscado: false }],
      lugares: Object.fromEntries(GEO.map((g) => [g.id, { ...g, identifier: '' }])),
      rutas: [{ ...ruta('Z3', 'R3', 'd2'), opl: '2040', distrito: 'd2' } as never],
      avisos: [],
    };
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1']), opl('2040', ['Z3'])],
      previa,
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z3: [ruta('Z3', 'R9', 'd3')] },
      geografia: GEO,
    });
    const a = await m.lanzar('1130');
    expect(a.parametros).toEqual({ opl: '1130' });
    expect(m.listarRutas).toHaveBeenCalledTimes(1);
    expect(m.diagnostico.geografia).not.toHaveBeenCalled();
    const f = m.foto()!;
    expect(f.opls.find((o) => o.code === '2040')!.leidoEn).toBe('2026-12-19T00:00:00Z');
    expect(f.rutas.map((r) => `${r.opl}:${r.mainRoute}`)).toEqual(['1130:R1', '2040:R3']);
  });

  it('una zona que falla conserva lo de la foto anterior y queda anotada', async () => {
    const previa = {
      pais: 'PE',
      generado: 'x',
      usuarioEmail: null,
      actualizacionId: null,
      opls: [],
      lugares: {},
      rutas: [{ opl: '1130', mainZone: 'Z2', mainRoute: 'Rviejo', distrito: 'd3' }],
      avisos: [],
    } as unknown as FotoMapaRutas;
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1', 'Z2'])],
      previa,
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z2: new Error('502') },
      geografia: GEO,
    });
    const a = await m.lanzar();
    expect(a.estado).toBe('terminada');
    expect(a.error).toBe('1 OPL no se pudo leer entero.');
    const f = m.foto()!;
    expect(f.rutas.map((r) => r.mainRoute)).toEqual(['R1', 'Rviejo']);
    expect(f.opls[0].error).toBe('1 de 2 zonas fallaron.');
    expect(f.avisos[0]).toContain('1130');
  });

  it('avisa de los distritos que no están en el árbol de regiones', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1'])],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1'), ruta('Z1', 'R1', 'dx')] },
      geografia: GEO,
    });
    await m.lanzar();
    expect(Object.keys(m.foto()!.lugares)).toEqual(['d1']);
    expect(m.foto()!.avisos).toEqual(['1 distrito de las rutas no está en el árbol de regiones de Ripley.']);
  });

  it('sin OPL configurados no actualiza todo, y un OPL que Ripley no conoce no empieza', async () => {
    await expect(montarActualizador({ configurados: [], rutasPorZona: {} }).s.lanzar(ANA, 'PE')).rejects.toThrow(
      'No hay OPL configurados',
    );
    await expect(
      montarActualizador({ configurados: [opl('1130', [])], rutasPorZona: {} }).s.lanzar(ANA, 'PE', '7777'),
    ).rejects.toThrow('No hay un OPL con código 7777');
  });

  it('un OPL buscado fuera de la configuración se lee entero y queda en la foto hasta actualizar todo', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1'])],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z9: [ruta('Z9', 'R9', 'd2')] },
      geografia: GEO,
    });
    await m.lanzar();
    const a = await m.lanzar('5555');
    expect(a.estado).toBe('terminada');
    let f = m.foto()!;
    expect(f.opls.map((o) => [o.code, o.nombre, o.buscado])).toEqual([
      ['1130', 'OPL 1130', false],
      ['5555', 'OPL 5555', true],
    ]);
    expect(f.rutas.map((r) => `${r.opl}:${r.mainRoute}`)).toEqual(['1130:R1', '5555:R9']);

    // Leer otra vez un configurado no lo quita; actualizar todo, sí
    await m.lanzar('1130');
    expect(m.foto()!.opls.map((o) => o.code)).toEqual(['1130', '5555']);
    await m.lanzar();
    f = m.foto()!;
    expect(f.opls.map((o) => o.code)).toEqual(['1130']);
    expect(f.rutas.map((r) => r.opl)).toEqual(['1130']);
  });

  it('el estado dice si hay una en curso y la versión de la foto', async () => {
    const m = montarActualizador({ configurados: [opl('1130', ['Z1'])], rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')] }, geografia: GEO });
    await m.lanzar();
    const e = await m.s.estado('PE', 'u1');
    expect(e.enCurso).toBeNull();
    expect(e.ultima?.estado).toBe('terminada');
    expect(e.version).toBe(m.foto()!.generado);
    expect(e.otroReporte).toBeNull();
  });
});
