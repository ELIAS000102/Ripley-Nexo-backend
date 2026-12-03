import { sinAcentos } from '../../nucleo/texto.js';
import ExcelJS from 'exceljs';
import { buscarEncabezado, textoDeCelda } from '../excel.util.js';
import { claveEtiqueta, leerCeldaRecepcion, paresDeTienda } from './matriz.calculo.js';
import {
  ESTRUCTURA_ANTIGUA,
  NOMBRE_ETAPA,
  avisosPorEtapas,
  esEstructuraAntigua,
  ventasPorEtapas,
  type TipoEtapa,
} from './matriz.etapas.js';
import { DIAS, NOMBRE_DIA, type Dia, type LecturaMatriz, type TiendaMalla } from './interfaces/matriz.interface.js';

/**
 * Lee una matriz de un Excel: la plantilla del backend o el Excel original,
 * según la **estructura** del grupo (qué etapas trae y en qué orden).
 *
 *   A Código · B Tienda · C Desfase · un bloque de 7 días (L a D) por etapa
 *
 * La de siempre (transferencia, intermedio, recepción) son 24 columnas. Con
 * etapa de despacho la columna Desfase es opcional: si no está, los bloques
 * empiezan en la C.
 *
 * Se busca la fila que empieza por "Código" y se lee desde la siguiente. Si
 * encima hay una fila con el nombre de cada bloque (PICKING, TRANSFERENCIA…),
 * se compara con la estructura: un bloque que dice otra cosa es un error.
 *
 * No se guarda nada que no se entienda. Un código raro, un desfase que no es
 * un número o un "+N" mal puesto son **errores**, y con uno solo no se carga
 * la matriz: guardar media matriz es peor que no guardar ninguna. Lo que no se
 * usa (una etiqueta que no llega a la etapa siguiente, una repetida, una celda
 * combinada sobre varios días) se avisa.
 */

/** Cuántos errores se devuelven como mucho: más no ayuda a corregir */
const ERRORES_MAXIMOS = 50;

/** "A", "Z", "AA", "AE": la letra de una columna (1 = A) */
const LETRA_COLUMNA = (n: number): string =>
  n <= 26 ? String.fromCharCode(64 + n) : LETRA_COLUMNA(Math.floor((n - 1) / 26)) + LETRA_COLUMNA(((n - 1) % 26) + 1);

const plano = (t: string) => sinAcentos(t).trim().toLowerCase();

/**
 * Qué etapa nombra el título de un bloque, o `null` si no nombra ninguna.
 * Los títulos de la plantilla de siempre («TRANSFERENCIA — día de venta»…) no
 * obligan: se cargan con la estructura que diga el grupo.
 */
export function etapaDelTitulo(texto: string): TipoEtapa | null {
  const t = plano(texto);
  if (!t || /dia de venta|se guarda|admite \+n/.test(t)) return null;
  if (t.includes('picking')) return 'picking';
  if (t.includes('transfer')) return 'transferencia';
  if (t.includes('recep')) return 'recepcion';
  if (t.includes('despacho')) return 'despacho';
  if (t.includes('intermedio') || t.includes('otro')) return 'otro';
  if (t.includes('venta')) return 'venta';
  return null;
}

