import ExcelJS from 'exceljs';
import { plano, soloPalabras } from '../nucleo/texto.js';
import type { IdsMapaRutas } from './interfaces/ids-mapa-rutas.interface.js';
import type { FotoMapaRutas, GrupoMapa, OplMapa } from './interfaces/mapa-rutas.interface.js';

/**
 * La configuración del mapa de rutas en un Excel, como la del G12 y la del ST:
 * para guardarla, revisarla o editarla a mano y volver a importarla.
 *
 * - **Grupos**, **OPL** y **Zonas** son la configuración: lo que se lee al importar.
 * - **Rutas**, **Servicios**, **Ubicación** y **Consulta de servicios** enseñan todo
 *   lo que se guardó al actualizar las rutas, con sus ids (decisión del usuario,
 *   2027-01-01: se exportan todos).
 * - Los ids de Ripley van en gris, a la derecha, y al importar se ignoran.
 */

const FUENTE = 'Calibri';
const TINTA = 'FF1F2A44';
const GRIS = 'FF8A94A6';

type Columna = [titulo: string, ancho: number];
type Celda = string | number | null | undefined;

const HOJAS = { grupos: 'Grupos', opls: 'OPL', zonas: 'Zonas' } as const;

/** Una hoja con su cabecera; las últimas `ids` columnas, en gris */
function hojaCon(libro: ExcelJS.Workbook, nombre: string, columnas: Columna[], ids: Columna[], filas: Celda[][], informativa = false) {
  const hoja = libro.addWorksheet(nombre, { properties: { tabColor: { argb: informativa ? GRIS : TINTA } } });
  const todas = [...columnas, ...ids];
  hoja.columns = todas.map(([, width]) => ({ width }));
  const cabecera = hoja.getRow(1);
  todas.forEach(([titulo], i) => {
    const c = cabecera.getCell(i + 1);
    c.value = titulo;
    c.font = { name: FUENTE, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i >= columnas.length ? GRIS : TINTA } };
    c.alignment = { vertical: 'middle' };
  });
  cabecera.height = 22;
  hoja.views = [{ state: 'frozen', ySplit: 1 }];
  for (const valores of filas) {
    const fila = hoja.addRow(valores.map((v) => v ?? ''));
    for (let i = columnas.length + 1; i <= todas.length; i++) fila.getCell(i).font = { name: FUENTE, color: { argb: GRIS } };
  }
  if (informativa && filas.length)
    hoja.autoFilter = { from: { row: 1, column: 1 }, to: { row: filas.length + 1, column: todas.length } };
  return hoja;
}

