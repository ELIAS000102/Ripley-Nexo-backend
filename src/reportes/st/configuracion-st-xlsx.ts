import ExcelJS from 'exceljs';
import { soloPalabras } from '../../nucleo/texto.js';
import { firmaPicking, firmaRecepcion, firmaTransferencia, NOMBRE_PICKING } from './configuracion-st.js';
import type { ConfiguracionSt, IdsAgendaSt, TablaPickingSt } from './interfaces/reporte-st.interface.js';

/**
 * La configuración del Reporte ST en un Excel, como la del G12: para guardarla,
 * revisarla o editarla a mano y volver a importarla.
 *
 * - **General**: el grupo de Lead time (por su nombre) y con qué se simula la
 *   fecha real. Las semanas y los días se eligen en el panel al actualizar.
 * - **Grupos**: el orden de los grupos.
 * - **Tiendas**: una fila por tienda del ST, con códigos y nombres de agenda.
 *   A la derecha, en gris, los ids de Ripley guardados, que al importar se ignoran.
 * - **Picking RT** y **Picking DT**: sus tiendas, aparte de las del ST.
 *   Un Excel de antes, con las agendas RT y DT en «Tiendas», también se lee.
 * - **Inventarios y feriados**.
 */

const FUENTE = 'Calibri';
const TINTA = 'FF1F2A44';
const GRIS = 'FF8A94A6';

const COLUMNAS_TIENDAS: Array<[keyof ConfiguracionSt['grupos'][number]['tiendas'][number] | 'grupo', string, number]> =
  [
    ['grupo', 'Grupo', 26],
    ['codigo', 'Código', 10],
    ['nombre', 'Nombre', 28],
    ['agendaRecepcion', 'Agenda de recepción', 34],
    ['origen', 'Origen', 10],
    ['agendaTransferencia', 'Agenda de transferencia', 34],
    ['region', 'Región', 20],
    ['provincia', 'Provincia', 20],
    ['distrito', 'Distrito', 22],
  ];
const COLUMNAS_IDS: Array<[string, number]> = [
  ['Id agenda recepción', 26],
  ['Id capacidad recepción', 26],
  ['Id agenda transferencia', 26],
  ['Id capacidad transferencia', 26],
];

function cabecera(hoja: ExcelJS.Worksheet, titulos: Array<[string, number]>, gris = 0) {
  hoja.columns = titulos.map(([, ancho]) => ({ width: ancho }));
  const fila = hoja.getRow(1);
  titulos.forEach(([t], i) => {
    const c = fila.getCell(i + 1);
    const esGris = i >= titulos.length - gris;
    c.value = t;
    c.font = { name: FUENTE, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: esGris ? GRIS : TINTA } };
    c.alignment = { vertical: 'middle' };
  });
  fila.height = 22;
  hoja.views = [{ state: 'frozen', ySplit: 1 }];
}

