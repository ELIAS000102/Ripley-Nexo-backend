import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import { ExcelMapaRutasService } from '../../src/mapa-rutas/excel-mapa-rutas.service.js';
import type { EventoIdsMapa, IdsMapaRutas } from '../../src/mapa-rutas/interfaces/ids-mapa-rutas.interface.js';
import type { FotoMapaRutas, GrupoMapa, OplMapa } from '../../src/mapa-rutas/interfaces/mapa-rutas.interface.js';
import { RefrescoIdsMapaRutasService } from '../../src/mapa-rutas/refresco-ids-mapa-rutas.service.js';
import { montarIds } from './ayuda.js';

/** El Excel de la configuración del mapa (con todos los ids) y «Actualizar ids» */

const zona = (z: string) => ({ mainZone: z, nombre: `Zona ${z}` });
const opl = (code: string, zonas: string[], extra: Partial<OplMapa> = {}): OplMapa => ({
  code,
  nombre: `OPL ${code}`,
  id: `id-${code}`,
  zonas: zonas.map(zona),
  elegidas: null,
  color: null,
  ...extra,
});
const GRUPOS: GrupoMapa[] = [
  { id: 'lima', nombre: 'Lima', opls: [opl('1130', ['Z1', 'Z2'], { elegidas: ['Z2'], color: '#aa0011' }), opl('2040', ['Z3'])] },
  { id: 'sur', nombre: 'Sur', opls: [] },
];
const GUARDADOS: Partial<IdsMapaRutas> = {
  opls: {
    '1130': {
      id: 'id-1130',
      nombre: 'OPL 1130',
      leidoEn: '2026-12-31T00:00:00Z',
      zonas: ['Z1', 'Z2'].map((z) => ({ ...zona(z), mainWizard: `w-${z}` })),
    },
  },
  consulta: {
    metodo: { id: 'm-dp', code: 'DP', label: 'DP - Despacho', typeOfServices: [{ id: 's-se', code: 'SE', label: 'SE' }] },
    origenes: [{ id: 3, code: 'store', label: 'Tienda' }],
  },
  lugares: { d1: { region: 'R15', provincia: 'P1501', codigo: '70102' } },
  rutas: {
    porOpl: { '1130': [['Z2', 'MR1', 'd1', 2, 'v-min', 'v-max']] },
    servicios: { MR1: [['SE', 'agenda-1', 'servicio-1']] },
    volumenes: { 'v-min': { nombre: 'Chico', code: '25' } },
  },
  resumen: { rutas: 1, distritos: 1, servicios: 1, porOpl: { '1130': 1 } },
};
const FOTO = {
  opls: [{ code: '1130', zonas: [zona('Z2')] }],
  lugares: { d1: { region: 'Callao', provincia: 'Callao', distrito: 'Bellavista', identifier: '070102' } },
  rutas: [
    {
      opl: '1130',
      mainZone: 'Z2',
      mainRoute: 'MR1',
      distrito: 'd1',
      nombre: 'Bellavista',
      activa: true,
      frecuencia: [5, 1, 3],
      ultimaMilla: 1,
      formato: 'Horas',
      volumenMin: 'Chico',
      volumenMax: 'Grande',
      servicios: ['SE'],
    },
  ],
} as unknown as FotoMapaRutas;

