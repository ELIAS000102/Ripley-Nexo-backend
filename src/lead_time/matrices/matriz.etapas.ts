import { DIAS, type Dia } from './interfaces/matriz.interface.js';

/**
 * Una matriz por etapas: una lista ordenada de bloques de siete días (L a D),
 * cada uno con su tipo. Sirve para cualquier estructura que pase la operación:
 *
 *   Picking – Transferencia – Recepción            (ST de Chile)
 *   Picking – Transferencia – Recepción – Despacho
 *   Venta – Picking – Despacho
 *   Transferencia – (otro) – Recepción             (la de siempre: la antigua)
 *
 * Las reglas:
 *
 * 1. **Una celda es un conjunto de etiquetas** separadas por «/» («F/G/A»). Un
 *    «+N» al final suma N días a toda la celda.
 * 2. **Cada etiqueta avanza de etapa en etapa**: desde su día, al primer día de
 *    la etapa siguiente que la tenga, **contando el mismo día** (misma columna
 *    = mismo día; la semana siguiente se escribe «+7»). Las etapas «otro» no
 *    cuentan. En la estructura antigua la misma columna sigue siendo la semana
 *    siguiente, como siempre: lo ya cargado no cambia sin que se pida.
 * 3. **El día de venta** es la primera etapa (una etapa «venta» si la hay). Una
 *    venta en un día sin etiqueta que llegue al final espera al siguiente día
 *    que la tenga, hacia delante.
 * 4. **Si las etiquetas de una celda se separan**, manda la que llega más tarde.
 * 5. **El despacho** es el de la etapa de despacho; sin ella, la última etapa
 *    más el desfase.
 *
 * Aquí no hay Excel ni base de datos: solo días, para poder probarlo.
 */

export const TIPOS_ETAPA = ['venta', 'picking', 'transferencia', 'recepcion', 'despacho', 'otro'] as const;
export type TipoEtapa = (typeof TIPOS_ETAPA)[number];

/** La estructura de siempre: transferencia, un bloque que no cuenta y recepción */
export const ESTRUCTURA_ANTIGUA: readonly TipoEtapa[] = ['transferencia', 'otro', 'recepcion'];

export const esEstructuraAntigua = (etapas: readonly TipoEtapa[]) =>
  etapas.length === ESTRUCTURA_ANTIGUA.length && etapas.every((e, i) => e === ESTRUCTURA_ANTIGUA[i]);

/** Cuántos bloques puede tener una matriz */
export const MAXIMO_ETAPAS = 6;

/**
 * Qué falla en una estructura: un tipo que no existe, menos de dos etapas que
 * cuenten (las «otro» no) o más bloques de la cuenta. Vacía si vale.
 */
export function erroresDeEstructura(etapas: readonly string[]): string[] {
  const errores: string[] = [];
  const raros = etapas.filter((e) => !(TIPOS_ETAPA as readonly string[]).includes(e));
  if (raros.length)
    errores.push(
      `La etapa "${raros[0]}" no existe: las etapas son ${TIPOS_ETAPA.map((t) => NOMBRE_ETAPA[t]).join(', ')}.`,
    );
  if (etapas.length > MAXIMO_ETAPAS) errores.push(`Una matriz tiene como mucho ${MAXIMO_ETAPAS} etapas.`);
  if (etapas.filter((e) => e !== 'otro').length < 2)
    errores.push('La estructura necesita al menos dos etapas que cuenten (las «otro» no cuentan).');
  return errores;
}

/**
 * La estructura guardada en un grupo o una versión, si vale; `null` si no hay
 * (es la de siempre) o si lo guardado no es una estructura válida.
 */
export function aEstructura(v: unknown): TipoEtapa[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const etapas = v.map((e) => String(e));
  return erroresDeEstructura(etapas).length ? null : (etapas as TipoEtapa[]);
}

export const NOMBRE_ETAPA: Record<TipoEtapa, string> = {
  venta: 'venta',
  picking: 'picking',
  transferencia: 'transferencia',
  recepcion: 'recepción',
  despacho: 'despacho',
  otro: 'otro',
};