export async function configuracionStAXlsx(
  c: ConfiguracionSt,
  pais: string,
  /** Los grupos de Lead time del país, por su id: en el Excel van con su nombre */
  gruposLeadtime: Map<string, string>,
  ids: Map<string, IdsAgendaSt> = new Map(),
): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Ripley Nexo';

  const leeme = libro.addWorksheet('Léeme', { properties: { tabColor: { argb: 'FF79057E' } } });
  leeme.columns = [{ width: 24 }, { width: 110 }];
  leeme.mergeCells('A1:B1');
  leeme.getCell('A1').value = `Configuración del Reporte ST · ${pais === 'CL' ? 'Chile' : 'Perú'}`;
  leeme.getCell('A1').font = { name: FUENTE, size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
  leeme.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINTA } };
  leeme.getRow(1).height = 34;
  const tiendas = c.grupos.reduce((n, g) => n + g.tiendas.length, 0);
  const conIds = c.grupos
    .flatMap((g) => g.tiendas)
    .filter((t) => ids.has(firmaRecepcion(t)) && ids.has(firmaTransferencia(t))).length;
  [
    ['Tiendas', `${tiendas} en ${c.grupos.length} grupos. ${conIds} con sus ids de Ripley guardados.`],
    [
      'Importar',
      'En Nexo: Reporte ST → Configuración → Importar. Se comprueba entera y entra en el editor; se guarda al pulsar «Guardar».',
    ],
    [
      'General',
      'El grupo de Lead time por su nombre, tal cual: vale para todas las tiendas. Si cada grupo de tiendas usa el suyo (Lima y provincia), va en la hoja «Grupos». La simulación da la fecha real: almacén, SKU, método, servicio y canal.',
    ],
    [
      'Tiendas',
      'Una fila por tienda del ST. Las agendas (recepción ST y transferencia), con su nombre como en Ripley; la transferencia es opcional. Origen: el código de la sucursal de la que sale la transferencia. Región, provincia y distrito: los del simulador; el distrito puede ir con su código (08314) y entonces no hace falta la región.',
    ],
    [
      'Picking RT y DT',
      'Van aparte de las tiendas del ST: cada hoja con sus tiendas (grupo, código, nombre y agenda de picking, como se llama en Ripley).',
    ],
    ['Ids (gris)', 'Los ids de Ripley guardados de cada tienda. Son informativos: al importar se ignoran.'],
    ['Inventarios', 'Tipo: inventario o feriado. Fechas como AAAA-MM-DD; las dos incluidas.'],
  ].forEach(([a, b], i) => {
    const fila = leeme.getRow(i + 3);
    fila.getCell(1).value = a;
    fila.getCell(1).font = { name: FUENTE, bold: true };
    fila.getCell(2).value = b;
    fila.getCell(2).alignment = { wrapText: true, vertical: 'top' };
  });

  const general = libro.addWorksheet('General');
  cabecera(general, [
    ['Dato', 24],
    ['Valor', 40],
  ]);
  const s = c.simulacion;
  [
    ['Grupo de Lead time', gruposLeadtime.get(c.grupoLeadtimeId ?? '') ?? ''],
    ['Hora de corte', c.horaCorte ?? ''],
    ['Almacén', s?.almacen ?? ''],
    ['SKU', s?.sku ?? ''],
    ['Método', s?.metodo ?? 'RT'],
    ['Servicio', s?.servicio ?? 'ST'],
    ['Canal', s?.canal ?? 'TVI'],
  ].forEach((f) => general.addRow(f));

  const grupos = libro.addWorksheet('Grupos');
  cabecera(grupos, [
    ['Grupo', 30],
    ['Grupo de Lead time', 30],
  ]);
  c.grupos.forEach((g) => grupos.addRow([g.nombre, gruposLeadtime.get(g.grupoLeadtimeId ?? '') ?? '']));

  const hoja = libro.addWorksheet('Tiendas');
  cabecera(
    hoja,
    [...COLUMNAS_TIENDAS.map(([, t, a]) => [t, a] as [string, number]), ...COLUMNAS_IDS],
    COLUMNAS_IDS.length,
  );
  for (const g of c.grupos)
    for (const t of g.tiendas) {
      const r = ids.get(firmaRecepcion(t));
      const tr = ids.get(firmaTransferencia(t));
      const fila = hoja.addRow([
        ...COLUMNAS_TIENDAS.map(([k]) => (k === 'grupo' ? g.nombre : (t[k] ?? ''))),
        r?.scheduleId ?? '',
        r?.capacityId ?? '',
        tr?.scheduleId ?? '',
        tr?.capacityId ?? '',
      ]);
      for (let i = COLUMNAS_TIENDAS.length + 1; i <= COLUMNAS_TIENDAS.length + COLUMNAS_IDS.length; i++)
        fila.getCell(i).font = { name: FUENTE, color: { argb: GRIS } };
    }

  for (const tabla of ['pickingRt', 'pickingDt'] as TablaPickingSt[]) {
    const servicio = tabla === 'pickingRt' ? 'RT' : 'DT';
    const h = libro.addWorksheet(NOMBRE_PICKING[tabla]);
    cabecera(
      h,
      [
        ['Grupo', 26],
        ['Código', 10],
        ['Nombre', 28],
        ['Agenda', 34],
        ['Id agenda', 26],
      ],
      1,
    );
    for (const t of c[tabla] ?? []) {
      const fila = h.addRow([
        t.grupo,
        t.codigo,
        t.nombre,
        t.agenda,
        ids.get(firmaPicking(t.codigo, servicio, t.agenda))?.scheduleId ?? '',
      ]);
      fila.getCell(5).font = { name: FUENTE, color: { argb: GRIS } };
    }
  }

  const bloqueos = libro.addWorksheet('Inventarios y feriados');
  cabecera(bloqueos, [
    ['Tienda', 10],
    ['Tipo', 14],
    ['Desde', 14],
    ['Hasta', 14],
    ['Nota', 40],
  ]);
  c.bloqueos.forEach((b) => bloqueos.addRow([b.codigo, b.tipo, b.desde, b.hasta, b.nota ?? '']));

  return Buffer.from(await libro.xlsx.writeBuffer());
}

