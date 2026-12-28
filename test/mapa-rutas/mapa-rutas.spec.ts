import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { RutaDistrito } from '../../src/configuracion/rutas/interfaces/rutas.interface.js';
import type { RutasService } from '../../src/configuracion/rutas/rutas.service.js';
import { ActualizadorMapaRutasService } from '../../src/mapa-rutas/actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from '../../src/mapa-rutas/configuracion-mapa-rutas.service.js';
import { ConsultaMapaRutasService } from '../../src/mapa-rutas/consulta-mapa-rutas.service.js';
import type { ActualizacionMapa, DatosMapaRutasService } from '../../src/mapa-rutas/datos-mapa-rutas.service.js';
import type { LecturasMapaRutasService } from '../../src/mapa-rutas/lecturas-mapa-rutas.service.js';
import { GuardarConfiguracionMapaRutasDto } from '../../src/mapa-rutas/dto/mapa-rutas.dto.js';
import type {
  EventoConsultaMapa,
  FotoMapaRutas,
  GrupoMapa,
  OplMapa,
} from '../../src/mapa-rutas/interfaces/mapa-rutas.interface.js';
import type { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import type { ConfiguracionReportesService } from '../../src/reportes/comun/configuracion-reportes.service.js';
import type { CatalogosRipleyService } from '../../src/ripley/catalogos.service.js';

/*
 * El mapa de rutas: solo los OPL de su configuración (en grupos), una foto que
 * cambia únicamente cuando alguien pulsa «Actualizar rutas» (todo el país, unos
 * grupos o un OPL), y la lectura de un OPL que hace cada persona, solo para ella.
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

function montarConfiguracion(o: { guardada?: OplMapa[]; grupos?: GrupoMapa[]; enCurso?: boolean } = {}) {
  let guardada: { opls?: OplMapa[]; grupos?: GrupoMapa[] } | null = o.grupos
    ? { grupos: o.grupos }
    : o.guardada
      ? { opls: o.guardada }
      : null;
  const configuraciones = {
    leer: vi.fn(async () => ({ configuracion: guardada, actualizadoPor: null, actualizadoEn: null })),
    guardar: vi.fn(async (_t: string, _p: string, c: { grupos: GrupoMapa[] }) => {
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
    enCurso: vi.fn(async () =>
      o.enCurso ? ({ usuarioEmail: 'beto@ripley.pe', pais: 'PE', hechas: 1, total: 4 } as ActualizacionMapa) : null,
    ),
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

type OplDto = GuardarConfiguracionMapaRutasDto['grupos'][number]['opls'];
/** Un solo grupo «Lima» con esos OPL */
const dto = (opls: OplDto, extra: Partial<GuardarConfiguracionMapaRutasDto> = {}) =>
  ({ pais: 'PE', grupos: [{ id: 'lima', nombre: 'Lima', opls }], ...extra }) as GuardarConfiguracionMapaRutasDto;

describe('Configuración del mapa de rutas', () => {
  it('resuelve el id y las zonas de un OPL nuevo y conserva los del que ya estaba', async () => {
    const m = montarConfiguracion({ guardada: [opl('1130', ['A', 'B'], { id: 'viejo' })] });
    const r = await m.s.guardar(
      'PE',
      dto([
        { code: '1130', color: '#ff0000' },
        { code: ' 2040 ', zonas: ['id-2040-Z2'] },
      ]),
      ANA,
    );
    expect(m.oficinaExacta).toHaveBeenCalledTimes(1);
    expect(m.oficinaExacta).toHaveBeenCalledWith('2040', 'PE', 'opl');
    expect(r.opls).toEqual([
      { ...opl('1130', ['A', 'B'], { id: 'viejo' }), color: '#ff0000', grupo: 'lima' },
      {
        grupo: 'lima',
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
    // Dentro del grupo no se guarda a qué grupo va (ya lo dice el grupo)
    expect(m.guardada()!.grupos![0].opls.every((o) => !('grupo' in o))).toBe(true);
    expect(m.registrarCambio).toHaveBeenCalledWith(
      { pais: 'PE', grupos: [{ grupo: 'General', opls: ['1130'] }] },
      { pais: 'PE', grupos: [{ grupo: 'Lima', opls: ['1130', '2040 (1 zonas)'] }] },
    );
  });

  it('lo guardado antes de los grupos se lee como un grupo «General»', async () => {
    const m = montarConfiguracion({ guardada: [opl('1130', ['A'])] });
    const l = await m.s.leer('PE');
    expect(l.grupos).toEqual([{ id: 'general', nombre: 'General', opls: [opl('1130', ['A'])] }]);
    expect(l.opls).toEqual([{ ...opl('1130', ['A']), grupo: 'general' }]);
  });

  it('los grupos nuevos toman un id de su nombre, sin repetir, y se guardan en orden', async () => {
    const m = montarConfiguracion({ grupos: [{ id: 'lima', nombre: 'Lima', opls: [opl('1130', ['A'])] }] });
    const r = await m.s
      .guardar(
        'PE',
        {
          pais: 'PE',
          grupos: [
            { nombre: 'Provincias del Sur', opls: [{ code: '2040' }] },
            { id: 'lima', nombre: 'Lima', opls: [{ code: '1130' }] },
            { nombre: 'Lima ', opls: [] },
          ],
        } as GuardarConfiguracionMapaRutasDto,
        ANA,
      )
      .catch((e: Error) => e);
    expect((r as Error).message).toContain('Hay dos grupos «Lima»');

    const bien = await m.s.guardar(
      'PE',
      {
        pais: 'PE',
        grupos: [
          { nombre: 'Provincias del Sur', opls: [{ code: '2040' }] },
          { id: 'lima', nombre: 'Lima', opls: [{ code: '1130' }] },
          { nombre: 'Lima Ñoño', opls: [] },
        ],
      } as GuardarConfiguracionMapaRutasDto,
      ANA,
    );
    expect(bien.grupos.map((g) => [g.id, g.nombre, g.opls.map((o) => o.code)])).toEqual([
      ['provincias-del-sur', 'Provincias del Sur', ['2040']],
      ['lima', 'Lima', ['1130']],
      ['lima-nono', 'Lima Ñoño', []],
    ]);
    expect(bien.opls.map((o) => [o.code, o.grupo])).toEqual([
      ['2040', 'provincias-del-sur'],
      ['1130', 'lima'],
    ]);
  });

  it('pasa la versión leída para el 409, salvo que se fuerce', async () => {
    const m = montarConfiguracion();
    const vacia = { grupos: [{ id: 'lima', nombre: 'Lima', opls: [] }] };
    await m.s.guardar('PE', dto([], { version: 'v1' }), ANA);
    expect(m.configuraciones.guardar).toHaveBeenLastCalledWith('mapa_rutas', 'PE', vacia, ANA, { esperado: 'v1' });
    await m.s.guardar('PE', dto([], { version: 'v1', forzar: true }), ANA);
    expect(m.configuraciones.guardar).toHaveBeenLastCalledWith('mapa_rutas', 'PE', vacia, ANA, { esperado: undefined });
  });

  it('rechaza repetidos (también entre grupos), códigos que Ripley no conoce y zonas ajenas, sin guardar', async () => {
    const m = montarConfiguracion();
    await expect(m.s.guardar('PE', dto([{ code: '1' }, { code: '1' }]), ANA)).rejects.toThrow('está dos veces');
    await expect(
      m.s.guardar(
        'PE',
        {
          pais: 'PE',
          grupos: [
            { nombre: 'A', opls: [{ code: '1' }] },
            { nombre: 'B', opls: [{ code: '1' }] },
          ],
        } as GuardarConfiguracionMapaRutasDto,
        ANA,
      ),
    ).rejects.toThrow('cada OPL va en un solo grupo');
    await expect(m.s.guardar('PE', dto([{ code: '9999' }]), ANA)).rejects.toThrow(BadRequestException);
    await expect(m.s.guardar('PE', dto([{ code: '1130', zonas: ['otra'] }]), ANA)).rejects.toThrow('no es del OPL');
    expect(m.configuraciones.guardar).not.toHaveBeenCalled();
  });

  it('no se guarda mientras alguien actualiza las rutas', async () => {
    const m = montarConfiguracion({ enCurso: true });
    await expect(m.s.guardar('PE', dto([{ code: '1130' }]), ANA)).rejects.toThrow(ConflictException);
  });

  it('el DTO valida el color, el nombre y el id de los grupos', async () => {
    const mal = plainToInstance(GuardarConfiguracionMapaRutasDto, {
      pais: 'PE',
      grupos: [{ nombre: 'Lima', opls: [{ code: '1', color: 'rojo' }] }],
    });
    expect((await validate(mal)).length).toBe(1);
    const sinNombre = plainToInstance(GuardarConfiguracionMapaRutasDto, {
      pais: 'PE',
      grupos: [{ id: 'X Y', nombre: '', opls: [] }],
    });
    expect((await validate(sinNombre)).length).toBe(1);
    const bien = plainToInstance(GuardarConfiguracionMapaRutasDto, {
      pais: 'CL',
      grupos: [{ id: 'santiago', nombre: 'Santiago', opls: [{ code: '1', color: '#00aa11', zonas: null }] }],
    });
    expect(await validate(bien)).toEqual([]);
  });
});

// ───────── Actualización y foto ─────────

function montarActualizador(o: {
  configurados: OplMapa[];
  /** Los grupos de la configuración; sin ellos, todos los OPL en «lima» */
  grupos?: { id: string; nombre: string; codes: string[] }[];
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
    crear: vi.fn(
      async (pais: string, u: { email: string }, parametros: ActualizacionMapa['parametros'], pasos: unknown[]) => {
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
          parametros,
        } as ActualizacionMapa;
        filas.push(f);
        return { ...f };
      },
    ),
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
  const grupos = o.grupos ?? [{ id: 'lima', nombre: 'Lima', codes: o.configurados.map((x) => x.code) }];
  const conGrupo = o.configurados.map((x) => ({ ...x, grupo: grupos.find((g) => g.codes.includes(x.code))?.id }));
  const configuracion = {
    opls: vi.fn(async () => conGrupo),
    leer: vi.fn(async () => ({
      grupos: grupos.map((g) => ({ id: g.id, nombre: g.nombre, opls: conGrupo.filter((x) => x.grupo === g.id) })),
      opls: conGrupo,
    })),
    // Un OPL sin zonas es uno buscado: Ripley le da las suyas (el 7777 no existe)
    refrescarZonas: vi.fn(async (_p: string, x: OplMapa) => {
      if (x.code === '7777') throw new Error('No hay un OPL con código 7777 en Ripley PE.');
      return x.zonas.length
        ? x
        : { ...x, id: `id-${x.code}`, nombre: `OPL ${x.code}`, zonas: [{ mainZone: 'Z9', nombre: 'Zona Z9' }] };
    }),
  };
  const listarRutas = vi.fn(async (zonas: string[]) => {
    const r = o.rutasPorZona[zonas[0]] ?? [];
    if (r instanceof Error) throw r;
    return { total: r.length, activas: 0, rutas: r };
  });
  const lecturas = {
    servicios: vi.fn(async () => ({ filas: o.servicios ?? [], consultas: [{ error: null }] })),
    geografiaGuardada: vi.fn(async () => (o.geografia ?? []).map((g) => ({ ...g, identifier: '' }))),
  };
  const contexto = { identificarUsuario: vi.fn(), ejecutar: (fn: () => unknown) => fn() };
  const s = new ActualizadorMapaRutasService(
    configuracion as never,
    datos as unknown as DatosMapaRutasService,
    { listarRutas } as unknown as RutasService,
    lecturas as unknown as LecturasMapaRutasService,
    contexto as unknown as ContextoPeticion,
    supabaseVacio,
  );
  const lanzar = async (que: { opl?: string; grupos?: string[] } = {}) => {
    const a = await s.lanzar(ANA, 'PE', que);
    await s.terminado(a.id);
    return filas.find((f) => f.id === a.id)!;
  };
  return { s, lanzar, datos, lecturas, listarRutas, foto: () => foto, contexto, configuracion };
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
    expect(m.lecturas.servicios).toHaveBeenCalledWith(['id-1130', 'id-2040'], 'PE', ['DP']);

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
    expect(f.lugares.d3).toEqual({
      region: 'Callao',
      provincia: 'Prov. Const. del Callao',
      distrito: 'Bellavista',
      identifier: '',
    });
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
      opls: [
        {
          code: '2040',
          nombre: 'OPL 2040',
          color: null,
          zonas: [],
          leidoEn: '2026-12-19T00:00:00Z',
          error: null,
          buscado: false,
        },
      ],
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
    const a = await m.lanzar({ opl: '1130' });
    expect(a.parametros).toEqual({ opl: '1130', grupos: null });
    expect(m.listarRutas).toHaveBeenCalledTimes(1);
    expect(m.lecturas.geografiaGuardada).not.toHaveBeenCalled();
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

  it('sin OPL configurados no actualiza, y un OPL fuera de la configuración no se lee aquí', async () => {
    await expect(montarActualizador({ configurados: [], rutasPorZona: {} }).s.lanzar(ANA, 'PE')).rejects.toThrow(
      'No hay OPL configurados',
    );
    await expect(
      montarActualizador({ configurados: [opl('1130', [])], rutasPorZona: {} }).s.lanzar(ANA, 'PE', { opl: '7777' }),
    ).rejects.toThrow('no está en la configuración');
  });

  it('unos grupos: lee solo sus OPL y deja los demás como estaban', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1']), opl('2040', ['Z3']), opl('3050', ['Z4'])],
      grupos: [
        { id: 'lima', nombre: 'Lima', codes: ['1130', '2040'] },
        { id: 'sur', nombre: 'Sur', codes: ['3050'] },
      ],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z3: [ruta('Z3', 'R3', 'd2')], Z4: [ruta('Z4', 'R4', 'd3')] },
      geografia: GEO,
    });
    await m.lanzar();
    m.listarRutas.mockClear();
    const a = await m.lanzar({ grupos: ['sur'] });
    expect(a.parametros).toEqual({ opl: null, grupos: [{ id: 'sur', nombre: 'Sur' }] });
    expect(m.listarRutas).toHaveBeenCalledTimes(1);
    expect(m.listarRutas).toHaveBeenCalledWith(['Z4'], 'PE');
    expect(m.foto()!.rutas.map((r) => r.opl)).toEqual(['1130', '2040', '3050']);

    // Todos los grupos es todo el país; un grupo que ya no está, no empieza
    expect((await m.lanzar({ grupos: ['lima', 'sur'] })).parametros).toEqual({ opl: null, grupos: null });
    await expect(m.s.lanzar(ANA, 'PE', { grupos: ['norte'] })).rejects.toThrow('Algún grupo ya no está');
  });

  it('lo que se buscó antes (cuando se guardaba en la foto) sale con cualquier actualización', async () => {
    const previa = {
      pais: 'PE',
      generado: 'x',
      usuarioEmail: null,
      actualizacionId: null,
      opls: [{ code: '5555', nombre: 'OPL 5555', color: null, zonas: [], leidoEn: 'x', error: null, buscado: true }],
      lugares: {},
      rutas: [{ opl: '5555', mainZone: 'Z9', mainRoute: 'R9', distrito: 'd2' }],
      avisos: [],
    } as unknown as FotoMapaRutas;
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1'])],
      previa,
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')] },
      geografia: GEO,
    });
    await m.lanzar({ opl: '1130' });
    expect(m.foto()!.opls.map((o) => [o.code, o.buscado])).toEqual([['1130', false]]);
    expect(m.foto()!.rutas.map((r) => r.opl)).toEqual(['1130']);
  });

  it('el estado dice si hay una en curso y la versión de la foto', async () => {
    const m = montarActualizador({
      configurados: [opl('1130', ['Z1'])],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')] },
      geografia: GEO,
    });
    await m.lanzar();
    const e = await m.s.estado('PE', 'u1');
    expect(e.enCurso).toBeNull();
    expect(e.ultima?.estado).toBe('terminada');
    expect(e.version).toBe(m.foto()!.generado);
    expect(e.otroReporte).toBeNull();
  });
});