export async function configuracionMapaAXlsx(
  grupos: GrupoMapa[],
  pais: string,
  ids: IdsMapaRutas,
  foto: FotoMapaRutas | null,
): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Ripley Nexo';
  const opls = grupos.flatMap((g) => g.opls.map((o) => ({ ...o, nombreGrupo: g.nombre })));
  const oplDe = new Map(opls.map((o) => [o.code, o]));
  const rutas = (foto?.rutas ?? []).filter((r) => oplDe.has(r.opl));
  const distrito = pais === 'CL' ? 'Comuna' : 'Distrito';

  const leeme = libro.addWorksheet('Léeme', { properties: { tabColor: { argb: 'FF79057E' } } });
  leeme.columns = [{ width: 26 }, { width: 110 }];
  leeme.mergeCells('A1:B1');
  leeme.getCell('A1').value = `Configuración del mapa de rutas · ${pais === 'CL' ? 'Chile' : 'Perú'}`;
  leeme.getCell('A1').font = { name: FUENTE, size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
  leeme.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINTA } };
  leeme.getRow(1).height = 34;
  (
    [
      ['Contenido', `${opls.length} OPL en ${grupos.length} grupos, y ${rutas.length} rutas leídas.`],
      [
        'Importar',
        'En Nexo: Mapa → Configuración → Excel → Importar. Se comprueba entera y entra en el editor; se guarda al pulsar «Guardar».',
      ],
      ['Grupos', 'Los grupos, en su orden.'],
      [
        'OPL',
        'Una fila por OPL, con su grupo y su código. El color va como #rrggbb; vacío, el de la paleta. El nombre es informativo: manda el código.',
      ],
      [
        'Zonas',
        'Las zonas de cada OPL, por su nombre. En «Se ve», Sí o No. Un OPL con todas en Sí, o sin filas aquí, se ve con todas sus zonas.',
      ],
      [
        'Hojas en gris',
        'Rutas, Servicios, Ubicación y Consulta de servicios: lo que se leyó en la última actualización de las rutas, con sus ids. Son informativas: al importar no se leen.',
      ],
      ['Columnas en gris', 'Los ids de Ripley guardados. Son informativos: al importar se ignoran.'],
      ['Id OPL (courier)', 'El id interno del OPL en Ripley, el que las consultas llaman courier.'],
    ] as const
  ).forEach(([a, b], i) => {
    const fila = leeme.getRow(i + 3);
    fila.getCell(1).value = a;
    fila.getCell(1).font = { name: FUENTE, bold: true };
    fila.getCell(2).value = b;
    fila.getCell(2).alignment = { wrapText: true, vertical: 'top' };
  });

  hojaCon(libro, HOJAS.grupos, [['Grupo', 36]], [], grupos.map((g) => [g.nombre]));
  hojaCon(
    libro,
    HOJAS.opls,
    [['Grupo', 28], ['Código', 12], ['Nombre', 44], ['Color', 12]],
    [['Id OPL (courier)', 28]],
    opls.map((o) => [o.nombreGrupo, o.code, o.nombre, o.color, o.id]),
  );
  hojaCon(
    libro,
    HOJAS.zonas,
    [['Código', 12], ['OPL', 44], ['Zona', 50], ['Se ve', 9]],
    [['Id zona (mainZone)', 28], ['mainWizard', 28]],
    opls.flatMap((o) =>
      o.zonas.map((z) => [
        o.code,
        o.nombre,
        z.nombre,
        !o.elegidas || o.elegidas.includes(z.mainZone) ? 'Sí' : 'No',
        z.mainZone,
        ids.opls[o.code]?.zonas.find((x) => x.mainZone === z.mainZone)?.mainWizard,
      ]),
    ),
  );

  const clave = (zona: string, ruta: string, d: string) => `${zona}|${ruta}|${d}`;
  const idsDeRuta = new Map(
    Object.entries(ids.rutas.porOpl).flatMap(([code, filas]) =>
      filas.map((f) => [`${code}|${clave(f[0], f[1], f[2])}`, f] as const),
    ),
  );
  const zonaDe = (code: string, mainZone: string) =>
    (foto?.opls.find((o) => o.code === code)?.zonas ?? oplDe.get(code)?.zonas ?? []).find((z) => z.mainZone === mainZone)
      ?.nombre;
  hojaCon(
    libro,
    'Rutas',
    [
      ['Código', 12],
      ['OPL', 40],
      ['Zona', 40],
      [distrito, 26],
      ['Activa', 9],
      ['Última milla', 13],
      ['Formato', 11],
      ['Volumen mínimo', 18],
      ['Volumen máximo', 18],
      ['Servicios', 18],
    ],
    [
      ['Id OPL (courier)', 28],
      ['Id zona (mainZone)', 28],
      ['Id ruta (mainRoute)', 28],
      [`Id ${distrito.toLowerCase()}`, 28],
      ['Id formato', 12],
      ['Id volumen mínimo', 28],
      ['Id volumen máximo', 28],
    ],
    rutas.map((r) => {
      const f = idsDeRuta.get(`${r.opl}|${clave(r.mainZone, r.mainRoute, r.distrito)}`);
      const o = oplDe.get(r.opl)!;
      return [
        r.opl,
        o.nombre,
        zonaDe(r.opl, r.mainZone),
        r.nombre,
        r.activa ? 'Sí' : 'No',
        r.ultimaMilla,
        r.formato,
        r.volumenMin,
        r.volumenMax,
        r.servicios.join(', '),
        o.id,
        r.mainZone,
        r.mainRoute,
        r.distrito,
        f?.[3],
        f?.[4],
        f?.[5],
      ];
    }),
    true,
  );

  const rutasVistas = new Map(rutas.map((r) => [r.mainRoute, r]));
  hojaCon(
    libro,
    'Servicios',
    [['Código', 12], ['OPL', 40], ['Zona', 40], ['Servicio', 11]],
    [['Id ruta (mainRoute)', 28], ['Id agenda (mainSchedule)', 28], ['Id servicio (idService)', 28]],
    [...rutasVistas.values()].flatMap((r) =>
      (ids.rutas.servicios[r.mainRoute] ?? []).map(([servicio, agenda, id]) => [
        r.opl,
        oplDe.get(r.opl)!.nombre,
        zonaDe(r.opl, r.mainZone),
        servicio,
        r.mainRoute,
        agenda,
        id,
      ]),
    ),
    true,
  );

  const lugares = [...new Set(rutas.map((r) => r.distrito))].flatMap((id) => {
    const l = foto?.lugares[id];
    return l ? [{ id, ...l, ids: ids.lugares[id] }] : [];
  });
  lugares.sort((a, b) =>
    `${a.region}|${a.provincia ?? ''}|${a.distrito}`.localeCompare(`${b.region}|${b.provincia ?? ''}|${b.distrito}`, 'es'),
  );
  const conProvincia = pais !== 'CL';
  hojaCon(
    libro,
    'Ubicación',
    [
      ['Región', 26],
      ...(conProvincia ? [['Provincia', 26] as Columna] : []),
      [distrito, 28],
      [conProvincia ? 'Ubigeo' : 'Identificador', 14],
      ['Código', 11],
    ],
    [['Id región', 28], ...(conProvincia ? [['Id provincia', 28] as Columna] : []), [`Id ${distrito.toLowerCase()}`, 28]],
    lugares.map((l) => [
      l.region,
      ...(conProvincia ? [l.provincia] : []),
      l.distrito,
      l.identifier,
      l.ids?.codigo,
      l.ids?.region,
      ...(conProvincia ? [l.ids?.provincia] : []),
      l.id,
    ]),
    true,
  );

  const c = ids.consulta;
  hojaCon(
    libro,
    'Consulta de servicios',
    [['Tipo', 22], ['Código', 18], ['Nombre', 40]],
    [['Id', 28]],
    [
      ...(c
        ? [
            ['Método de entrega', c.metodo.code, c.metodo.label, c.metodo.id],
            ...c.metodo.typeOfServices.map((s) => ['Tipo de servicio', s.code, s.label, s.id]),
            ...c.origenes.map((o) => ['Origen de stock', o.code, o.label, o.id]),
          ]
        : []),
      ...Object.entries(ids.rutas.volumenes).map(([id, v]) => ['Volumen', v.code, v.nombre, id]),
    ],
    true,
  );

  return Buffer.from(await libro.xlsx.writeBuffer());
}

