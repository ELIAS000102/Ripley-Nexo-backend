import ExcelJS from 'exceljs';
import type { IdsMapaRutas } from './interfaces/ids-mapa-rutas.interface.js';
import type { FotoMapaRutas, OplMapa, RutaFoto } from './interfaces/mapa-rutas.interface.js';

/**
 * Las hojas de las rutas leídas, con todos sus ids (Rutas, Servicios y Ubicación).
 * Las llevan la configuración exportada y el Excel de las rutas de un lugar.
 * Los ids van en gris, a la derecha.
 */

export const FUENTE = 'Calibri';
export const TINTA = 'FF1F2A44';
export const GRIS = 'FF8A94A6';

export type Columna = [titulo: string, ancho: number];
export type Celda = string | number | null | undefined;

/** Una hoja con su cabecera; las últimas `ids` columnas, en gris */
export function hojaCon(libro: ExcelJS.Workbook, nombre: string, columnas: Columna[], ids: Columna[], filas: Celda[][], informativa = false) {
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

/** Un OPL de esas rutas; el nombre de su grupo, vacío si ya no está en ninguno */
export type OplDeRutas = Pick<OplMapa, 'code' | 'nombre' | 'id' | 'zonas'> & { nombreGrupo: string };

const DIA = ['', 'L', 'M', 'X', 'J', 'V', 'S', 'D'];
/** [1, 3, 5] → «L X V» */
const dias = (frecuencia: number[] | undefined) => [...(frecuencia ?? [])].sort((a, b) => a - b).map((d) => DIA[d] ?? d).join(' ');

/** Lo que hace falta de los ids guardados */
type IdsDeRutas = Pick<IdsMapaRutas, 'lugares' | 'rutas'>;

/** Rutas, Servicios y Ubicación de `rutas`, cuyos OPL están todos en `opls` */
export function hojasDeRutas(
  libro: ExcelJS.Workbook,
  pais: string,
  { opls, rutas, foto, ids }: { opls: OplDeRutas[]; rutas: RutaFoto[]; foto: FotoMapaRutas | null; ids: IdsDeRutas },
): void {
  const oplDe = new Map(opls.map((o) => [o.code, o]));
  const conProvincia = pais !== 'CL';
  const distrito = conProvincia ? 'Distrito' : 'Comuna';
  const clave = (zona: string, ruta: string, d: string) => `${zona}|${ruta}|${d}`;
  const idsDeRuta = new Map(
    Object.entries(ids.rutas.porOpl).flatMap(([code, filas]) =>
      filas.map((f) => [`${code}|${clave(f[0], f[1], f[2])}`, f] as const),
    ),
  );
  // La foto manda: dice cómo se llamaba cada zona al leer sus rutas
  const zonas = new Map(
    [...opls, ...(foto?.opls ?? [])].flatMap((o) => o.zonas.map((z) => [`${o.code}|${z.mainZone}`, z.nombre] as const)),
  );
  const zonaDe = (code: string, mainZone: string) => zonas.get(`${code}|${mainZone}`);
  hojaCon(
    libro,
    'Rutas',
    [
      ['Grupo', 22],
      ['Código', 12],
      ['OPL', 40],
      ['Zona', 40],
      ['Región', 24],
      ...(conProvincia ? [['Provincia', 24] as Columna] : []),
      [distrito, 26],
      ['Días', 14],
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
      const l = foto?.lugares[r.distrito];
      return [
        o.nombreGrupo,
        r.opl,
        o.nombre,
        zonaDe(r.opl, r.mainZone),
        l?.region,
        ...(conProvincia ? [l?.provincia] : []),
        r.nombre,
        dias(r.frecuencia),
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
}

/** Las rutas que llegan a un lugar: por grupo y OPL, en el orden de la configuración, y por zona y distrito */
export async function rutasDeLugarAXlsx(
  pais: string,
  datos: { opls: OplDeRutas[]; rutas: RutaFoto[]; foto: FotoMapaRutas; ids: IdsDeRutas },
): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Ripley Nexo';
  const orden = new Map(datos.opls.map((o, i) => [o.code, i]));
  const rutas = [...datos.rutas].sort(
    (a, b) =>
      orden.get(a.opl)! - orden.get(b.opl)! || a.mainZone.localeCompare(b.mainZone) || a.nombre.localeCompare(b.nombre, 'es'),
  );
  hojasDeRutas(libro, pais, { ...datos, rutas });
  return Buffer.from(await libro.xlsx.writeBuffer());
}
