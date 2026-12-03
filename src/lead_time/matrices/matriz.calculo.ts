import {
  type Dia,
  type ParMalla,
  type TiendaInterpretada,
  type TiendaMalla,
  type TransferenciaIgnorada,
  type VentaMalla,
} from './interfaces/matriz.interface.js';
import {
  ESTRUCTURA_ANTIGUA,
  NOMBRE_ETAPA,
  paresPorEtapas,
  ventasPorEtapas,
  type MatrizEtapas,
  type TipoEtapa,
} from './matriz.etapas.js';

/**
 * Cómo se lee una matriz de tienda (la base —Valle en Chile, Regular en Perú—
 * o la de un evento), sobre el modelo por etapas de `matriz.etapas.ts`.
 *
 * Una tienda guarda tres bloques de siete celdas. Qué es cada uno lo dice la
 * estructura del grupo: la antigua (transferencia, otro, recepción) o, por
 * ejemplo, picking, transferencia y recepción (el ST de Chile).
 *
 * 1. **Día de transferencia**: el de su etapa. Una celda cuyas etiquetas no
 *    llegan a la recepción se ignora.
 * 2. **Día de recepción**: el primer día con la misma etiqueta hacia delante
 *    (en la antigua, nunca el mismo día: es el de la semana siguiente).
 * 3. **"+N"**: suma N días a esa celda.
 * 4. **Día de despacho**: la recepción más el desfase, en días naturales.
 *
 * Las agendas de Ripley no cambian el cálculo: manda la matriz. La hora de
 * corte la aplica quien calcula (el Reporte ST).
 */

/**
 * Los bloques de una tienda como matriz por etapas. Si la estructura no tiene
 * tantas etapas como bloques la tienda (una versión de antes leída con un
 * grupo que ya tiene otra de cuatro), se lee a la antigua: no se inventan
 * bloques.
 */
export function etapasDeTienda(t: TiendaMalla, etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA): MatrizEtapas {
  const celdas = t.celdas ?? [t.transferencia, t.intermedio, t.recepcion];
  return { etapas: celdas.length === etapas.length ? etapas : ESTRUCTURA_ANTIGUA, celdas, desfase: t.desfase };
}

/** "A+7" → { etiqueta: "A", suma: 7 }; "B" → { etiqueta: "B", suma: 0 } */
export function leerCeldaRecepcion(texto: string | null): { etiqueta: string; suma: number } | null {
  if (!texto?.trim()) return null;
  const m = /^(.*?)\s*\+\s*(\d+)$/.exec(texto.trim());
  return m ? { etiqueta: m[1].trim(), suma: Number(m[2]) } : { etiqueta: texto.trim(), suma: 0 };
}

/** Las etiquetas se comparan sin espacios de sobra ni mayúsculas */
export const claveEtiqueta = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();

/** Los días de transferencia de una tienda con la recepción que le toca a cada uno */
export function paresDeTienda(
  t: TiendaMalla,
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
): { pares: ParMalla[]; ignoradas: TransferenciaIgnorada[] } {
  const { pares, ignoradas } = paresPorEtapas(etapasDeTienda(t, etapas));
  return { pares, ignoradas: ignoradas.map((g) => ({ dia: g.dia, etiqueta: g.etiqueta })) };
}

/**
 * El lead time de cada día de venta: cuándo se transfiere, se recepciona y se
 * despacha lo vendido ese día de la semana. La venta es la primera etapa: en
 * la antigua, la transferencia; con picking delante, el picking.
 *
 * Sin ningún día de transferencia válido no hay ventas que calcular.
 */
function ventasDeTienda(
  t: TiendaMalla,
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
  pares = paresDeTienda(t, etapas).pares,
): VentaMalla[] {
  // Con transferencia y recepción, como siempre: sin ningún par no hay ventas
  if (!pares.length && tieneTransferenciaYRecepcion(etapas)) return [];
  return ventasPorEtapas(etapasDeTienda(t, etapas)).map((v) => {
    const transferencia = v.tramos.find((x) => x.tipo === 'transferencia') ?? v.tramos[0];
    const recepcion = v.tramos.find((x) => x.tipo === 'recepcion') ?? v.tramos[v.tramos.length - 1];
    const par = pares.find((p) => p.transfiere === transferencia.dia);
    return {
      venta: v.venta,
      transfiere: transferencia.dia,
      etiqueta: par?.etiqueta ?? v.etiqueta,
      recepciona: recepcion.dia,
      despacha: v.despacha,
      diasHastaTransferencia: transferencia.dias,
      diasHastaRecepcion: recepcion.dias,
      diasHastaDespacho: v.diasHastaDespacho,
      porEtapa: v.tramos.map((x) => ({ etapa: x.tipo, dia: x.dia, dias: x.dias })),
    };
  });
}