/** Una matriz de una tienda, por etapas: un bloque de siete celdas por etapa */
export interface MatrizEtapas {
  etapas: readonly TipoEtapa[];
  /** Una fila de siete celdas (L a D) por etapa, tal cual se escribieron */
  celdas: readonly (readonly (string | null)[])[];
  /** Días naturales que se suman a la última etapa cuando no hay de despacho */
  desfase: number;
}

/** Una celda leída: sus etiquetas (ya normalizadas para comparar) y su «+N» */
export interface CeldaEtapa {
  etiquetas: string[];
  suma: number;
}

/** Las etiquetas se comparan sin espacios de sobra ni mayúsculas */
export const claveEtiqueta = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();

/** "F/G/A+2" → { etiquetas: ['F', 'G', 'A'], suma: 2 }; vacía → null */
export function leerCelda(texto: string | null | undefined): CeldaEtapa | null {
  const t = texto?.trim();
  if (!t) return null;
  const m = /^(.*?)\s*\+\s*(\d+)$/.exec(t);
  const cuerpo = m ? m[1] : t;
  const etiquetas = [...new Set(cuerpo.split('/').map(claveEtiqueta).filter(Boolean))];
  return etiquetas.length ? { etiquetas, suma: m ? Number(m[2]) : 0 } : null;
}

/** Dónde está una etiqueta en su paso por una etapa */
export interface TramoEtapa {
  /** Qué etapa (su posición en la matriz) */
  etapa: number;
  tipo: TipoEtapa;
  dia: Dia;
  /** Días naturales desde el inicio del recorrido, «+N» incluido */
  dias: number;
  /** El «+N» de su celda, o 0 */
  suma: number;
}

/** El camino de una etiqueta desde una etapa hasta la última, o hasta donde se corta */
export interface Recorrido {
  etiqueta: string;
  tramos: TramoEtapa[];
  /** La etapa en que ya no aparece la etiqueta; `null` si llega hasta el final */
  cortaEn: number | null;
}

/** Lo que se lee una vez por matriz para recorrerla */
interface Preparada {
  m: MatrizEtapas;
  leidas: (CeldaEtapa | null)[][];
  /** Las etapas que cuentan, en orden: todas menos «otro» */
  activas: number[];
  /** La estructura antigua: la misma columna es la semana siguiente */
  estricta: boolean;
}

function preparar(m: MatrizEtapas): Preparada {
  return {
    m,
    leidas: m.celdas.map((fila) => DIAS.map((_, i) => leerCelda(fila[i]))),
    activas: m.etapas.flatMap((tipo, i) => (tipo === 'otro' ? [] : [i])),
    estricta: esEstructuraAntigua(m.etapas),
  };
}

function recorrerPreparada(p: Preparada, desde: number, dia: number, etiqueta: string): Recorrido {
  const clave = claveEtiqueta(etiqueta);
  const tramos: TramoEtapa[] = [{ etapa: desde, tipo: p.m.etapas[desde], dia: DIAS[dia], dias: 0, suma: 0 }];
  let actual = dia;
  let total = 0;
  for (const etapa of p.activas.filter((e) => e > desde)) {
    // El día más cercano hacia delante que tiene la etiqueta
    let mejor: { j: number; espera: number } | null = null;
    p.leidas[etapa].forEach((celda, j) => {
      if (!celda?.etiquetas.includes(clave)) return;
      let espera = (j - actual + 7) % 7;
      if (espera === 0 && p.estricta) espera = 7;
      if (!mejor || espera < mejor.espera) mejor = { j, espera };
    });
    if (!mejor) return { etiqueta: clave, tramos, cortaEn: etapa };
    const { j, espera } = mejor as { j: number; espera: number };
    const suma = p.leidas[etapa][j]!.suma;
    total += espera + suma;
    actual = (j + suma) % 7;
    tramos.push({ etapa, tipo: p.m.etapas[etapa], dia: DIAS[actual], dias: total, suma });
  }
  return { etiqueta: clave, tramos, cortaEn: null };
}

/** El camino de una etiqueta que sale de una etapa en un día de la semana (0 = lunes) */
export function recorrer(m: MatrizEtapas, desde: number, dia: number, etiqueta: string): Recorrido {
  return recorrerPreparada(preparar(m), desde, dia, etiqueta);
}

