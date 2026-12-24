import type { Dia, ParMalla } from '../../../lead_time/matrices/interfaces/matriz.interface.js';

/** Las dos agendas que se cruzan por cada tienda */
export type Vista = 'recepcion' | 'transferencia';
/** Los dos pickings, que van aparte de las tiendas del ST */
export type TablaPickingSt = 'pickingRt' | 'pickingDt';
/** Las cuatro agendas que se leen: las dos que se cruzan con la malla y los dos pickings */
export type TablaSt = Vista | TablaPickingSt;

/* ───────── La configuración (como el G12: con códigos y nombres, los ids aparte) ───────── */

/**
 * Una tienda del reporte, escrita como se edita: con su código y los nombres
 * de sus agendas. Los ids de Ripley salen de `st_ids` (se consultan una vez).
 */
export interface TiendaCfgSt {
  codigo: string;
  nombre: string;
  /** El nombre de la agenda de recepción de la oficina de la tienda */
  agendaRecepcion: string;
  /** El código de la sucursal de stock de la que sale la transferencia (10095) */
  origen: string;
  /** El nombre de la agenda de transferencia que llega a la tienda ("": no se lee) */
  agendaTransferencia: string;
  /**
   * Dónde está, para el simulador: los nombres de Ripley ("" si falta). El
   * distrito puede ser su código (el IDENTIFIER del Excel, "08314"): entonces
   * no hace falta la región.
   */
  region: string;
  provincia: string;
  distrito: string;
}

export interface GrupoCfgSt {
  nombre: string;
  /** Su propio grupo de Lead time (Lima y provincia, en Perú). Sin él, el general */
  grupoLeadtimeId?: string | null;
  tiendas: TiendaCfgSt[];
}

/**
 * Una tienda de un picking (RT o DT). Los pickings van aparte de las tiendas
 * del ST: cada uno con su lista, agrupada por la columna «grupo».
 */
export interface TiendaPickingSt {
  grupo: string;
  codigo: string;
  nombre: string;
  /** El nombre de su agenda de picking en Ripley (suele ser el de la tienda) */
  agenda: string;
}

/** Con qué se simula la fecha real: retiro en tienda (RT), servicio ST, desde el almacén */
export interface SimulacionCfgSt {
  almacen: string;
  sku: string;
  metodo: string;
  servicio: string;
  canal: string;
}

/** Un día que la tienda no recepciona: un inventario o un feriado (las dos fechas incluidas) */
export interface BloqueoSt {
  codigo: string;
  tipo: 'inventario' | 'feriado';
  desde: string;
  hasta: string;
  nota?: string | null;
}

/**
 * La configuración: qué se lee. Cuántas semanas (ST) y cuántos días (RT y DT)
 * se piden se elige en el panel al actualizar, y todo se lee desde hoy.
 */
export interface ConfiguracionSt {
  version: 4;
  /**
   * El grupo de Lead time (de matrices) que da la malla y la fecha teórica de
   * todas las tiendas, salvo las de un grupo que tenga el suyo
   */
  grupoLeadtimeId: string | null;
  /**
   * La hora de corte del ST (HH:MM, en la hora del país): pasada, la fecha
   * teórica se calcula para una venta de mañana. Sin ella, de hoy.
   */
  horaCorte?: string | null;
  simulacion: SimulacionCfgSt | null;
  bloqueos: BloqueoSt[];
  /** Las tiendas del ST: su recepción, su transferencia y su simulación */
  grupos: GrupoCfgSt[];
  /** Los pickings de retiro en tienda y de despacho, cada uno con sus tiendas */
  pickingRt: TiendaPickingSt[];
  pickingDt: TiendaPickingSt[];
}

/* ───────── Los ids de Ripley guardados (st_ids) ───────── */

export type TipoIdsSt = 'recepcion' | 'transferencia' | 'picking' | 'simulacion';

export interface IdsAgendaSt {
  scheduleId: string;
  capacityId: string;
  nombre: string;
  servicio: string | null;
  origen?: LadoSt | null;
  destino?: LadoSt | null;
}
export interface IdsSimulacionSt {
  regionId: string;
  region: string;
  comunaId: string;
  comuna: string;
  oficina: { id: string; code: string };
  almacen: { id: string; code: string };
}