/** Una tienda con todo lo que se deduce de ella */
export function interpretarTienda(
  t: TiendaMalla,
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
): TiendaInterpretada {
  const usadas = etapasDeTienda(t, etapas).etapas;
  const { pares, ignoradas } = paresDeTienda(t, usadas);
  return { ...t, etapas: [...usadas], pares, ignoradas, ventas: ventasDeTienda(t, usadas, pares) };
}

/** La fecha de una etapa para una venta concreta */
export interface FechaDeEtapa {
  etapa: TipoEtapa;
  dia: Dia;
  fecha: string;
}

/** Las fechas de una venta concreta en una tienda */
export interface FechasDeVenta {
  venta: string;
  /** `null` si la estructura no tiene esa etapa (venta – picking – despacho) */
  transferencia: string | null;
  recepcion: string | null;
  despacho: string;
  etiqueta: string;
  /** Cada etapa que cuenta, en orden, con su fecha */
  porEtapa: FechaDeEtapa[];
}

/** Si la estructura lleva de una transferencia a una recepción, como la que cruza el Reporte ST */
export function tieneTransferenciaYRecepcion(etapas: readonly TipoEtapa[]) {
  const t = etapas.indexOf('transferencia');
  return t >= 0 && etapas.indexOf('recepcion', t) > t;
}

/**
 * Las fechas de una venta concreta (YYYY-MM-DD), con la misma regla: una por
 * etapa y el despacho. Con transferencia y recepción (la de siempre, el ST),
 * una tienda sin ningún día de transferencia que llegue a la recepción no da
 * fechas, como siempre.
 *
 * El día de la semana se lee en UTC a mediodía para que ninguna zona horaria
 * lo corra al día anterior.
 */
export function fechasDeVenta(
  t: TiendaMalla,
  fechaVenta: string,
  etapas: readonly TipoEtapa[] = ESTRUCTURA_ANTIGUA,
): FechasDeVenta | null {
  const matriz = etapasDeTienda(t, etapas);
  if (tieneTransferenciaYRecepcion(matriz.etapas) && !paresPorEtapas(matriz).pares.length) return null;
  const dia = (new Date(`${fechaVenta}T12:00:00Z`).getUTCDay() + 6) % 7;
  const venta = ventasPorEtapas(matriz)[dia];
  if (!venta) return null;

  const sumar = (n: number) => {
    const d = new Date(`${fechaVenta}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const fechaDe = (tipo: TipoEtapa) => {
    const tramo = venta.tramos.find((x) => x.tipo === tipo);
    return tramo ? sumar(tramo.dias) : null;
  };
  // La etiqueta, como siempre, la de la transferencia si la hay
  const transfiere = venta.tramos.find((x) => x.tipo === 'transferencia');
  const par = transfiere && paresPorEtapas(matriz).pares.find((p) => p.transfiere === transfiere.dia);

  return {
    venta: fechaVenta,
    transferencia: fechaDe('transferencia'),
    recepcion: fechaDe('recepcion'),
    despacho: sumar(venta.diasHastaDespacho),
    etiqueta: par ? par.etiqueta : venta.etiqueta,
    porEtapa: venta.tramos.map((x) => ({ etapa: x.tipo, dia: x.dia, fecha: sumar(x.dias) })),
  };
}

/** Por qué una tienda no da fechas: lo de siempre, o lo mismo con su estructura */
export function sinFechas(etapas: readonly TipoEtapa[]) {
  if (tieneTransferenciaYRecepcion(etapas)) return 'No tiene ningún día de transferencia con recepción.';
  const cuentan = etapas.filter((e) => e !== 'otro');
  return `No tiene ningún día de ${NOMBRE_ETAPA[cuentan[0]]} que llegue a ${NOMBRE_ETAPA[cuentan[cuentan.length - 1]]}.`;
}