/** Un grupo de tiendas del Excel, con el nombre de su grupo de Lead time (vacío: el general) */
interface GrupoLeido {
  nombre: string;
  leadtime: string;
  tiendas: Record<string, unknown>[];
}

/**
 * Lo leído del Excel, sin comprobar (lo comprueba `normalizarConfiguracionSt`).
 * Los grupos de Lead time van por su nombre: falta pasarlos a su id.
 */
export async function xlsxAConfiguracionSt(contenido: Buffer): Promise<{
  entrada: Record<string, unknown>;
  grupoLeadtime: string;
  grupos: GrupoLeido[];
  errores: string[];
}> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(contenido as unknown as ArrayBuffer);
  } catch {
    return {
      entrada: {},
      grupoLeadtime: '',
      grupos: [],
      errores: ['El archivo no es un Excel .xlsx que se pueda leer.'],
    };
  }
  const errores: string[] = [];
  const hojaDe = (nombre: string) => libro.worksheets.find((h) => soloPalabras(h.name) === soloPalabras(nombre));
  /** Las filas de una hoja como objetos, por el título de cada columna */
  const filas = (nombre: string): Array<Record<string, string>> => {
    const h = hojaDe(nombre);
    if (!h) return [];
    const titulos = (h.getRow(1).values as unknown[]).map((v) => soloPalabras(textoDe(v)));
    const r: Array<Record<string, string>> = [];
    h.eachRow((fila, n) => {
      if (n === 1) return;
      const o: Record<string, string> = {};
      (fila.values as unknown[]).forEach((v, i) => titulos[i] && (o[titulos[i]] = textoDe(v)));
      if (Object.values(o).some((x) => x.trim())) r.push(o);
    });
    return r;
  };

  if (!hojaDe('Tiendas')) errores.push('Falta la hoja "Tiendas": exporta la configuración desde Nexo y edítala ahí.');
  const general = new Map(filas('General').map((f) => [soloPalabras(f.dato), f.valor ?? '']));
  // Un Excel de antes trae «Semanas» y «Recepción desde»: se ignoran, todo se lee desde hoy
  const ordenGrupos = filas('Grupos').map((f) => ({ nombre: f.grupo ?? '', leadtime: f['grupo de lead time'] ?? '' }));
  const grupos = new Map<string, GrupoLeido>();
  for (const g of ordenGrupos) if (g.nombre.trim()) grupos.set(soloPalabras(g.nombre), { ...g, tiendas: [] });
  for (const f of filas('Tiendas')) {
    const nombreGrupo = f.grupo ?? '';
    const clave = soloPalabras(nombreGrupo);
    if (!grupos.has(clave)) grupos.set(clave, { nombre: nombreGrupo, leadtime: '', tiendas: [] });
    grupos.get(clave)!.tiendas.push({
      codigo: f.codigo,
      nombre: f.nombre,
      agendaRecepcion: f['agenda de recepcion'],
      origen: f.origen,
      agendaTransferencia: f['agenda de transferencia'],
      agendaRt: f['agenda rt'],
      agendaDt: f['agenda dt'],
      region: f.region,
      provincia: f.provincia,
      distrito: f.distrito,
    });
  }
  // Los pickings, de sus hojas; sin ellas (un Excel de antes) salen de las columnas RT y DT de «Tiendas»
  const picking = (tabla: TablaPickingSt) =>
    hojaDe(NOMBRE_PICKING[tabla])
      ? filas(NOMBRE_PICKING[tabla]).map((f) => ({
          grupo: f.grupo,
          codigo: f.codigo,
          nombre: f.nombre,
          agenda: f.agenda,
        }))
      : undefined;
  return {
    entrada: {
      horaCorte: general.get('hora de corte'),
      simulacion: {
        almacen: general.get('almacen'),
        sku: general.get('sku'),
        metodo: general.get('metodo'),
        servicio: general.get('servicio'),
        canal: general.get('canal'),
      },
      pickingRt: picking('pickingRt'),
      pickingDt: picking('pickingDt'),
      bloqueos: filas('Inventarios y feriados').map((f) => ({
        codigo: f.tienda,
        tipo: f.tipo,
        desde: f.desde,
        hasta: f.hasta,
        nota: f.nota,
      })),
    },
    grupoLeadtime: general.get('grupo de lead time') ?? '',
    grupos: [...grupos.values()],
    errores,
  };
}

function textoDe(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as { text?: unknown; result?: unknown; richText?: Array<{ text: string }> };
    if (o.richText) return o.richText.map((r) => r.text).join('');
    if (o.text !== undefined) return String(o.text);
    if (o.result !== undefined) return String(o.result);
  }
  return String(v).trim();
}