export async function leerMatriz(
  contenido: Buffer,
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
): Promise<LecturaMatriz> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(contenido as unknown as ArrayBuffer);
  } catch {
    return { hoja: '', tiendas: [], avisos: [], errores: ['El archivo no es un Excel .xlsx que se pueda abrir.'] };
  }

  const encontrado = buscarEncabezado(libro, 'Matriz', (t) => sinAcentos(t).trim() === 'codigo');
  if (!encontrado) {
    return {
      hoja: '',
      tiendas: [],
      avisos: [],
      errores: [
        'No encontré la fila de encabezado: la columna A tiene que empezar por "Código", como en la plantilla.',
      ],
    };
  }

  const { hoja, fila: filaEncabezado } = encontrado;
  const errores: string[] = [];
  const avisos: string[] = [];
  const anotar = (texto: string) => {
    if (errores.length < ERRORES_MAXIMOS) errores.push(texto);
  };

  const antigua = esEstructuraAntigua(etapas);
  const encabezado = hoja.getRow(filaEncabezado);
  const visto = (col: number) => plano(textoDeCelda(encabezado.getCell(col).value));

  // Con etapa de despacho la columna Desfase es opcional
  const conDesfase = visto(3) === 'desfase' || !etapas.includes('despacho');
  const inicio = conDesfase ? 4 : 3;
  const total = inicio - 1 + etapas.length * 7;
  const columnaDeEtapa = (k: number) => inicio + k * 7;

  // Las columnas, en su sitio: si una se movió, todo lo demás se leería corrido
  const esperado = ['codigo', 'tienda', ...(conDesfase ? ['desfase'] : []), ...etapas.flatMap(() => DIAS)].map((x) =>
    x.toLowerCase(),
  );
  esperado.forEach((e, i) => {
    const v = visto(i + 1);
    if (v !== e) {
      anotar(
        `El encabezado de la columna ${LETRA_COLUMNA(i + 1)} dice "${v || '(vacío)'}" y debería decir "${e.toUpperCase()}". No muevas ni borres columnas de la plantilla.`,
      );
    }
  });
  // Un bloque de días de más: el Excel trae otra estructura
  if (!errores.length && visto(total + 1) === 'l') {
    anotar(
      `Después de la columna ${LETRA_COLUMNA(total)} sigue otro bloque de días: el grupo espera ${etapas.length} (${etapas.map((e) => NOMBRE_ETAPA[e]).join(', ')}). Revisa la estructura del grupo.`,
    );
  }
  // Los títulos de los bloques, si los hay, tienen que cuadrar con la estructura
  if (filaEncabezado > 1) {
    const titulos = hoja.getRow(filaEncabezado - 1);
    etapas.forEach((esperada, k) => {
      const desde = columnaDeEtapa(k);
      const texto =
        Array.from({ length: 7 }, (_, i) => textoDeCelda(titulos.getCell(desde + i).value)).find(Boolean) ?? '';
      const dice = etapaDelTitulo(texto);
      if (dice && dice !== esperada) {
        anotar(
          `El bloque ${k + 1} (columnas ${LETRA_COLUMNA(desde)}–${LETRA_COLUMNA(desde + 6)}) dice "${texto}" y el grupo espera ${NOMBRE_ETAPA[esperada].toUpperCase()}. Revisa la estructura del grupo.`,
        );
      }
    });
  }
  if (errores.length) return { hoja: hoja.name, tiendas: [], avisos, errores };

  const primera = etapas.findIndex((e) => e !== 'otro');
  const tiendas: TiendaMalla[] = [];
  const vistos = new Map<string, number>();

  for (let n = filaEncabezado + 1; n <= hoja.rowCount; n++) {
    const fila = hoja.getRow(n);
    // Una celda combinada repite su texto en todas: cuenta solo la primera
    const combinadas: Array<{ desde: number; hasta: number; texto: string }> = [];
    const celdas = Array.from({ length: total }, (_, i) => {
      const celda = fila.getCell(i + 1);
      if (celda.isMerged && celda.master.address !== celda.address) {
        const ultima = combinadas.at(-1);
        if (ultima && ultima.hasta === i) ultima.hasta = i + 1;
        return '';
      }
      const texto = textoDeCelda(celda.value);
      if (celda.isMerged && texto) combinadas.push({ desde: i + 1, hasta: i + 1, texto });
      return texto;
    });
    if (celdas.every((c) => !c)) continue;

    const [codigoCrudo, tienda] = celdas;
    const desfaseCrudo = conDesfase ? celdas[2] : '0';
    const codigo = codigoCrudo.replace(/\.0+$/, '');
    const donde = `Fila ${n}${codigo ? ` (${codigo}${tienda ? ` ${tienda}` : ''})` : ''}`;
    let bien = true;

    if (!/^\d{3,6}$/.test(codigo)) {
      anotar(`${donde}: el código "${codigoCrudo || '(vacío)'}" no es válido; son de 3 a 6 cifras.`);
      bien = false;
    } else if (vistos.has(codigo)) {
      anotar(`${donde}: el código ${codigo} ya está en la fila ${vistos.get(codigo)}.`);
      bien = false;
    } else {
      vistos.set(codigo, n);
    }

    const desfase = Number(desfaseCrudo);
    if (desfaseCrudo === '' || !Number.isInteger(desfase) || desfase < 0 || desfase > 30) {
      anotar(`${donde}: el desfase "${desfaseCrudo || '(vacío)'}" tiene que ser un número entero de 0 a 30.`);
      bien = false;
    }

    const bloques = etapas.map((_, k) =>
      celdas.slice(columnaDeEtapa(k) - 1, columnaDeEtapa(k) + 6).map((c) => c || null),
    );

    for (const c of combinadas) {
      const k = Math.floor((c.desde - inicio) / 7);
      if (k < 0 || c.hasta === c.desde) continue;
      avisos.push(
        `${donde}: "${c.texto}" está en celdas combinadas (${LETRA_COLUMNA(c.desde)} a ${LETRA_COLUMNA(c.hasta)}): cuenta solo el ${NOMBRE_DIA[DIAS[(c.desde - inicio) % 7]]}, la primera.`,
      );
    }

    bloques.forEach((bloque, k) => {
      bloque.forEach((c, i) => {
        if (!c || !/\+/.test(c)) return;
        const columna = LETRA_COLUMNA(columnaDeEtapa(k) + i);
        // Dónde no puede ir un "+N": en la de siempre, fuera de la recepción; si no, en la primera etapa
        const prohibido = antigua ? etapas[k] !== 'recepcion' : k === primera;
        if (prohibido) {
          const nombre = antigua && etapas[k] === 'otro' ? 'intermedio' : NOMBRE_ETAPA[etapas[k]];
          anotar(
            antigua
              ? `${donde}: "${c}" en la columna ${columna} (${nombre}): el "+N" solo va en la recepción.`
              : `${donde}: "${c}" en la columna ${columna} (${nombre}): el "+N" no va en la primera etapa.`,
          );
          bien = false;
        } else if (!/^.+?\s*\+\s*\d+$/.test(c)) {
          anotar(`${donde}: "${c}" en la columna ${columna}: un "+N" se escribe como "A+7".`);
          bien = false;
        }
      });
    });

    // En la de siempre, una etiqueta dos veces en la recepción es un error: no se sabría cuál toca
    if (antigua) {
      const recepcion = bloques[2];
      const enRecepcion = new Map<string, number>();
      recepcion.forEach((c, i) => {
        if (!c || (/\+/.test(c) && !/^.+?\s*\+\s*\d+$/.test(c))) return;
        const clave = claveEtiqueta(leerCeldaRecepcion(c)!.etiqueta);
        if (enRecepcion.has(clave)) {
          anotar(
            `${donde}: la etiqueta "${clave}" está dos veces en la recepción (${NOMBRE_DIA[DIAS[enRecepcion.get(clave)!]]} y ${NOMBRE_DIA[DIAS[i]]}): no se sabe cuál toca.`,
          );
          bien = false;
        }
        enRecepcion.set(clave, i);
      });
    }

    if (!bien) continue;

    // Tres bloques se guardan como siempre; con otro número de etapas, todos en `celdas`
    const leida: TiendaMalla =
      bloques.length === 3
        ? { codigo, tienda, desfase, transferencia: bloques[0], intermedio: bloques[1], recepcion: bloques[2] }
        : {
            codigo,
            tienda,
            desfase,
            transferencia: Array(7).fill(null),
            intermedio: Array(7).fill(null),
            recepcion: Array(7).fill(null),
            celdas: bloques,
          };
    avisos.push(...avisosDeTienda(leida, etapas, bloques));
    tiendas.push(leida);
  }

  if (!tiendas.length && !errores.length) errores.push('La matriz no tiene ninguna tienda.');

  return { hoja: hoja.name, tiendas: errores.length ? [] : tiendas, avisos, errores };
}

