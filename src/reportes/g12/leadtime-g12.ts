import type { FechasDeCodigo } from '../../lead_time/grupos.service.js';
import { diaDeVenta, diaEnPais, diasEntre, horaEnPais } from '../../nucleo/fechas.js';
import type {
  CuadroLeadTimeG12,
  EstadoLeadTimeG12,
  EtapaLeadTimeG12,
  FilaLeadTimeG12,
  FilaReporteG12,
  SimulacionG12,
} from './interfaces/g12.interface.js';

/**
 * El apartado "Lead Time" del G12 (2026-12-03): la hoja COMPARACION_TEORICA
 * del Excel. Cada fila de un cuadro con simulación se compara con la matriz o
 * malla del grupo de Lead time vinculado al cuadro:
 *
 * - **código**: el operador de la simulación que dio la fecha de la fila (la
 *   tienda en Pickup y Site to store, la OPL en domicilio). En una malla, la OPL
 *   de "4014/S"; si tiene varios flujos, el del servicio de la fila.
 * - **venta**: la de la simulación (su `saleDate`, en la hora del país); pasada
 *   la hora de corte de la opción, el día siguiente, como en el Reporte ST.
 * - **teórica**: el despacho de la matriz o malla para esa venta (base o evento,
 *   lo que toque ese día). **simulador**: la fecha de la fila.
 * - **desfase**: días de la teórica a la del simulador; 0 OK, más ATRASO, menos
 *   ADELANTO. Sin fecha del simulador, SIN FECHA; sin teórica, SIN TEÓRICA.
 *
 * Además, etapa por etapa, la fecha teórica y la del recorrido del simulador.
 */

export const ESTADOS_LEAD_TIME_G12: EstadoLeadTimeG12[] = ['ok', 'atraso', 'adelanto', 'sin_fecha', 'sin_teorica'];

export const conteoVacio = (): Record<EstadoLeadTimeG12, number> => ({
  ok: 0,
  atraso: 0,
  adelanto: 0,
  sin_fecha: 0,
  sin_teorica: 0,
});

/** Las etapas en el orden en que se enseñan */
const ORDEN_ETAPAS = ['venta', 'picking', 'transferencia', 'transito', 'recepcion', 'recojo', 'despacho'];

/** Los códigos se comparan sin espacios, sin mayúsculas y sin ceros a la izquierda ("0401" = "401") */
const normal = (s: unknown) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/^0+(?=\d)/, '');