/** Un OPL del Excel, sin comprobar: sus zonas por nombre, con si se ven */
export interface OplLeido {
  code: string;
  color: string | null;
  zonas: { nombre: string; seVe: boolean }[];
}

/** Los grupos del Excel con sus OPL; lo que no se entiende, en `errores` */
export async function xlsxAConfiguracionMapa(
  contenido: Buffer,
): Promise<{ grupos: { nombre: string; opls: OplLeido[] }[]; errores: string[] }> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(contenido as unknown as ArrayBuffer);
  } catch {
    return { grupos: [], errores: ['El archivo no es un Excel .xlsx que se pueda leer.'] };
  }
  const errores: string[] = [];
  const hojaDe = (nombre: string) => libro.worksheets.find((h) => soloPalabras(h.name) === soloPalabras(nombre));
  /** Las filas de una hoja como objetos, por el título de cada columna, con su número para los errores */
  const filas = (nombre: string) => {
    const h = hojaDe(nombre);
    if (!h) return [];
    const titulos = (h.getRow(1).values as unknown[]).map((v) => soloPalabras(textoDe(v)));
    const r: { n: number; de: (titulo: string) => string }[] = [];
    h.eachRow((fila, n) => {
      if (n === 1) return;
      const o = new Map<string, string>();
      (fila.values as unknown[]).forEach((v, i) => titulos[i] && o.set(titulos[i], textoDe(v)));
      if ([...o.values()].some(Boolean)) r.push({ n, de: (t) => o.get(t) ?? '' });
    });
    return r;
  };
  if (!hojaDe(HOJAS.opls)) {
    errores.push(`Falta la hoja «${HOJAS.opls}»: exporta la configuración desde Nexo y edítala ahí.`);
    return { grupos: [], errores };
  }

  const grupos = new Map<string, { nombre: string; opls: OplLeido[] }>();
  const grupo = (nombre: string) => {
    const clave = plano(nombre);
    if (!grupos.has(clave)) grupos.set(clave, { nombre: nombre.trim(), opls: [] });
    return grupos.get(clave)!;
  };
  for (const f of filas(HOJAS.grupos)) if (f.de('grupo')) grupo(f.de('grupo'));

  const vistos = new Map<string, OplLeido>();
  for (const f of filas(HOJAS.opls)) {
    const donde = `${HOJAS.opls}, fila ${f.n}`;
    const code = f.de('codigo');
    if (!code) {
      errores.push(`${donde}: falta el código del OPL.`);
      continue;
    }
    if (vistos.has(code)) {
      errores.push(`${donde}: el OPL ${code} está dos veces (cada OPL va en un solo grupo); se quedó el primero.`);
      continue;
    }
    if (!f.de('grupo')) {
      errores.push(`${donde}: al OPL ${code} le falta el grupo.`);
      continue;
    }
    const color = f.de('color') && `#${f.de('color').replace(/^#/, '').toLowerCase()}`;
    const valido = /^#[0-9a-f]{6}$/.test(color);
    if (color && !valido) errores.push(`${donde}: el color «${f.de('color')}» debe ir como #rrggbb; se usa el de la paleta.`);
    const o: OplLeido = { code, color: valido ? color : null, zonas: [] };
    vistos.set(code, o);
    grupo(f.de('grupo')).opls.push(o);
  }

  const sinOpl = new Set<string>();
  for (const f of filas(HOJAS.zonas)) {
    const o = vistos.get(f.de('codigo'));
    if (!o) {
      sinOpl.add(f.de('codigo') || '(sin código)');
      continue;
    }
    const seVe = plano(f.de('se ve'));
    if (!['', 'si', 'no'].includes(seVe)) errores.push(`${HOJAS.zonas}, fila ${f.n}: «Se ve» debe ser Sí o No; se dejó en Sí.`);
    if (f.de('zona')) o.zonas.push({ nombre: f.de('zona'), seVe: seVe !== 'no' });
  }
  if (sinOpl.size) errores.push(`${HOJAS.zonas}: hay zonas de OPL que no están en la hoja «${HOJAS.opls}»: ${[...sinOpl].join(', ')}.`);
  return { grupos: [...grupos.values()], errores };
}

