import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import { soloFecha, sumarDias } from '../../nucleo/fechas.js';
import { DIAS, type Dia, type TiendaInterpretada } from '../../lead_time/matrices/interfaces/matriz.interface.js';
import type {
  BloqueoSt,
  DiaRecepcionSt,
  DiaSt,
  DiaTransferenciaSt,
  MallaDeTienda,
  TotalDia,
  VinculoSt,
} from './interfaces/reporte-st.interface.js';

/** Una matriz con su nombre: la base ("Valle" o "Regular") o el del evento */
export interface MallaUsada {
  nombre: string;
  tienda: MallaDeTienda;
}

/** Qué malla toca a la tienda en una fecha, o ninguna */
export type MallaEn = (fecha: string) => MallaUsada | null;

/**
 * Cómo se cruzan las dos agendas de una tienda con la malla que le toca cada
 * día: la base, o la de un evento si ese día está dentro de su vigencia.
 *
 * - Un **día de transferencia** lleva a una recepción: la de la pareja de su
 *   día de la semana, tantos días después como diga la matriz ("+N" incluido).
 *   Si ese día de la semana no transfiere según la matriz, no lleva a ninguna.
 * - Un **día de recepción** lo alimentan las transferencias cuya pareja cae en
 *   él: puede ser más de una, si la misma etiqueta sale varios días.
 *
 * Aquí no hay Ripley ni base de datos: solo fechas, para poder probarlo.
 */

/** El día de la semana de una fecha YYYY-MM-DD, como lo escribe la matriz */
export function diaDeLaSemana(fecha: string): Dia {
  return DIAS[(new Date(`${fecha}T12:00:00Z`).getUTCDay() + 6) % 7];
}

/** Lo que el reporte cuenta de la matriz de una tienda */
export function mallaDeTienda(t: TiendaInterpretada): MallaDeTienda {
  return {
    tienda: t.tienda,
    desfase: t.desfase,
    transfiere: t.pares.map((p) => p.transfiere),
    pares: t.pares,
    ignoradas: t.ignoradas.map((g) => g.etiqueta),
  };
}

/** Un día de Ripley, como se enseña */
function leerDia(d: CapacityByDay): DiaSt {
  const asignado = Number(d.assigned ?? 0);
  const utilizado = Number(d.occupied ?? 0);
  return {
    fecha: soloFecha(d.day),
    activa: !!d.active,
    asignado,
    utilizado,
    disponible: asignado - utilizado,
    // Siempre utilizado sobre asignado, nunca promedio de porcentajes
    porcentaje: asignado > 0 ? Math.round((utilizado / asignado) * 100) : null,
  };
}

/** Los días de una agenda por fecha */
export function porFecha(dias: CapacityByDay[]): Map<string, DiaSt> {
  return new Map(
    dias.map((d) => {
      const dia = leerDia(d);
      return [dia.fecha, dia];
    }),
  );
}

/**
 * La recepción a la que lleva una transferencia de esa fecha, o `null`.
 *
 * Con la malla que toca ese día de transferencia: la de un evento si la fecha
 * está en su vigencia, y si no la base.
 */
export function recepcionDe(
  fecha: string,
  usada: MallaUsada | null,
  recepciones: Map<string, DiaSt>,
): VinculoSt | null {
  const par = usada?.tienda.pares.find((p) => p.transfiere === diaDeLaSemana(fecha));
  if (!usada || !par) return null;
  const destino = sumarDias(fecha, par.diasHastaRecepcion);
  return { fecha: destino, etiqueta: par.etiqueta, malla: usada.nombre, dia: recepciones.get(destino) ?? null };
}

/**
 * Las transferencias que alimentan una recepción de esa fecha.
 *
 * Una recepción la puede alimentar una transferencia hecha con otra malla: la
 * del día de la transferencia. Se prueban todas las de la tienda y vale la
 * pareja cuya malla es la que tocaba el día del que sale.
 */
