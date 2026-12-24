import { diasEntre, sumarDias } from '../../nucleo/fechas.js';
import { DIAS, NOMBRE_DIA, type Dia } from '../../lead_time/matrices/interfaces/matriz.interface.js';
import type { BloqueoSt } from './interfaces/reporte-st.interface.js';
import { aplicarBloqueos, diaDeLaSemana, type MallaEn, type MallaUsada } from './reporte-st.calculo.js';

/**
 * La consulta de fechas por malla: de una fecha de recepción a la de su
 * transferencia, o al revés, para una lista de tiendas pegada desde un Excel.
 *
 * Aquí no hay Ripley ni base de datos: cómo se lee lo pegado y qué fecha toca.
 */

export const FILAS_MAXIMAS = 1000;

/** Qué se quiere saber: con la fecha de la otra agenda en la segunda columna */
export type BuscarFecha = 'transferencia' | 'recepcion';

/** Cómo venían las fechas con números: día/mes/año, o mes/día/año (un Excel en inglés) */
export type OrdenFechas = 'dma' | 'mda';

export interface FechaPorMalla {
  /** La fecha que responde; con varias transferencias, la última que llega a tiempo */
  fecha: string;
  /** Días naturales de la transferencia a la recepción */
  dias: number;
  malla: string;
  etiqueta: string;
  /** Las demás transferencias que llegan a esa misma recepción */
  otras: string[];
}

/** La recepción cae en un inventario o un feriado de la tienda, y a qué día pasaría */
export interface BloqueoDeRecepcion {
  tipo: BloqueoSt['tipo'];
  desde: string;
  hasta: string;
  pasaA: string;
}

// ───────── Lo que se pega ─────────

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_EN: Record<string, number> = { jan: 1, apr: 4, aug: 8, set: 9, dec: 12 };
/** Los días que cuenta Excel empiezan el 30/12/1899; estos números son de 2009 a 2064 */
const EXCEL_DIA_CERO = '1899-12-30';
const SERIE_MINIMA = 40_000;
const SERIE_MAXIMA = 60_000;

const NUMERICA = /^(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{4}|\d{2}))?$/;

/** "10002", "10002 - Mall Concepción" o "10002.0" → "10002"; null si no empieza por un código */
export function leerCodigoTienda(texto: string): string | null {
  return /^(\d{3,6})(?!\d)/.exec(texto.trim())?.[1] ?? null;
}

