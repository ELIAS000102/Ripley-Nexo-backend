import ExcelJS from 'exceljs';
import { DIAS, type TiendaMalla } from './interfaces/matriz.interface.js';
import { ESTRUCTURA_ANTIGUA, NOMBRE_ETAPA, esEstructuraAntigua, type TipoEtapa } from './matriz.etapas.js';

/**
 * La plantilla de una matriz: la base (Valle o Regular) o la de un evento.
 *
 * Tiene **las mismas columnas que el Excel de la operación**, en el mismo
 * orden: Código, Tienda, Desfase (no va si hay etapa de despacho) y un bloque
 * de 7 días por etapa de la estructura del grupo. Se copia el rango entero del
 * original y se pega en A3: una plantilla con otro orden obligaría a pegar
 * bloque por bloque, y ahí es donde se cometen errores.
 *
 * Encima de los encabezados va una fila con el nombre de cada bloque y su
 * color (naranja picking, azul transferencia, verde recepción, morado
 * despacho, amarillo venta, gris otro). La de siempre conserva sus títulos y
 * colores. La hoja "Instrucciones" dice cómo rellenarla.
 *
 * Con `tiendas` sale rellena: es la matriz guardada, lista para corregirla y
 * volver a cargarla.
 */

/** El color fuerte (títulos) y el suave (celdas) de cada etapa */
const COLOR_ETAPA: Record<TipoEtapa, [string, string]> = {
  venta: ['FFFFE699', 'FFFFF2CC'],
  picking: ['FFF8CBAD', 'FFFCE4D6'],
  transferencia: ['FF9BC2E6', 'FFDDEBF7'],
  recepcion: ['FF92D050', 'FFE2EFDA'],
  despacho: ['FFD5A6E6', 'FFF3E5F9'],
  otro: ['FFBFBFBF', 'FFEDEDED'],
};
const CABECERA = 'FFD9D9D9';

/** Los bloques de la estructura de siempre: los títulos y colores de toda la vida */
const BLOQUES_ANTIGUOS: Array<{ titulo: string; color: [string, string] }> = [
  { titulo: 'TRANSFERENCIA — día de venta', color: COLOR_ETAPA.picking },
  { titulo: 'INTERMEDIO — se guarda, no entra en el cálculo', color: COLOR_ETAPA.otro },
  { titulo: 'RECEPCIÓN — admite +N (ej. A+7)', color: COLOR_ETAPA.recepcion },
];

/** El título de un bloque: el nombre de su etapa, y lo que admite */
function tituloDe(etapa: TipoEtapa, primera: boolean): string {
  const nombre = NOMBRE_ETAPA[etapa].toUpperCase();
  if (etapa === 'otro') return 'OTRO — se guarda, no entra en el cálculo';
  return primera ? `${nombre} — día de venta` : `${nombre} — admite +N`;
}

const relleno = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const borde: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  left: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } },
  right: { style: 'thin', color: { argb: 'FFBFBFBF' } },
};

/** Filas vacías preparadas, con su formato, para pegar encima */
const FILAS_EN_BLANCO = 120;

/** "A", "Z", "AA": la letra de una columna (1 = A) */
const letra = (n: number): string =>
  n <= 26 ? String.fromCharCode(64 + n) : letra(Math.floor((n - 1) / 26)) + letra(((n - 1) % 26) + 1);