// ───────── La lectura de cada persona («Rutas por OPL») ─────────

function montarConsulta(o: {
  configurados: OplMapa[];
  rutasPorZona: Record<string, RutaDistrito[] | Error>;
  foto?: FotoMapaRutas | null;
}) {
  const configuracion = {
    opls: vi.fn(async () => o.configurados),
    refrescarZonas: vi.fn(async (_p: string, x: OplMapa) => {
      if (x.code === '7777') throw new Error('No hay un OPL con código 7777 en Ripley PE.');
      return x.zonas.length
        ? x
        : {
            ...x,
            id: `id-${x.code}`,
            nombre: `OPL ${x.code}`,
            zonas: ['Z8', 'Z9', 'Z7'].map((z) => ({ mainZone: z, nombre: `Zona ${z}` })),
          };
    }),
  };
  const listarRutas = vi.fn(async (zonas: string[]) => {
    const r = o.rutasPorZona[zonas[0]] ?? [];
    if (r instanceof Error) throw r;
    return { total: r.length, activas: 0, rutas: r };
  });
  const actualizador = {
    ponerServicios: vi.fn(async () => undefined),
    lugares: vi.fn(async (_p: string, rutas: { distrito: string }[]) =>
      Object.fromEntries(
        rutas.map((r) => [r.distrito, { region: 'Lima', provincia: 'Lima', distrito: r.distrito, identifier: '' }]),
      ),
    ),
  };
  const datos = { leerFoto: vi.fn(async () => o.foto ?? null), crear: vi.fn(), guardarFoto: vi.fn() };
  const s = new ConsultaMapaRutasService(
    configuracion as never,
    actualizador as never,
    datos as unknown as DatosMapaRutasService,
    { listarRutas } as unknown as RutasService,
  );
  const todo = async (code: string, seFue = () => false) => {
    const eventos: EventoConsultaMapa[] = [];
    for await (const e of s.consultar('PE', code, seFue)) eventos.push(e);
    return eventos;
  };
  return { s, todo, datos, listarRutas, actualizador };
}