/** Lo vendido un día de la semana: por dónde pasa y cuándo se despacha */
export interface VentaEtapas {
  venta: Dia;
  /** Días que espera hasta un día de la primera etapa que llegue al final; 0 si es el mismo */
  espera: number;
  /** La etiqueta que manda (la que llega más tarde si la celda tiene varias) */
  etiqueta: string;
  /** Cada etapa que cuenta, con su día y los días desde la venta */
  tramos: TramoEtapa[];
  despacha: Dia;
  /** El lead time: días naturales desde la venta hasta el despacho */
  diasHastaDespacho: number;
}

/** El despacho de un recorrido completo: su etapa de despacho o la última más el desfase */
function diasDeDespacho(m: MatrizEtapas, tramos: TramoEtapa[]): number {
  const despacho = tramos.find((t) => t.tipo === 'despacho');
  return despacho ? despacho.dias : tramos[tramos.length - 1].dias + m.desfase;
}

/** El recorrido que manda entre los de una celda: el completo que termina más tarde */
function elMasTardio(p: Preparada, recorridos: Recorrido[]): Recorrido | null {
  let mejor: Recorrido | null = null;
  for (const r of recorridos) {
    if (r.cortaEn !== null) continue;
    if (!mejor || diasDeDespacho(p.m, r.tramos) > diasDeDespacho(p.m, mejor.tramos)) mejor = r;
  }
  return mejor;
}

/**
 * El lead time de cada día de venta, de lunes a domingo. Sin ningún día de la
 * primera etapa que llegue al final, no hay ventas que calcular.
 */
export function ventasPorEtapas(m: MatrizEtapas): VentaEtapas[] {
  const p = preparar(m);
  const primera = p.activas[0];
  if (primera === undefined || p.activas.length < 2) return [];

  // Qué recorrido sale de cada día de la primera etapa (el más tardío de su celda)
  const desdeDia = DIAS.map((_, d) =>
    elMasTardio(
      p,
      (p.leidas[primera][d]?.etiquetas ?? []).map((e) => recorrerPreparada(p, primera, d, e)),
    ),
  );
  if (!desdeDia.some(Boolean)) return [];

  return DIAS.map((venta, v) => {
    let espera = 0;
    while (!desdeDia[(v + espera) % 7]) espera++;
    const r = desdeDia[(v + espera) % 7]!;
    const tramos = r.tramos.map((t) => ({ ...t, dias: t.dias + espera }));
    const diasHastaDespacho = diasDeDespacho(m, r.tramos) + espera;
    return {
      venta,
      espera,
      etiqueta: r.etiqueta,
      tramos,
      despacha: DIAS[(v + diasHastaDespacho) % 7],
      diasHastaDespacho,
    };
  });
}

/** Un día de transferencia con la recepción a la que lleva */
export interface ParEtapas {
  transfiere: Dia;
  /** La celda de transferencia, sin su «+N» */
  etiqueta: string;
  recepciona: Dia;
  /** El «+N» de la celda de recepción, o 0 */
  suma: number;
  diasHastaRecepcion: number;
  diasHastaDespacho: number;
  despacha: Dia;
}

/** Un día de una etapa cuyas etiquetas no llegan a la etapa siguiente: se ignora */
export interface IgnoradaEtapas {
  etapa: number;
  tipo: TipoEtapa;
  dia: Dia;
  etiqueta: string;
}

/** El texto de una celda sin su «+N», para enseñarlo */
const sinSuma = (texto: string) => texto.trim().replace(/\s*\+\s*\d+$/, '');

/**
 * Cada día de transferencia con la recepción a la que lleva: lo que usa el
 * Reporte ST para cruzar sus dos agendas. Sin etapa de transferencia o de
 * recepción no hay pares. Un día cuya celda no llega a la recepción se ignora.
 */