export async function crearPlantilla(
  tiendas: TiendaMalla[] = [],
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Ripley Track';

  const antigua = esEstructuraAntigua(etapas);
  // Con etapa de despacho no hace falta el desfase
  const conDesfase = !etapas.includes('despacho');
  const fijas = conDesfase ? 3 : 2;
  const total = fijas + etapas.length * 7;
  const primera = etapas.findIndex((e) => e !== 'otro');
  const bloques = antigua
    ? BLOQUES_ANTIGUOS
    : etapas.map((e, k) => ({ titulo: tituloDe(e, k === primera), color: COLOR_ETAPA[e] }));
  /** El bloque de una columna (1 = A), o -1 si es de la tienda */
  const bloqueDe = (col: number) => (col <= fijas ? -1 : Math.floor((col - fijas - 1) / 7));

  const hoja = libro.addWorksheet('Matriz', {
    views: [{ state: 'frozen', xSplit: fijas, ySplit: 2 }],
  });

  // Fila 1: el nombre de cada bloque
  hoja.mergeCells(1, 1, 1, fijas);
  const tienda = hoja.getCell(1, 1);
  tienda.value = 'TIENDA';
  tienda.font = { bold: true };
  tienda.alignment = { horizontal: 'center', vertical: 'middle' };
  tienda.fill = relleno(CABECERA);
  bloques.forEach((b, k) => {
    const desde = fijas + 1 + k * 7;
    hoja.mergeCells(1, desde, 1, desde + 6);
    const c = hoja.getCell(1, desde);
    c.value = b.titulo;
    c.font = { bold: true };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.fill = relleno(b.color[0]);
  });

  // Fila 2: los encabezados que lee el backend. No se tocan
  hoja.getRow(2).values = ['Código', 'Tienda', ...(conDesfase ? ['Desfase'] : []), ...etapas.flatMap(() => DIAS)];
  hoja.getRow(2).eachCell((c, col) => {
    c.font = { bold: true };
    c.alignment = { horizontal: 'center' };
    c.border = borde;
    const k = bloqueDe(col);
    c.fill = relleno(k < 0 ? CABECERA : bloques[k].color[0]);
  });

  hoja.getColumn(1).width = 10;
  hoja.getColumn(2).width = 24;
  for (let col = 3; col <= total; col++) hoja.getColumn(col).width = 9;

  // Las filas de datos: las guardadas, y después en blanco para pegar
  const filas = Math.max(tiendas.length + 20, FILAS_EN_BLANCO);
  for (let i = 0; i < filas; i++) {
    const n = i + 3;
    const fila = hoja.getRow(n);
    const t = tiendas[i];
    if (t) {
      const celdas = t.celdas ?? [t.transferencia, t.intermedio, t.recepcion];
      fila.values = [t.codigo, t.tienda, ...(conDesfase ? [t.desfase] : []), ...celdas.flat()].map((v) =>
        v === null ? undefined : v,
      ) as ExcelJS.CellValue[];
    }
    for (let col = 1; col <= total; col++) {
      const c = fila.getCell(col);
      c.border = borde;
      const k = bloqueDe(col);
      if (col === 1 || k >= 0) c.numFmt = '@';
      if (k >= 0) {
        c.alignment = { horizontal: 'center' };
        c.fill = relleno(bloques[k].color[1]);
      }
    }
    // El desfase, entero de 0 a 30: Excel avisa al escribirlo mal
    if (conDesfase)
      fila.getCell(3).dataValidation = {
        type: 'whole',
        operator: 'between',
        formulae: [0, 30],
        allowBlank: true,
        showErrorMessage: true,
        errorTitle: 'Desfase',
        error: 'El desfase es un número entero de 0 a 30.',
      };
  }

  const ayuda = libro.addWorksheet('Instrucciones');
  ayuda.getColumn(1).width = 110;
  const lineasAntiguas = [
    ['Cómo rellenar una matriz: la base (Valle en Chile, Regular en Perú) o la de un evento', true],
    ['', false],
    ['1. Abre el Excel de la matriz que os pasan cada periodo.', false],
    [
      '2. Copia desde el primer código (columna A) hasta la última celda de la recepción (columna X), todas las tiendas.',
      false,
    ],
    [
      '3. En la hoja "Matriz" de esta plantilla, pégalo en la celda A3 (mejor como valores: Pegado especial → Valores).',
      false,
    ],
    ['4. Guarda y súbela en el apartado "Matrices" del panel.', false],
    ['', false],
    ['Columnas (no las muevas ni borres; no cambies las filas 1 y 2):', true],
    ['A Código · B Tienda · C Desfase · D–J Transferencia (L M W J V S D) · K–Q Intermedio · R–X Recepción', false],
    ['', false],
    ['Reglas:', true],
    ['· Una celda de transferencia vacía es un día sin transferencia.', false],
    [
      '· Cada etiqueta de transferencia ("B", "P-A-11") se busca en la recepción: la columna donde aparece es el día de recepción.',
      false,
    ],
    ['· Una etiqueta de transferencia que no está en la recepción se ignora (el panel lo avisa).', false],
    ['· Una etiqueta no puede estar dos veces en la recepción de una misma tienda.', false],
    ['· "+N" (ej. "A+7") solo en la recepción: suma N días a esa recepción.', false],
    ['· El desfase es un número entero: los días entre la recepción y el despacho.', false],
    ['· El bloque intermedio se guarda tal cual, pero no entra en el cálculo.', false],
    ['', false],
    ['Si algo no cumple estas reglas, la carga se rechaza entera y el panel dice qué fila corregir.', false],
  ] as const;
  const lineas = antigua ? lineasAntiguas : instrucciones(etapas, conDesfase, total);
  lineas.forEach(([texto, negrita], i) => {
    const c = ayuda.getCell(`A${i + 1}`);
    c.value = texto;
    if (negrita) c.font = { bold: true };
  });

  return Buffer.from(await libro.xlsx.writeBuffer());
}