function montar(o: { foto?: FotoMapaRutas; grupos?: GrupoMapa[]; zonas?: (id: string) => string[]; enCurso?: boolean; sinTabla?: boolean } = {}) {
  const grupos = o.grupos ?? GRUPOS;
  const i = montarIds({ guardados: GUARDADOS, zonas: o.zonas, sinTabla: o.sinTabla });
  const opls = () => grupos.flatMap((g) => g.opls);
  const configuracion = { leer: vi.fn(async () => ({ grupos, opls: opls() })), opls: vi.fn(async () => opls()) };
  const datos = {
    leerFoto: vi.fn(async () => o.foto ?? FOTO),
    enCurso: vi.fn(async () => (o.enCurso ? { usuarioEmail: 'beto@ripley.pe', pais: 'PE', hechas: 1, total: 4 } : null)),
  };
  const lecturas = {
    referenciasServicios: vi.fn(async () => ({ ...GUARDADOS.consulta!, origenes: [] })),
    geografiaGuardada: vi.fn(async () => [
      { id: 'd1', regionId: 'R7', provinciaId: 'P7', codigo: '70102' },
      { id: 'd9', regionId: 'R9', provinciaId: 'P9', codigo: '9' },
    ]),
  };
  const excel = new ExcelMapaRutasService(configuracion as never, i.ids, datos as never);
  const refresco = new RefrescoIdsMapaRutasService(
    configuracion as never,
    i.ids,
    datos as never,
    lecturas as never,
    { registrarCambio: vi.fn() } as never,
  );
  return { ...i, excel, refresco, lecturas };
}

async function abrir(b: Buffer) {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(b as unknown as ArrayBuffer);
  return libro;
}
const filas = (libro: ExcelJS.Workbook, hoja: string) =>
  (libro.getWorksheet(hoja)!.getSheetValues() as unknown[][]).slice(1).map((f) => f.slice(1));

describe('El Excel de la configuración del mapa', () => {
  it('lleva la configuración y todos los ids guardados', async () => {
    const libro = await abrir(await montar().excel.exportar('PE', { grupos: GRUPOS }));
    expect(libro.worksheets.map((h) => h.name)).toEqual([
      'Léeme',
      'Grupos',
      'OPL',
      'Zonas',
      'Rutas',
      'Servicios',
      'Ubicación',
      'Consulta de servicios',
    ]);
    expect(filas(libro, 'OPL')[1]).toEqual(['Lima', '1130', 'OPL 1130', '#aa0011', 'id-1130']);
    expect(filas(libro, 'Zonas').slice(1, 3)).toEqual([
      ['1130', 'OPL 1130', 'Zona Z1', 'No', 'Z1', 'w-Z1'],
      ['1130', 'OPL 1130', 'Zona Z2', 'Sí', 'Z2', 'w-Z2'],
    ]);
    expect(filas(libro, 'Rutas')[1]).toEqual([
      'Lima', '1130', 'OPL 1130', 'Zona Z2', 'Callao', 'Callao', 'Bellavista', 'L X V', 'Sí', 1, 'Horas', 'Chico', 'Grande', 'SE',
      'id-1130', 'Z2', 'MR1', 'd1', 2, 'v-min', 'v-max',
    ]);
    expect(filas(libro, 'Servicios')[1].slice(3)).toEqual(['SE', 'MR1', 'agenda-1', 'servicio-1']);
    expect(filas(libro, 'Ubicación')[1]).toEqual(['Callao', 'Callao', 'Bellavista', '070102', '70102', 'R15', 'P1501', 'd1']);
    expect(filas(libro, 'Consulta de servicios').map((f) => f[3])).toEqual(['Id', 'm-dp', 's-se', 3, 'v-min']);
  });

  it('en Chile, sin provincia', async () => {
    const libro = await abrir(await montar().excel.exportar('CL', { grupos: GRUPOS }));
    expect(filas(libro, 'Ubicación')[0]).toEqual(['Región', 'Comuna', 'Identificador', 'Código', 'Id región', 'Id comuna']);
  });

  it('exportar e importar da la misma configuración, sin preguntarle a Ripley', async () => {
    const m = montar();
    const r = await m.excel.importar('PE', await m.excel.exportar('PE', { grupos: GRUPOS }));
    expect(r.errores).toEqual([]);
    expect(r.grupos).toEqual(GRUPOS);
    expect(m.oficinaExacta).not.toHaveBeenCalled();
  });

  it('busca los OPL nuevos y dice lo que no entiende, sin perder lo demás', async () => {
    const m = montar({ zonas: () => ['Z8', 'Z9'] });
    const libro = await abrir(await m.excel.exportar('PE', { grupos: GRUPOS }));
    const h = libro.getWorksheet('OPL')!;
    h.addRow(['Norte', 5555, '', 'rojo']);
    h.addRow(['Norte', '9999']);
    h.addRow(['Norte', '1130']);
    const z = libro.getWorksheet('Zonas')!;
    z.addRow(['5555', '', 'zona z8', 'no']);
    z.addRow(['5555', '', 'Zona Z9', 'SI']);
    z.addRow(['5555', '', 'Otra', 'Sí']);
    const r = await m.excel.importar('PE', Buffer.from(await libro.xlsx.writeBuffer()));
    expect(r.grupos.map((g) => [g.id, g.nombre, g.opls.map((o) => o.code)])).toEqual([
      ['lima', 'Lima', ['1130', '2040']],
      ['sur', 'Sur', []],
      ['', 'Norte', ['5555']],
    ]);
    expect(r.grupos[2].opls[0]).toMatchObject({ id: 'id-5555', elegidas: ['Z9'], color: null });
    expect(r.errores).toHaveLength(4);
    for (const parte of ['#rrggbb', 'está dos veces', 'código 9999', '«Otra»']) expect(r.errores.join('\n')).toContain(parte);
  });

  it('un archivo que no es la configuración lo dice', async () => {
    expect((await montar().excel.importar('PE', Buffer.from('hola'))).errores[0]).toContain('no es un Excel');
    const otro = new ExcelJS.Workbook();
    otro.addWorksheet('Hoja1');
    const r = await montar().excel.importar('PE', Buffer.from(await otro.xlsx.writeBuffer()));
    expect(r.errores[0]).toContain('Falta la hoja «OPL»');
  });
});

