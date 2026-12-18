import type { FechasDeCodigo } from '../../lead_time/grupos.service.js';
import { diaDeVenta, diaEnPais, diasEntre, horaEnPais } from '../../nucleo/fechas.js';
import type {
  ClaveComponente,
  ComponenteG12,
  ConfiguracionLeadTimeG12,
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
 * El día (YYYY-MM-DD) de una fecha de Ripley, tal cual: "2026-12-21T00:00:00.000Z"
 * → "2026-12-21" y, en el recorrido, "21/12/2026" → "2026-12-21". Ripley marca
 * sus fechas con la hora del país y una Z que no es UTC (ver `tiempoAgregado`):
 * convertirlas correría el día. Lo que no es una fecha ("—", vacío), null.
 */
export function diaDeRipley(v: string | null | undefined): string | null {
  const t = String(v ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(t);
  const partes: [string, string, string] | null = iso
    ? [iso[1]!, iso[2]!, iso[3]!]
    : dmy
      ? [dmy[3]!, dmy[2]!, dmy[1]!]
      : null;
  if (!partes) return null;
  const [a, m, d] = partes;
  const dia = `${a}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  // "31/02/2026" o "01/13/2026" no son un día
  const t12 = Date.parse(`${dia}T12:00:00Z`);
  return !Number.isNaN(t12) && new Date(t12).toISOString().slice(0, 10) === dia ? dia : null;
}

/** La hora (HH:MM) de una fecha de Ripley, tal cual: "2026-12-18T01:56:00.000Z" → "01:56"; sin hora, null */
export function horaDeRipley(v: string | null | undefined): string | null {
  return horaDeCorte(/[T ](\d{1,2}:\d{2})/.exec(String(v ?? ''))?.[1]);
}

/** De dónde sale la hora de corte: la puesta a mano en la fila o en el cuadro, o la del simulador */
export type OrigenCorteG12 = 'fila' | 'cuadro' | 'simulador';

/**
 * El día de venta con el que se calcula la teórica: el de la venta simulada (o,
 * sin ella, cuando se generó el cuadro) en la hora del país; pasada la hora de
 * corte, el siguiente.
 *
 * La venta simulada se lee tal cual la manda Ripley (su día y su hora son los
 * del país, aunque lleve Z), como el detalle de la plantilla; `generado` sí es
 * un instante de verdad y se pasa a la hora del país.
 *
 * `corteFijo` es la hora de corte de la configuración de Lead time (la de la
 * fila o la del cuadro): manda sobre la del simulador. `ventaRipley` es el día
 * de venta con la hora de corte del simulador, el que contó Ripley.
 */
export function ventaDe(
  sim: SimulacionG12 | null,
  pais: string,
  generado: string,
  corteFijo: { corte: string; origen: 'fila' | 'cuadro' } | null = null,
): {
  ventaEn: string | null;
  corte: string | null;
  corteOrigen: OrigenCorteG12 | null;
  corteSimulador: string | null;
  venta: string;
  ventaRipley: string | null;
} {
  const corteSimulador = horaDeCorte(sim?.traza?.horaCorte);
  const corte = corteFijo?.corte ?? corteSimulador;
  const corteOrigen: OrigenCorteG12 | null = corteFijo ? corteFijo.origen : corteSimulador ? 'simulador' : null;
  const propia = sim?.traza?.fechaVenta ?? null;
  const dia = diaDeRipley(propia);
  const hora = horaDeRipley(propia) ?? '00:00';
  if (dia)
    return {
      ventaEn: propia,
      corte,
      corteOrigen,
      corteSimulador,
      venta: diaDeVenta(dia, hora, corte),
      ventaRipley: diaDeVenta(dia, hora, corteSimulador),
    };
  const instante = Number.isNaN(Date.parse(generado)) ? new Date() : new Date(generado);
  return {
    ventaEn: null,
    corte,
    corteOrigen,
    corteSimulador,
    venta: diaDeVenta(diaEnPais(instante.toISOString(), pais), horaEnPais(pais, instante), corte),
    ventaRipley: null,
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

/**
 * Las fechas de cada etapa según el simulador: la venta, el día que contó Ripley
 * (con su hora de corte); del recorrido, la primera del picking y la
 * transferencia, y la última de la recepción y el despacho. El recorrido manda
 * sus días como "21/12/2026": se leen igual que en el detalle de la plantilla.
 */
function etapasSimuladas(sim: SimulacionG12 | null, ventaRipley: string | null): Map<string, string> {
  const etapas = new Map<string, string>();
  if (ventaRipley) etapas.set('venta', ventaRipley);
  const recorrido = sim?.traza?.recorrido ?? [];
  const primera = (k: 'picking' | 'transferencia') => recorrido.map((t) => diaDeRipley(t[k])).find(Boolean);
  const ultima = (k: 'recepcion' | 'despacho') =>
    recorrido
      .map((t) => diaDeRipley(t[k]))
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
  corteFijo: { corte: string; origen: 'fila' | 'cuadro' } | null = null,
): FilaLeadTimeG12 {
  const sim = simulacionDeLaFila(fila);
  const { ventaEn, corte, corteOrigen, corteSimulador, venta, ventaRipley } = ventaDe(sim, pais, generado, corteFijo);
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
  const delSimulador = etapasSimuladas(sim, ventaRipley);
  const etapas: EtapaLeadTimeG12[] = ORDEN_ETAPAS.filter((e) => deTeoria.has(e) || delSimulador.has(e))
    // La venta simulada sola no dice nada: solo si la matriz también la tiene
    .filter((e) => e !== 'venta' || deTeoria.has(e))
    .map((etapa) => {
      const teorica = deTeoria.get(etapa) ?? null;
      const simulada = delSimulador.get(etapa) ?? null;
      return { etapa, teorica, simulada, desfase: teorica && simulada ? diasEntre(teorica, simulada) : null };
    });

  return {
    fila: fila.nombre,
    flujo: fila.flujo,
    codigo,
    nombre: encontrado?.nombre ?? null,
    codigoLeadtime: encontrado?.codigo ?? null,
    corte,
    corteOrigen,
    corteSimulador,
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

// ───────── La configuración propia: la hora de corte por cuadro o por fila ─────────

/** Las filas de un cuadro que se comparan: las que tienen ítems de simulación, en el orden del cuadro */
export function filasConSimulacion(c: ComponenteG12 | undefined): string[] {
  if (!c) return [];
  const conItems = new Set(c.bloques.filter((b) => b.tipo === 'simulacion').flatMap((b) => b.items.map((i) => i.fila)));
  return c.filas.filter((f) => !f.suma?.length && conItems.has(f.nombre)).map((f) => f.nombre);
}

/**
 * Comprueba y deja limpia la configuración de Lead time que llega: solo cuadros
 * con simulación, horas HH:MM y filas que existen en su cuadro (una vez cada
 * una). Un cuadro sin hora ni filas no se guarda. Devuelve todos los errores.
 */
export function normalizarConfiguracionLeadTime(
  entrada: ConfiguracionLeadTimeG12,
  componentes: Array<{ clave: string; titulo: string; filas: string[] }>,
): { configuracion: ConfiguracionLeadTimeG12; errores: string[] } {
  const errores: string[] = [];
  const cuadros: ConfiguracionLeadTimeG12['cuadros'] = [];
  const vistos = new Set<string>();
  for (const c of entrada.cuadros ?? []) {
    const def = componentes.find((d) => d.clave === c.clave);
    if (!def) {
      errores.push(`"${c.clave}" no es un cuadro con simulación.`);
      continue;
    }
    if (vistos.has(c.clave)) {
      errores.push(`${def.titulo}: viene dos veces.`);
      continue;
    }
    vistos.add(c.clave);
    const corte = c.corte === null || c.corte === undefined || c.corte === '' ? null : horaDeCorte(c.corte);
    if (c.corte && !corte) errores.push(`${def.titulo}: "${c.corte}" no es una hora de corte (HH:MM).`);
    const filas: Array<{ fila: string; corte: string }> = [];
    for (const f of c.filas ?? []) {
      const nombre = String(f.fila ?? '').trim();
      const hora = horaDeCorte(f.corte);
      if (!def.filas.includes(nombre)) errores.push(`${def.titulo}: la fila "${nombre}" no está en el cuadro.`);
      else if (!hora) errores.push(`${def.titulo} · ${nombre}: "${f.corte}" no es una hora de corte (HH:MM).`);
      else if (filas.some((x) => x.fila === nombre)) errores.push(`${def.titulo} · ${nombre}: viene dos veces.`);
      else filas.push({ fila: nombre, corte: hora });
    }
    if (corte || filas.length) cuadros.push({ clave: def.clave as ClaveComponente, corte, filas });
  }
  return { configuracion: { cuadros }, errores };
}

/** La hora de corte puesta a mano para una fila: la suya o, sin ella, la de su cuadro */
export function corteFijoDe(
  config: ConfiguracionLeadTimeG12 | null,
  clave: string,
  fila: string,
): { corte: string; origen: 'fila' | 'cuadro' } | null {
  const c = config?.cuadros.find((x) => x.clave === clave);
  const propia = c?.filas.find((f) => f.fila === fila)?.corte;
  if (propia) return { corte: propia, origen: 'fila' };
  return c?.corte ? { corte: c.corte, origen: 'cuadro' } : null;
}