export function transferenciasDe(
  fecha: string,
  candidatas: MallaUsada[],
  mallaEn: MallaEn,
  transferencias: Map<string, DiaSt>,
): VinculoSt[] {
  const dia = diaDeLaSemana(fecha);
  const vinculos: VinculoSt[] = [];
  for (const m of candidatas) {
    for (const p of m.tienda.pares.filter((x) => x.recepciona === dia)) {
      const origen = sumarDias(fecha, -p.diasHastaRecepcion);
      if (mallaEn(origen)?.nombre !== m.nombre) continue;
      vinculos.push({ fecha: origen, etiqueta: p.etiqueta, malla: m.nombre, dia: transferencias.get(origen) ?? null });
    }
  }
  return vinculos.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/** El día en que recepciona, según esa malla, lo que se transfiere en una fecha; o `null` si ese día no transfiere */
export function recepcionSegun(fecha: string, tienda: MallaDeTienda): string | null {
  const par = tienda.pares.find((p) => p.transfiere === diaDeLaSemana(fecha));
  return par ? sumarDias(fecha, par.diasHastaRecepcion) : null;
}

/**
 * Las dos agendas de una tienda, alineadas con las fechas del reporte y
 * vinculadas. Cada día dice con qué malla se cruzó.
 *
 * `mallaEn` es la malla de cada día de TRANSFERENCIA; `mallaDeRecepcion`, la
 * que se enseña en cada día de recepción. Con un evento son distintas: su
 * vigencia es de recepción, y una transferencia es del evento si recepciona
 * dentro de ella. Sin decirla, es la misma.
 */
export function cruzarAgendas(
  fechas: string[],
  mallaEn: MallaEn,
  candidatas: MallaUsada[],
  recepciones: Map<string, DiaSt>,
  transferencias: Map<string, DiaSt>,
  mallaDeRecepcion: MallaEn = mallaEn,
): { recepcion: (DiaRecepcionSt | null)[]; transferencia: (DiaTransferenciaSt | null)[] } {
  return {
    recepcion: fechas.map((f) => {
      const d = recepciones.get(f);
      return d
        ? {
            ...d,
            malla: mallaDeRecepcion(f)?.nombre ?? null,
            transferencias: transferenciasDe(f, candidatas, mallaEn, transferencias),
          }
        : null;
    }),
    transferencia: fechas.map((f) => {
      const d = transferencias.get(f);
      const usada = mallaEn(f);
      return d ? { ...d, malla: usada?.nombre ?? null, recepcion: recepcionDe(f, usada, recepciones) } : null;
    }),
  };
}

/** Lo que va de un día a otro, ambos incluidos */
export const dentroDe = (fecha: string, v: { desde: string; hasta: string }) => v.desde <= fecha && fecha <= v.hasta;

/**
 * La suma de cada fecha entre varias filas.
 *
 * **Solo los días abiertos.** Un día cerrado conserva su asignado en Ripley, y
 * sumarlo inflaría la capacidad del grupo con una que no se puede usar.
 */
export function totalizar(fechas: string[], filas: Array<(DiaSt | null)[]>): TotalDia[] {
  return fechas.map((fecha, i) => {
    let asignado = 0;
    let utilizado = 0;
    let abiertas = 0;
    for (const fila of filas) {
      const d = fila[i];
      if (!d?.activa) continue;
      asignado += d.asignado;
      utilizado += d.utilizado;
      abiertas++;
    }
    return {
      fecha,
      asignado,
      utilizado,
      disponible: asignado - utilizado,
      porcentaje: asignado > 0 ? Math.round((utilizado / asignado) * 100) : null,
      abiertas,
    };
  });
}

/* ───────── La fecha teórica, como en el Excel ───────── */

/**
 * La recepción teórica de lo que el CD pickea `fechaPicking`: el primer día
 * desde esa fecha en que la tienda transfiere según la matriz, más los días
 * que tarda en recepcionarse (lo que el Excel llama LT_ARRIBO).
 */
export function recepcionTeorica(
  fechaPicking: string,
  malla: MallaDeTienda,
): { transferencia: string; recepcion: string; etiqueta: string } | null {
  for (let i = 0; i < 7; i++) {
    const dia = sumarDias(fechaPicking, i);
    const par = malla.pares.find((p) => p.transfiere === diaDeLaSemana(dia));
    if (par) return { transferencia: dia, recepcion: sumarDias(dia, par.diasHastaRecepcion), etiqueta: par.etiqueta };
  }
  return null;
}

/** Los días de la semana en que la tienda recepciona, según la matriz */
export const diasDeRecepcion = (malla: MallaDeTienda): Dia[] => [...new Set(malla.pares.map((p) => p.recepciona))];

/**
 * Si la recepción cae en un inventario o un feriado de la tienda, se corre al
 * día siguiente del bloqueo en que la tienda recepciona. Primero los
 * inventarios y después los feriados, como el Excel; un bloqueo pegado a otro
 * del mismo tipo también se salta.
 */
export function aplicarBloqueos(
  fecha: string,
  diasRecepcion: Dia[],
  bloqueos: BloqueoSt[],
): { fecha: string; ajuste: { tipo: BloqueoSt['tipo']; desde: string; hasta: string; original: string } | null } {
  const frecuencia = diasRecepcion.length ? diasRecepcion : [...DIAS];
  let actual = fecha;
  let ajuste: { tipo: BloqueoSt['tipo']; desde: string; hasta: string; original: string } | null = null;
  for (const tipo of ['inventario', 'feriado'] as const) {
    for (let vuelta = 0; vuelta < 10; vuelta++) {
      const b = bloqueos.find((x) => x.tipo === tipo && dentroDe(actual, x));
      if (!b) break;
      let candidata = sumarDias(b.hasta, 1);
      for (let i = 0; i < 7 && !frecuencia.includes(diaDeLaSemana(candidata)); i++) candidata = sumarDias(candidata, 1);
      ajuste ??= { tipo: b.tipo, desde: b.desde, hasta: b.hasta, original: fecha };
      actual = candidata;
    }
  }
  return { fecha: actual, ajuste };
}

/** Los días de una agenda en las fechas de su tabla */
export function enFechas(fechas: string[], dias: CapacityByDay[]): (DiaSt | null)[] {
  const m = porFecha(dias);
  return fechas.map((f) => m.get(f) ?? null);
}