/** Las instrucciones de una estructura que no es la de siempre */
function instrucciones(
  etapas: readonly TipoEtapa[],
  conDesfase: boolean,
  total: number,
): ReadonlyArray<readonly [string, boolean]> {
  const fijas = conDesfase ? 3 : 2;
  const columnas = [
    'A Código · B Tienda' + (conDesfase ? ' · C Desfase' : ''),
    ...etapas.map((e, k) => {
      const desde = fijas + 1 + k * 7;
      return `${letra(desde)}–${letra(desde + 6)} ${NOMBRE_ETAPA[e]} (L M W J V S D)`;
    }),
  ].join(' · ');
  const nombres = etapas.filter((e) => e !== 'otro').map((e) => NOMBRE_ETAPA[e]);
  return [
    [
      `Cómo rellenar una matriz de ${nombres.join(', ')}: la base (Valle en Chile, Regular en Perú) o la de un evento`,
      true,
    ],
    ['', false],
    ['1. Abre el Excel de la matriz que os pasan cada periodo.', false],
    [
      `2. Copia desde el primer código (columna A) hasta la última celda (columna ${letra(total)}), todas las tiendas.`,
      false,
    ],
    [
      '3. En la hoja "Matriz" de esta plantilla, pégalo en la celda A3 (mejor como valores: Pegado especial → Valores).',
      false,
    ],
    ['4. Guarda y súbela en el apartado "Matrices" del panel.', false],
    ['', false],
    ['Columnas (no las muevas ni borres; no cambies las filas 1 y 2):', true],
    [columnas, false],
    ['', false],
    ['Reglas:', true],
    ['· Una celda vacía es un día sin esa etapa.', false],
    [
      '· Una celda puede tener varias etiquetas separadas por "/": "F/G/A" son F, G y A, que van juntas ese día.',
      false,
    ],
    [
      `· Cada etiqueta avanza de ${nombres.join(' a ')}: en cada etapa, al primer día que la tenga, contando el mismo día.`,
      false,
    ],
    [
      '· "+N" al final de una celda (ej. "A+7") suma N días: sirve para la semana siguiente. No va en la primera etapa.',
      false,
    ],
    ['· Una etiqueta que no está en la etapa siguiente se ignora (el panel lo avisa).', false],
    ...(conDesfase
      ? ([['· El desfase es un número entero: los días entre la última etapa y el despacho.', false]] as const)
      : ([['· El despacho es el de su bloque: no hace falta desfase.', false]] as const)),
    ['· No combines celdas de días distintos: solo cuenta la primera (el panel lo avisa).', false],
    ['', false],
    ['Si algo no cumple estas reglas, la carga se rechaza entera y el panel dice qué fila corregir.', false],
  ];
}