export function paresPorEtapas(m: MatrizEtapas): { pares: ParEtapas[]; ignoradas: IgnoradaEtapas[] } {
  const p = preparar(m);
  const origen = m.etapas.indexOf('transferencia');
  const destino = m.etapas.indexOf('recepcion');
  if (origen < 0 || destino < 0 || destino < origen) return { pares: [], ignoradas: [] };

  const pares: ParEtapas[] = [];
  const ignoradas: IgnoradaEtapas[] = [];
  p.leidas[origen].forEach((celda, i) => {
    if (!celda) return;
    // Cada etiqueta hasta la recepción; manda la que recepciona más tarde
    let mejor: { r: Recorrido; recepcion: TramoEtapa } | null = null;
    for (const etiqueta of celda.etiquetas) {
      const r = recorrerPreparada(p, origen, i, etiqueta);
      const recepcion = r.tramos.find((t) => t.etapa === destino);
      if (recepcion && (!mejor || recepcion.dias > mejor.recepcion.dias)) mejor = { r, recepcion };
    }
    const texto = sinSuma(m.celdas[origen][i] ?? '');
    if (!mejor) {
      ignoradas.push({ etapa: origen, tipo: 'transferencia', dia: DIAS[i], etiqueta: texto });
      return;
    }
    const { r, recepcion } = mejor as { r: Recorrido; recepcion: TramoEtapa };
    // El despacho: el de su etapa si el recorrido llega; si no, la recepción más el desfase
    const despacho = r.tramos.find((t) => t.tipo === 'despacho');
    const tieneDespacho = m.etapas.includes('despacho');
    const diasHastaDespacho =
      tieneDespacho && despacho ? despacho.dias : recepcion.dias + (tieneDespacho ? 0 : m.desfase);
    pares.push({
      transfiere: DIAS[i],
      etiqueta: texto,
      recepciona: recepcion.dia,
      suma: recepcion.suma,
      diasHastaRecepcion: recepcion.dias,
      diasHastaDespacho,
      despacha: DIAS[(i + diasHastaDespacho) % 7],
    });
  });
  return { pares, ignoradas };
}

/**
 * Lo que conviene avisar de una matriz, sin que sea un error: etiquetas que
 * no llegan a la etapa siguiente (se ignoran), etiquetas repetidas en una
 * etapa que no es la primera (se toma la más cercana) y celdas cuyas
 * etiquetas se separan (manda la que llega más tarde).
 */
export function avisosPorEtapas(m: MatrizEtapas): { ignoradas: IgnoradaEtapas[]; avisos: string[] } {
  const p = preparar(m);
  const ignoradas: IgnoradaEtapas[] = [];
  const avisos: string[] = [];

  p.activas.forEach((etapa, k) => {
    const siguiente = p.activas[k + 1];
    const tipo = m.etapas[etapa];
    // Repetidas fuera de la primera etapa
    if (k > 0) {
      const vistas = new Map<string, Dia[]>();
      p.leidas[etapa].forEach((c, j) =>
        c?.etiquetas.forEach((e) => vistas.set(e, [...(vistas.get(e) ?? []), DIAS[j]])),
      );
      for (const [e, dias] of vistas)
        if (dias.length > 1)
          avisos.push(
            `La etiqueta ${e} está ${dias.length} veces en ${NOMBRE_ETAPA[tipo]} (${dias.join(', ')}): se toma la más cercana.`,
          );
    }
    if (siguiente === undefined) return;
    // Las que no llegan a la etapa siguiente
    const enSiguiente = new Set(p.leidas[siguiente].flatMap((c) => c?.etiquetas ?? []));
    p.leidas[etapa].forEach((c, j) =>
      c?.etiquetas.forEach((e) => {
        if (!enSiguiente.has(e)) ignoradas.push({ etapa, tipo, dia: DIAS[j], etiqueta: e });
      }),
    );
  });

  // Celdas de la primera etapa cuyas etiquetas terminan en días distintos
  const primera = p.activas[0];
  if (primera !== undefined)
    p.leidas[primera].forEach((c, d) => {
      if (!c || c.etiquetas.length < 2) return;
      const finales = c.etiquetas
        .map((e) => recorrerPreparada(p, primera, d, e))
        .filter((r) => r.cortaEn === null)
        .map((r) => diasDeDespacho(m, r.tramos));
      if (new Set(finales).size > 1)
        avisos.push(
          `El ${DIAS[d]} de ${NOMBRE_ETAPA[m.etapas[primera]]} (${c.etiquetas.join('/')}) se separa: manda la que llega más tarde.`,
        );
    });

  return { ignoradas, avisos };
}