/** Una fecha que existe en el calendario, o null */
function fechaValida(anio: number, mes: number, dia: number): string | null {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const iso = `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return d.getUTCMonth() + 1 === mes && d.getUTCDate() === dia ? iso : null;
}

/** Con su año; sin él ("24/12"), la fecha de ese día y mes más cercana a hoy */
function conAnio(anio: string | undefined, mes: number, dia: number, hoy: string): string | null {
  if (anio) return fechaValida(anio.length === 2 ? 2000 + Number(anio) : Number(anio), mes, dia);
  const actual = Number(hoy.slice(0, 4));
  const candidatas = [actual - 1, actual, actual + 1]
    .map((a) => fechaValida(a, mes, dia))
    .filter((f): f is string => f !== null);
  return candidatas.sort((a, b) => Math.abs(diasEntre(hoy, a)) - Math.abs(diasEntre(hoy, b)))[0] ?? null;
}

/** Sin la hora que añade Excel ("24/12/2026 0:00:00") */
const sinHora = (t: string) => t.trim().replace(/[T\s]+\d{1,2}:\d{2}.*$/, '');

/**
 * El orden de las fechas de una columna. Se decide con todas: un "12/24/2026"
 * solo puede ser mes/día, y entonces las demás también lo son. Si ninguna lo
 * aclara (o se contradicen), día/mes/año.
 */
export function ordenDeFechas(textos: string[]): OrdenFechas {
  let dma = false;
  let mda = false;
  for (const t of textos) {
    const m = NUMERICA.exec(sinHora(t));
    if (!m) continue;
    if (Number(m[1]) > 12) dma = true;
    if (Number(m[2]) > 12) mda = true;
  }
  return mda && !dma ? 'mda' : 'dma';
}

/**
 * Una celda de fecha copiada de Excel → YYYY-MM-DD, o null si no lo es:
 * "24/12/2026", "24-12-26", "2026-12-24", "24-dic", "jueves, 24 de diciembre de
 * 2026" o el número con el que Excel la guarda (46380).
 */
export function leerFecha(texto: string, orden: OrdenFechas, hoy: string): string | null {
  const t = sinHora(texto);
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serie = Math.floor(Number(t));
    return serie >= SERIE_MINIMA && serie <= SERIE_MAXIMA ? sumarDias(EXCEL_DIA_CERO, serie) : null;
  }
  const iso = /^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/.exec(t);
  if (iso) return fechaValida(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const n = NUMERICA.exec(t);
  if (n) {
    const [dia, mes] = orden === 'dma' ? [n[1], n[2]] : [n[2], n[1]];
    return conAnio(n[3], Number(mes), Number(dia), hoy);
  }
  const conLetras =
    /(?:^|[\s,])(\d{1,2})(?:\s+de\s+|[\s\-/.]+)([a-z]{3,})\.?(?:(?:\s+del?\s+|[\s\-/.,]+)(\d{4}|\d{2}))?$/i.exec(t);
  if (!conLetras) return null;
  const abreviado = conLetras[2].slice(0, 3).toLowerCase();
  const mes = MESES.indexOf(abreviado) + 1 || MESES_EN[abreviado];
  return mes ? conAnio(conLetras[3], mes, Number(conLetras[1]), hoy) : null;
}

// ───────── Qué fecha toca ─────────

/** Lo que tiene una tienda: qué malla le toca cada día y entre cuáles se busca */
export interface MallasDeUnaTienda {
  /** La de un día de transferencia */
  mallaEn: MallaEn;
  /** La de un día de recepción (la vigencia de un evento es de recepción) */
  mallaDeRecepcion: MallaEn;
  candidatas: MallaUsada[];
}

const PLURAL: Record<Dia, string> = { ...NOMBRE_DIA, S: 'sábados', D: 'domingos' };

function enumerar(dias: Dia[]): string {
  const nombres = DIAS.filter((d) => dias.includes(d)).map((d) => NOMBRE_DIA[d]);
  return nombres.length > 1 ? `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}` : nombres.join('');
}

/** El día de la semana en que recepciona cada pareja, contando los días (con el "+N" incluido) */
const recepcionaEn = (p: { transfiere: Dia; diasHastaRecepcion: number }): Dia =>
  DIAS[(DIAS.indexOf(p.transfiere) + p.diasHastaRecepcion) % 7];

/** La recepción de lo que se transfiere ese día, o por qué no la hay */
export function recepcionPorMalla(fecha: string, m: MallasDeUnaTienda): FechaPorMalla | { error: string } {
  const usada = m.mallaEn(fecha);
  const dia = diaDeLaSemana(fecha);
  const par = usada?.tienda.pares.find((p) => p.transfiere === dia);
  if (usada && par)
    return {
      fecha: sumarDias(fecha, par.diasHastaRecepcion),
      dias: par.diasHastaRecepcion,
      malla: usada.nombre,
      etiqueta: par.etiqueta,
      otras: [],
    };
  if (!usada?.tienda.pares.length)
    return { error: 'La malla de la tienda no une ninguna transferencia con su recepción.' };
  return {
    error: `Los ${PLURAL[dia]} no transfiere según ${usada.nombre}: transfiere ${enumerar(usada.tienda.pares.map((p) => p.transfiere))}.`,
  };
}

/**
 * La transferencia que llega a una recepción de ese día, o por qué no la hay.
 * Puede haber varias: se responde la última, y las demás se dicen.
 */
export function transferenciaPorMalla(fecha: string, m: MallasDeUnaTienda): FechaPorMalla | { error: string } {
  const halladas = m.candidatas
    .flatMap((c) =>
      c.tienda.pares.map((p) => ({
        fecha: sumarDias(fecha, -p.diasHastaRecepcion),
        dias: p.diasHastaRecepcion,
        malla: c.nombre,
        etiqueta: p.etiqueta,
        transfiere: p.transfiere,
      })),
    )
    // Vale la pareja cuya malla es la que tocaba el día en que sale
    .filter((x) => diaDeLaSemana(x.fecha) === x.transfiere && m.mallaEn(x.fecha)?.nombre === x.malla)
    .sort((a, b) => b.fecha.localeCompare(a.fecha));
  if (halladas.length) {
    const { transfiere: _t, ...ultima } = halladas[0];
    return { ...ultima, otras: [...new Set(halladas.slice(1).map((x) => x.fecha))].filter((f) => f !== ultima.fecha) };
  }
  const usada = m.mallaDeRecepcion(fecha);
  if (!usada?.tienda.pares.length)
    return { error: 'La malla de la tienda no une ninguna transferencia con su recepción.' };
  const dia = diaDeLaSemana(fecha);
  const recepciona = usada.tienda.pares.map(recepcionaEn);
  return {
    error: recepciona.includes(dia)
      ? `Ninguna transferencia llega ese día: la malla cambia (${usada.nombre}) y la que tocaría sale con otra.`
      : `Los ${PLURAL[dia]} no recepciona según ${usada.nombre}: recepciona ${enumerar(recepciona)}.`,
  };
}

/** Si esa recepción cae en un inventario o un feriado de la tienda, cuál y a qué día pasaría (como en el reporte) */
export function bloqueoDeRecepcion(
  recepcion: string,
  codigo: string,
  m: MallasDeUnaTienda,
  bloqueos: BloqueoSt[],
): BloqueoDeRecepcion | null {
  const dias = [...new Set((m.mallaDeRecepcion(recepcion)?.tienda.pares ?? []).map(recepcionaEn))];
  const { fecha, ajuste } = aplicarBloqueos(
    recepcion,
    dias,
    bloqueos.filter((b) => b.codigo === codigo),
  );
  return ajuste ? { tipo: ajuste.tipo, desde: ajuste.desde, hasta: ajuste.hasta, pasaA: fecha } : null;
}