/* ───────── El reporte ───────── */

/** Una punta de la transferencia, como se lee en pantalla */
export interface LadoSt {
  code: string | null;
  nombre: string;
}

/** Lo que dice la matriz base de una tienda */
export interface MallaDeTienda {
  tienda: string;
  desfase: number;
  /** Los días que transfiere con recepción: los que valen */
  transfiere: Dia[];
  pares: ParMalla[];
  /** Etiquetas de transferencia sin pareja, que se ignoran */
  ignoradas: string[];
}

/** Un día de una agenda, como se enseña */
export interface DiaSt {
  fecha: string;
  activa: boolean;
  asignado: number;
  utilizado: number;
  /** Asignado menos utilizado: negativo si se pasó */
  disponible: number;
  /** Utilizado sobre asignado; sin asignado no hay porcentaje */
  porcentaje: number | null;
}

/** El día de la otra agenda al que lleva la malla */
export interface VinculoSt {
  fecha: string;
  etiqueta: string;
  /** Con qué matriz se unió: la base ("Valle" en CL, "Regular" en PE) o el nombre del evento */
  malla: string;
  /** `null` si la agenda no tiene ese día */
  dia: DiaSt | null;
}

/** Un día de recepción con las transferencias que lo alimentan */
export interface DiaRecepcionSt extends DiaSt {
  /** La matriz que toca a la tienda ese día: la base, un evento, o null sin ninguna */
  malla: string | null;
  transferencias: VinculoSt[];
}

/** Un día de transferencia con la recepción que le toca */
export interface DiaTransferenciaSt extends DiaSt {
  malla: string | null;
  recepcion: VinculoSt | null;
}

/** Un evento que la tienda tiene, con su vigencia en ella */
export interface EventoDeTienda {
  nombre: string;
  desde: string;
  hasta: string;
}

/** "auto", "valle" (o "regular") o el nombre de un evento */
export type ModoMalla = string;

/** Una agenda dentro del reporte: alineada con las fechas, `null` donde no hay día */
export interface AgendaReporte<D> {
  nombre: string;
  servicio: string | null;
  dias: (D | null)[];
  error?: string;
}

/**
 * Las fechas de una tienda: la teórica (la de Lead time para una venta de hoy,
 * corrida si la recepción cae en un inventario o un feriado) y la real (la del
 * simulador). Y cuánto se separan.
 */
export interface FechasTienda {
  /** Con qué matriz la calculó Lead time: la base o un evento */
  malla: string | null;
  transferencia: string | null;
  recepcionTeorica: string | null;
  ajuste: { tipo: BloqueoSt['tipo']; desde: string; hasta: string; original: string } | null;
  despachoTeorico: string | null;
  despachoReal: string | null;
  agendaReal: string | null;
  /** Real menos teórica, en días (positivo: la real llega después) */
  difReal: number | null;
  /** De hoy a la real, en días */
  ltDias: number | null;
  avisoTeorica: string | null;
  avisoReal: string | null;
}

export interface TiendaReporte {
  codigo: string;
  nombre: string;
  /** La base; `null` si la tienda no está en la matriz base vigente */
  malla: MallaDeTienda | null;
  eventos: EventoDeTienda[];
  origen: LadoSt | null;
  destino: LadoSt;
  recepcion: AgendaReporte<DiaRecepcionSt>;
  /** Sin agenda de transferencia configurada sale con el nombre vacío y sin días */
  transferencia: AgendaReporte<DiaTransferenciaSt>;
  fechas: FechasTienda;
}

/** La suma de un día, contando solo los días abiertos */
export interface TotalDia {
  fecha: string;
  asignado: number;
  utilizado: number;
  disponible: number;
  porcentaje: number | null;
  /** Tiendas con ese día abierto */
  abiertas: number;
}

export type TotalesSt = Record<Vista, TotalDia[]>;

/** Un picking en el reporte: sus tiendas por grupo, con los totales de cada grupo y el general */
export interface PickingReporteSt {
  grupos: Array<{
    nombre: string;
    tiendas: Array<{ codigo: string; nombre: string; agenda: AgendaReporte<DiaSt> }>;
    totales: TotalDia[];
  }>;
  totales: TotalDia[];
}