describe('Actualizar ids', () => {
  const correr = async (m: ReturnType<typeof montar>, code?: string) => {
    const opls = await m.refresco.preparar('PE', code);
    const eventos: EventoIdsMapa[] = [];
    for await (const e of m.refresco.actualizar('PE', opls, !code, 'ana@ripley.pe', () => false)) eventos.push(e);
    return eventos;
  };

  it('vuelve a buscar cada OPL por su código, los servicios y las regiones, y cuenta qué cambió', async () => {
    const m = montar({ zonas: (id) => (id === 'id-1130' ? ['Z2', 'Z5'] : ['Z3']) });
    const fin = (await correr(m)).at(-1)!;
    expect(fin).toEqual({
      tipo: 'resultado',
      opls: 2,
      cambios: ['1130: zona nueva: Zona Z5; ya no tiene la zona Zona Z1.'],
      errores: [],
    });
    expect(m.oficinaExacta).toHaveBeenCalledTimes(2);
    const f = m.fila()!;
    expect(f.opls['1130'].zonas.map((z) => z.mainZone)).toEqual(['Z2', 'Z5']);
    expect(f.consulta!.origenes).toEqual([]);
    expect(f.lugares).toEqual({ d1: { region: 'R7', provincia: 'P7', codigo: '70102' } });
    // Las rutas son de «Actualizar rutas»
    expect(f.rutas).toEqual(GUARDADOS.rutas);
  });

  it('uno solo: ni los demás ni los catálogos', async () => {
    const m = montar({ zonas: () => ['Z3'] });
    expect((await correr(m, '2040')).at(-1)).toMatchObject({ tipo: 'resultado', opls: 1, cambios: [] });
    expect(m.lecturas.referenciasServicios).not.toHaveBeenCalled();
    expect(Object.keys(m.fila()!.opls)).toEqual(['1130', '2040']);
  });

  it('un OPL que falla conserva los suyos; si fallan todos, es un error', async () => {
    const m = montar({ grupos: [{ id: 'g', nombre: 'G', opls: [opl('9999', ['Z1']), opl('2040', ['Z3'])] }], zonas: () => ['Z3'] });
    const fin = (await correr(m)).at(-1)!;
    expect(fin.tipo === 'resultado' && fin.errores[0]).toContain('9999');
    const solo = montar({ grupos: [{ id: 'g', nombre: 'G', opls: [opl('9999', ['Z1'])] }] });
    await expect(correr(solo)).rejects.toThrow('9999');
  });

  it('no mientras se actualizan las rutas, ni sin la tabla, ni con un OPL de fuera', async () => {
    await expect(montar({ enCurso: true }).refresco.preparar('PE')).rejects.toThrow('beto@ripley.pe');
    await expect(montar({ sinTabla: true }).refresco.preparar('PE')).rejects.toThrow('17-mapa-rutas-ids.sql');
    await expect(montar().refresco.preparar('PE', '5555')).rejects.toThrow('no está en la configuración');
  });

  it('el resumen dice qué hay guardado de cada OPL', async () => {
    const r = await montar().refresco.resumen('PE');
    expect(r).toMatchObject({ falta: null, rutas: 1, distritos: 1, servicios: 1, consulta: { metodo: 'DP', servicios: 1, origenes: 1 } });
    expect(r.opls.map((o) => [o.code, o.rutas, o.leidoEn])).toEqual([
      ['1130', 1, '2026-12-31T00:00:00Z'],
      ['2040', 0, null],
    ]);
    expect((await montar({ sinTabla: true }).refresco.resumen('PE')).falta).toContain('17-mapa-rutas-ids.sql');
  });
});