describe('Leer un OPL solo para quien lo busca', () => {
  it('cuenta el avance por zona y da sus rutas sin tocar la foto ni el turno del país', async () => {
    const m = montarConsulta({
      configurados: [],
      rutasPorZona: { Z8: [ruta('Z8', 'R8', 'd1')], Z9: [ruta('Z9', 'R9', 'd2')], Z7: new Error('502') },
    });
    const eventos = await m.todo('5555');
    expect(eventos.filter((e) => e.tipo === 'avance').map((e) => e.tipo === 'avance' && e.hechas)).toEqual([
      0, 0, 2, 3,
    ]);
    const r = eventos.at(-1)!;
    expect(r.tipo).toBe('resultado');
    if (r.tipo !== 'resultado') return;
    expect(r.opl).toMatchObject({ code: '5555', nombre: 'OPL 5555', buscado: true, error: '1 de 3 zonas fallaron.' });
    expect(r.rutas.map((x) => x.mainRoute)).toEqual(['R8', 'R9']);
    expect(Object.keys(r.lugares)).toEqual(['d1', 'd2']);
    expect(r.avisos[0]).toContain('5555');
    expect(m.datos.crear).not.toHaveBeenCalled();
    expect(m.datos.guardarFoto).not.toHaveBeenCalled();
  });

  it('un OPL configurado se lee con todas sus zonas y su color', async () => {
    const m = montarConsulta({
      configurados: [opl('1130', ['Z1', 'Z2'], { elegidas: ['Z1'], color: '#112233' })],
      rutasPorZona: { Z1: [ruta('Z1', 'R1', 'd1')], Z2: [ruta('Z2', 'R2', 'd2')] },
    });
    const r = (await m.todo('1130')).at(-1)!;
    if (r.tipo !== 'resultado') throw new Error('sin resultado');
    expect(r.opl).toMatchObject({ code: '1130', color: '#112233', buscado: false, error: null });
    expect(r.rutas.map((x) => x.mainZone)).toEqual(['Z1', 'Z2']);
  });

  it('si quien pidió se va, deja de leer y no da resultado', async () => {
    let ido = false;
    const m = montarConsulta({ configurados: [], rutasPorZona: {} });
    m.listarRutas.mockImplementation(async () => {
      ido = true;
      return { total: 0, activas: 0, rutas: [] };
    });
    const eventos = await m.todo('5555', () => ido);
    expect(m.listarRutas).toHaveBeenCalledTimes(2);
    expect(eventos.some((e) => e.tipo === 'resultado')).toBe(false);
    expect(m.actualizador.ponerServicios).not.toHaveBeenCalled();
  });

  it('un código que Ripley no conoce es un error', async () => {
    const m = montarConsulta({ configurados: [], rutasPorZona: {} });
    await expect(m.todo('7777')).rejects.toThrow(BadRequestException);
  });
});