/** Qué zonas del OPL se ven según el Excel (null = todas). Dos zonas con el mismo nombre van en orden */
export function zonasElegidas(opl: OplMapa, leidas: OplLeido['zonas'], errores: string[]): string[] | null {
  if (!leidas.some((z) => !z.seVe)) {
    const ajenas = leidas.filter((z) => !opl.zonas.some((x) => plano(x.nombre) === plano(z.nombre)));
    if (ajenas.length) errores.push(sinZona(opl, ajenas));
    return null;
  }
  const libres = [...opl.zonas];
  const elegidas: string[] = [];
  const ajenas: OplLeido['zonas'] = [];
  for (const z of leidas) {
    const i = libres.findIndex((x) => plano(x.nombre) === plano(z.nombre));
    if (i < 0) {
      if (z.seVe) ajenas.push(z);
      continue;
    }
    const [zona] = libres.splice(i, 1);
    if (z.seVe) elegidas.push(zona.mainZone);
  }
  if (ajenas.length) errores.push(sinZona(opl, ajenas));
  if (!elegidas.length) {
    errores.push(`${opl.code} ${opl.nombre}: ninguna de sus zonas está en Sí; se dejaron todas.`);
    return null;
  }
  return elegidas.length === opl.zonas.length ? null : elegidas;
}

const sinZona = (opl: OplMapa, zonas: OplLeido['zonas']) =>
  `${opl.code} ${opl.nombre}: en Ripley no tiene ${zonas.length === 1 ? 'la zona' : 'las zonas'} ${zonas.map((z) => `«${z.nombre}»`).join(', ')}.`;

function textoDe(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (typeof v === 'object') {
    const o = v as { text?: unknown; result?: unknown; richText?: Array<{ text: string }> };
    if (o.richText) return o.richText.map((r) => r.text).join('').trim();
    if (o.text !== undefined) return textoDe(o.text);
    if (o.result !== undefined) return textoDe(o.result);
  }
  return String(v).trim();
}