describe('El Excel de las rutas de un lugar', () => {
  const ruta = (opl: string, distrito: string, nombre: string) => ({ ...FOTO.rutas[0], opl, distrito, nombre, mainRoute: `R-${opl}-${distrito}` });
  const foto = {
    ...FOTO,
    opls: [...FOTO.opls, { code: '2040', nombre: 'OPL 2040', zonas: [zona('Z2')] }, { code: '8000', nombre: 'Retirado', zonas: [zona('Z2')] }],
    lugares: { ...FOTO.lugares, d2: { region: 'Lima', provincia: 'Lima', distrito: 'Ancón', identifier: '150102' } },
    rutas: [ruta('8000', 'd1', 'Bellavista'), ruta('2040', 'd1', 'Bellavista'), FOTO.rutas[0], ruta('1130', 'd2', 'Ancón')],
  } as unknown as FotoMapaRutas;
  const pedir = (extra: object) =>
    montar({ foto }).excel.exportarLugar('PE', { tipo: 'provincia', nombre: 'Lima y Callao', distritos: ['d1', 'd2'], opls: ['1130', '2040'], ...extra });

  it('lleva solo los distritos y los OPL que se ven, por grupo, con sus ids', async () => {
    const { archivo, contenido } = await pedir({});
    expect(archivo).toMatch(/^rutas-provincia-lima-y-callao-PE-\d{4}-\d\d-\d\d\.xlsx$/);
    const libro = await abrir(contenido);
    expect(libro.worksheets.map((h) => h.name)).toEqual(['Rutas', 'Servicios', 'Ubicación']);
    expect(filas(libro, 'Rutas').slice(1).map((f) => [f[0], f[1], f[6]])).toEqual([
      ['Lima', '1130', 'Ancón'],
      ['Lima', '1130', 'Bellavista'],
      ['Lima', '2040', 'Bellavista'],
    ]);
    expect(filas(libro, 'Rutas')[2].slice(-7)).toEqual(['id-1130', 'Z2', 'MR1', 'd1', 2, 'v-min', 'v-max']);
    expect(filas(libro, 'Ubicación')).toHaveLength(3);
  });

  it('un distrito, también con un OPL que ya no está en la configuración', async () => {
    const libro = await abrir((await pedir({ tipo: 'distrito', nombre: 'Bellavista', distritos: ['d1'], opls: ['8000', '1130'] })).contenido);
    expect(filas(libro, 'Rutas').slice(1).map((f) => f[2])).toEqual(['OPL 1130', 'Retirado']);
  });

  it('sin rutas lo dice', async () => {
    await expect(pedir({ distritos: ['otro'] })).rejects.toThrow('No hay rutas guardadas que lleguen a Lima y Callao');
  });
});