/** Lo que se avisa de una tienda que se carga: lo que se ignora, lo repetido, lo que no llega */
function avisosDeTienda(t: TiendaMalla, etapas: readonly TipoEtapa[], bloques: (string | null)[][]): string[] {
  const quien = `${t.codigo} ${t.tienda}`;
  if (esEstructuraAntigua(etapas)) {
    const { pares, ignoradas } = paresDeTienda(t);
    return [
      ...ignoradas.map((ig) => `${quien}: el ${NOMBRE_DIA[ig.dia]} (${ig.etiqueta}) no tiene recepción y se ignora.`),
      ...(pares.length ? [] : [`${quien}: no tiene ningún día de transferencia con recepción.`]),
    ];
  }
  const m = { etapas, celdas: bloques, desfase: t.desfase };
  const { ignoradas, avisos } = avisosPorEtapas(m);
  const activas = etapas.filter((e) => e !== 'otro');
  const siguiente = (etapa: number) => etapas.slice(etapa + 1).find((e) => e !== 'otro');
  return [
    ...ignoradas.map(
      (ig) =>
        `${quien}: el ${NOMBRE_DIA[ig.dia as Dia]} de ${NOMBRE_ETAPA[ig.tipo]} (${ig.etiqueta}) no llega a ${NOMBRE_ETAPA[siguiente(ig.etapa)!]} y se ignora.`,
    ),
    ...avisos.map((a) => `${quien}: ${a}`),
    ...(ventasPorEtapas(m).length
      ? []
      : [
          `${quien}: ninguna etiqueta llega de ${NOMBRE_ETAPA[activas[0]]} a ${NOMBRE_ETAPA[activas[activas.length - 1]]}.`,
        ]),
  ];
}