/** "21:00:00", "21:00", "9:30" → "21:00", "09:30"; lo demás, null */
export function horaDeCorte(v: string | null | undefined): string | null {
  const m = /(\d{1,2}):(\d{2})/.exec(v ?? '');
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/**
 * La simulación de la que sale la fecha de la fila: la de su flujo con esa
 * fecha; sin fecha, la primera de su flujo que no falló. Las omitidas (la
 * muestra, la agenda SE cerrada) no cuentan.
 */
export function simulacionDeLaFila(fila: FilaReporteG12): SimulacionG12 | null {
  const sims = fila.detalle.simulaciones.filter((s) => !s.omitida);
  const delFlujo = fila.flujo ? sims.filter((s) => normal(s.servicio) === normal(fila.flujo)) : sims;
  return (
    delFlujo.find((s) => s.fecha && s.fecha === fila.fecha) ??
    delFlujo.find((s) => !s.error) ??
    delFlujo[0] ??
    sims[0] ??
    null
  );
}

/**
 * El día de venta con el que se calcula la teórica: el de la venta simulada (o,
 * sin ella, cuando se generó el cuadro) en la hora del país; pasada la hora de
 * corte, el siguiente.
 */
export function ventaDe(
  sim: SimulacionG12 | null,
  pais: string,
  generado: string,
): { ventaEn: string | null; corte: string | null; venta: string } {
  const corte = horaDeCorte(sim?.traza?.horaCorte);
  const propia = sim?.traza?.fechaVenta;
  const ventaEn = propia && !Number.isNaN(Date.parse(propia)) ? propia : generado;
  const instante = new Date(ventaEn);
  return {
    ventaEn: propia && ventaEn === propia ? propia : null,
    corte,
    venta: diaDeVenta(diaEnPais(ventaEn, pais), horaEnPais(pais, instante), corte),
  };
}

/** El código de la fila en el grupo: el mismo en una matriz; en una malla, la OPL (y el flujo si tiene varios) */
export function buscarEnGrupo(
  lista: FechasDeCodigo[],
  tipo: 'matriz' | 'malla',
  codigo: string,
  flujo: string | null,
  grupo: string,
): { encontrado: FechasDeCodigo | null; motivo: string | null } {
  if (tipo === 'matriz') {
    const encontrado = lista.find((f) => normal(f.codigo) === normal(codigo)) ?? null;
    return { encontrado, motivo: encontrado ? null : `La tienda ${codigo} no está en el grupo "${grupo}".` };
  }
  const candidatos = lista.filter((f) => normal(f.opl ?? f.codigo.split('/')[0]) === normal(codigo));
  if (!candidatos.length) return { encontrado: null, motivo: `La OPL ${codigo} no está en el grupo "${grupo}".` };
  if (candidatos.length === 1) return { encontrado: candidatos[0], motivo: null };
  const delFlujo = flujo ? candidatos.find((f) => normal(f.servicio) === normal(flujo)) : undefined;
  if (delFlujo) return { encontrado: delFlujo, motivo: null };
  return {
    encontrado: null,
    motivo: `La OPL ${codigo} tiene varios flujos en "${grupo}" (${candidatos.map((f) => f.servicio ?? '?').join(', ')}) y ninguno es ${flujo ?? 'el de la fila'}.`,
  };
}

/** Las fechas de cada etapa según el recorrido del simulador (la primera del picking y la transferencia, la última de la recepción y el despacho) */
function etapasSimuladas(sim: SimulacionG12 | null, ventaEn: string | null, pais: string): Map<string, string> {
  const etapas = new Map<string, string>();
  if (ventaEn) etapas.set('venta', diaEnPais(ventaEn, pais));
  const recorrido = sim?.traza?.recorrido ?? [];
  const dia = (v: string | null) => (v ? v.slice(0, 10) : null);
  const primera = (k: 'picking' | 'transferencia') => recorrido.map((t) => dia(t[k])).find(Boolean);
  const ultima = (k: 'recepcion' | 'despacho') =>
    recorrido
      .map((t) => dia(t[k]))
      .filter(Boolean)
      .at(-1);
  for (const [k, v] of [
    ['picking', primera('picking')],
    ['transferencia', primera('transferencia')],
    ['recepcion', ultima('recepcion')],
    ['despacho', ultima('despacho')],
  ] as const) {
    if (v) etapas.set(k, v);
  }
  return etapas;
}

/** Las fechas teóricas de cada etapa: las de la estructura de la matriz, o tránsito y recojo de la malla */
function etapasTeoricas(f: FechasDeCodigo | null): Map<string, string> {
  const etapas = new Map<string, string>();
  if (!f || f.error) return etapas;
  for (const e of f.porEtapa ?? []) if (e.etapa !== 'otro') etapas.set(e.etapa, e.fecha);
  if (!f.porEtapa) {
    if (f.transferencia) etapas.set('transferencia', f.transferencia);
    if (f.recepcion) etapas.set('recepcion', f.recepcion);
  }
  if (f.transito) etapas.set('transito', f.transito);
  if (f.recojo) etapas.set('recojo', f.recojo);
  if (f.venta && !etapas.has('venta') && f.porEtapa?.some((e) => e.etapa === 'venta')) etapas.set('venta', f.venta);
  if (f.despacho && !etapas.has('despacho')) etapas.set('despacho', f.despacho);
  return etapas;
}

/**
 * Una fila del cuadro comparada. `teoricas` es el cálculo del grupo para su día
 * de venta, o el motivo por el que no se pudo calcular.
 */
export function compararFila(
  fila: FilaReporteG12,
  pais: string,
  generado: string,
  grupo: { nombre: string; tipo: 'matriz' | 'malla' },
  teoricas: FechasDeCodigo[] | string,
): FilaLeadTimeG12 {
  const sim = simulacionDeLaFila(fila);
  const { ventaEn, corte, venta } = ventaDe(sim, pais, generado);
  const codigo =
    sim?.pedido.operador !== undefined && sim.pedido.operador !== null ? String(sim.pedido.operador) : null;

  let encontrado: FechasDeCodigo | null = null;
  let motivo: string | null = null;
  if (typeof teoricas === 'string') motivo = teoricas;
  else if (!codigo) motivo = 'La simulación no tiene operador con el que buscar en el grupo.';
  else ({ encontrado, motivo } = buscarEnGrupo(teoricas, grupo.tipo, codigo, fila.flujo, grupo.nombre));
  if (encontrado?.error) motivo = encontrado.error;

  const teorica = encontrado && !encontrado.error ? (encontrado.despacho ?? null) : null;
  const simulada = fila.fecha;
  const desfase = teorica && simulada ? diasEntre(teorica, simulada) : null;
  const estado: EstadoLeadTimeG12 = !simulada
    ? 'sin_fecha'
    : desfase === null
      ? 'sin_teorica'
      : desfase === 0
        ? 'ok'
        : desfase > 0
          ? 'atraso'
          : 'adelanto';

  const deTeoria = etapasTeoricas(encontrado);
  const delSimulador = etapasSimuladas(sim, ventaEn, pais);
  const etapas: EtapaLeadTimeG12[] = ORDEN_ETAPAS.filter((e) => deTeoria.has(e) || delSimulador.has(e))
    // La venta simulada sola no dice nada: solo si la matriz también la tiene
    .filter((e) => e !== 'venta' || deTeoria.has(e))
    .map((etapa) => ({ etapa, teorica: deTeoria.get(etapa) ?? null, simulada: delSimulador.get(etapa) ?? null }));

  return {
    fila: fila.nombre,
    flujo: fila.flujo,
    codigo,
    nombre: encontrado?.nombre ?? null,
    codigoLeadtime: encontrado?.codigo ?? null,
    corte,
    ventaEn,
    venta,
    teorica,
    simulada,
    desfase,
    estado,
    usada: encontrado?.usada ?? null,
    // Lo que falta: sin fecha del simulador, lo que dijo Ripley; sin teórica, por qué
    motivo: !simulada ? (sim?.error ?? sim?.mensaje ?? null) : teorica ? null : motivo,
    etapas,
  };
}

/** Las filas que se comparan: las que se simulan, no las de total */
export const filasComparables = (filas: FilaReporteG12[]) =>
  filas.filter((f) => !f.esTotal && f.detalle.simulaciones.length);

export function contar(filas: FilaLeadTimeG12[]): CuadroLeadTimeG12['conteo'] {
  const conteo = conteoVacio();
  for (const f of filas) conteo[f.estado]++;
  return conteo;
}