/**
 * Los pickings RT y DT, aparte de las tiendas del ST y con sus propias fechas:
 * se pueden actualizar solos, y piden días (no semanas) desde hoy.
 */
export interface PickingsSt {
  hoy: string;
  dias: number;
  fechas: string[];
  generado: string;
  pickingRt: PickingReporteSt;
  pickingDt: PickingReporteSt;
}

/** Qué se actualiza: todo, solo las tiendas del ST, o solo los pickings RT y DT */
export type AlcanceSt = 'todo' | 'st' | 'picking';

export interface InfoMallaSt {
  cargada: boolean;
  /** Cómo se llama la base en el país: "Valle" en CL, "Regular" en PE */
  base: string;
  /** El grupo de Lead time vinculado, o null. Con varios, el del primer grupo de tiendas */
  grupo: { id: string; nombre: string } | null;
  /** Solo si los grupos de tiendas usan varios: cada uno, y de qué grupos de tiendas es */
  grupos?: Array<{ id: string; nombre: string; de: string[] }>;
  archivo?: string | null;
  cargadaEn?: string;
  aviso?: string;
  eventos: Array<{ nombre: string; cargadaEn: string; tiendas: number }>;
}

export interface ReporteSt {
  /** Las tiendas del ST: desde hoy, tantas semanas como se pidieron al actualizar */
  parametros: {
    pais: string;
    hoy: string;
    semanas: number;
    fechas: string[];
    generado?: string;
    /** El día de venta de la fecha teórica: hoy, o mañana si se pasó la hora de corte */
    venta?: string;
    horaCorte?: string | null;
  };
  /** Cuándo se guardó (la versión que ven los paneles), sea cual sea la parte que se actualizó */
  generado: string;
  /**
   * El último cambio de días de RT o DT hecho desde el reporte, después de la
   * última actualización (que lo borra: lee lo que hay en Ripley).
   */
  editado?: { en: string; por: string | null; tabla: TablaPickingSt; dias: number } | null;
  usuarioEmail: string | null;
  actualizacionId: string | null;
  malla: InfoMallaSt;
  grupos: Array<{ nombre: string; tiendas: TiendaReporte[]; totales: TotalesSt }>;
  totales: TotalesSt;
  /** Los pickings, aparte de las tiendas del ST; null en un reporte de antes que no los traía así */
  picking: PickingsSt | null;
  cobertura: {
    tiendas: number;
    fallidas: Array<{ codigo: string; agenda: TablaSt | 'simulacion' | 'leadtime' | 'ids'; error: string }>;
    /** La API corporativa dejó de responder y no se preguntó por el resto */
    caida: boolean;
    /** Cuántas tiendas usaron ids guardados y cuántas se consultaron */
    idsGuardados: number;
    idsConsultados: number;
  };
}

/* ───────── Las peticiones de una actualización (la pestaña Solicitudes) ───────── */

/** Qué se le pidió a Ripley por una tienda: una de sus agendas, o la simulación */
export type TipoPeticionSt = TablaSt | 'simulacion';

/**
 * Una petición a Ripley de una actualización: qué se pidió, cómo salió y si
 * se pidió con los ids guardados o hubo que buscarlos.
 */
export interface PeticionSt {
  orden: number;
  grupo: string;
  codigo: string;
  tienda: string;
  tipo: TipoPeticionSt;
  pedido: Record<string, string | number | null>;
  /** `sin_datos`: Ripley respondió sin días (o sin fecha); `omitida`: no se pidió */
  estado: 'ok' | 'sin_datos' | 'omitida' | 'error';
  mensaje: string | null;
  meta: { inicio: string; ms: number; ids: 'guardados' | 'consultados' | null } | null;
}

/** Un paso del avance: un grupo de tiendas, y cuántas lleva */
export interface PasoSt {
  clave: string;
  titulo: string;
  total: number;
  hechas: number;
  errores: number;
}

/** Los ids de una agenda elegida en el editor de la configuración: se guardan sin consultarla */
export interface IdsElegidosSt {
  codigo: string;
  tabla: TablaSt;
  ids: IdsAgendaSt;
}
