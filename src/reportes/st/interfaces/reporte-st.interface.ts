import type { Dia, ParMalla } from '../../../lead_time/matrices/interfaces/matriz.interface.js';

/** Las dos agendas que se cruzan por cada tienda */
export type Vista = 'recepcion' | 'transferencia';

/** Una punta de la transferencia, como se lee en pantalla */
export interface LadoSt {
  code: string | null;
  nombre: string;
}

/** La agenda de recepción de la tienda: la oficina es la propia tienda */
export interface AgendaRecepcionSt {
  scheduleId: string;
  /** El de su capacidad: con él se leen los días sin volver a resolver la agenda */
  capacityId: string;
  nombre: string;
  servicio: string | null;
}

/** La agenda de transferencia que llega a la tienda */
export interface AgendaTransferenciaSt extends AgendaRecepcionSt {
  origen: LadoSt | null;
  destino: LadoSt;
  /** Cómo se encontró en el panel: por la sucursal de stock o por el clúster de destino */
  buscadaPor: 'origen' | 'destino';
}

/** Una tienda del reporte, con sus dos agendas ya elegidas */
export interface TiendaSt {
  /** El código de la tienda: el de su oficina de recepción y el de la matriz base */
  codigo: string;
  nombre: string;
  recepcion: AgendaRecepcionSt;
  transferencia: AgendaTransferenciaSt;
  /** Las agendas de picking de la tienda (retiro en tienda y despacho), para el reporte como el Excel */
  pickingRt?: AgendaPickingSt | null;
  pickingDt?: AgendaPickingSt | null;
  /** Dónde está, para simular la entrega desde el CD (la fecha real) */
  lugar?: LugarSt | null;
  /** Desde cuántos días después de hoy se lee su recepción (manda sobre la del grupo) */
  recepcionDesde?: number | null;
}

/** Una agenda de picking: Ripley la lee por su `scheduleId` (el «ID_AGENDA» del Excel) */
export interface AgendaPickingSt {
  scheduleId: string;
  nombre: string;
  servicio: string | null;
}

/** La región y el distrito de una tienda, con sus ids, y el id de su oficina (el «courier» del simulador) */
export interface LugarSt {
  regionId: string;
  region: string;
  comunaId: string;
  comuna: string;
  oficinaId?: string | null;
}

/** El CD que abastece a las tiendas: su oficina (el almacén del simulador) y su agenda de picking */
export interface CdSt {
  id: string;
  codigo: string;
  nombre: string;
  picking: AgendaPickingSt;
}

/** Cómo se simula la fecha real: retiro en tienda (RT) de servicio ST, con este SKU */
export interface SimulacionSt {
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

export interface GrupoSt {
  nombre: string;
  tiendas: TiendaSt[];
  /** Desde cuántos días después de hoy se lee la recepción de sus tiendas (1 en RM, 2 en provincia) */
  recepcionDesde?: number | null;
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
  /** La malla con la que se cruza ese día */
  malla: string | null;
  recepcion: VinculoSt | null;
}

/** Un evento que la tienda tiene, con su vigencia en ella */
export interface EventoDeTienda {
  nombre: string;
  desde: string;
  hasta: string;
}

/**
 * Qué matriz usa el reporte:
 * - "auto": la de un evento en las recepciones de su vigencia en cada tienda (y las transferencias que llegan a ellas), y la base el resto;
 * - "valle" (o "regular"): la base siempre, aunque haya eventos;
 * - el nombre de un evento: ese evento todos los días en sus tiendas, y la base en las demás.
 */
export type ModoMalla = string;

/** Una agenda dentro del reporte: alineada con las fechas, `null` donde no hay día */
export interface AgendaReporte<D> {
  nombre: string;
  servicio: string | null;
  dias: (D | null)[];
  error?: string;
}

export interface TiendaReporte {
  codigo: string;
  nombre: string;
  /** La base; `null` si la tienda no está en la matriz base vigente */
  malla: MallaDeTienda | null;
  /** Los eventos en los que está la tienda, con su vigencia en ella */
  eventos: EventoDeTienda[];
  origen: LadoSt | null;
  destino: LadoSt;
  recepcion: AgendaReporte<DiaRecepcionSt>;
  transferencia: AgendaReporte<DiaTransferenciaSt>;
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

export interface ReporteSt {
  parametros: { pais: string; desde: string; semanas: number; fechas: string[] };
  malla: {
    cargada: boolean;
    /** Cómo se llama la matriz base en el país: "Valle" en CL, "Regular" en PE */
    base: string;
    /** El grupo de lead time cuyas matrices se cruzan, o null si el país no tiene */
    grupo: { id: string; nombre: string } | null;
    /** Los grupos de matrices del país, para poder elegir otro */
    grupos: Array<{ id: string; nombre: string }>;
    archivo?: string | null;
    cargadaEn?: string;
    aviso?: string;
    /** Con qué se calculó: "auto", "valle" o el nombre de un evento */
    modo: ModoMalla;
    /** Los eventos del país, para poder elegir uno */
    eventos: Array<{ nombre: string; cargadaEn: string; tiendas: number }>;
  };
  grupos: Array<{ nombre: string; tiendas: TiendaReporte[]; totales: TotalesSt }>;
  totales: TotalesSt;
  cobertura: {
    tiendas: number;
    fallidas: Array<{ codigo: string; agenda: Vista; error: string }>;
    /** La API corporativa dejó de responder y no se preguntó por el resto */
    caida: boolean;
  };
}

/* ───────── El reporte como el Excel (REPORTE CHILE) ───────── */

/** Una agenda en el reporte: sus días en las fechas de su tabla (null si no tiene ese día) */
export interface AgendaExcel {
  nombre: string;
  servicio: string | null;
  dias: (DiaSt | null)[];
  error?: string;
}

/**
 * Las fechas de una tienda: la teórica (el picking del CD más la matriz, corrida
 * si cae en un inventario o un feriado) y la real (la del simulador).
 */
export interface FechasTienda {
  /** Con qué matriz se calculó: la base o un evento */
  malla: string | null;
  etiqueta: string | null;
  transferencia: string | null;
  recepcionTeorica: string | null;
  /** Si la recepción cayó en un bloqueo y se corrió */
  ajuste: { tipo: BloqueoSt['tipo']; desde: string; hasta: string; original: string } | null;
  despachoTeorico: string | null;
  despachoReal: string | null;
  agendaReal: string | null;
  /** Real menos teórica, en días (positivo: la real llega después) */
  difReal: number | null;
  /** De hoy a la fecha real, en días */
  ltDias: number | null;
  /** Por qué falta alguna de las dos */
  avisoTeorica: string | null;
  avisoReal: string | null;
}

export interface TiendaExcel {
  codigo: string;
  nombre: string;
  pickingRt: AgendaExcel | null;
  pickingDt: AgendaExcel | null;
  recepcion: AgendaExcel;
  /** Desde qué día se leyó su recepción */
  recepcionDesde: string;
  fechas: FechasTienda;
}

export type TablaExcel = 'pickingRt' | 'pickingDt' | 'recepcion';
export type TotalesExcel = Record<TablaExcel, TotalDia[]>;

export interface ReporteStExcel {
  parametros: {
    pais: string;
    hoy: string;
    /** Las fechas de cada tabla: el picking desde hoy, la recepción desde el primer día que se lee */
    fechas: { picking: string[]; recepcion: string[]; cd: string[] };
  };
  malla: ReporteSt['malla'];
  /** El picking del CD, y el primer día con picking abierto desde hoy (de ahí sale la fecha teórica) */
  cd: { codigo: string; nombre: string; agenda: string; dias: (DiaSt | null)[]; pickingRef: string | null; error?: string } | null;
  grupos: Array<{ nombre: string; tiendas: TiendaExcel[]; totales: TotalesExcel }>;
  totales: TotalesExcel;
  /** Lo que falta configurar para que el reporte salga entero */
  pendiente: { pickingRt: number; pickingDt: number; lugar: number; cd: boolean };
  cobertura: {
    tiendas: number;
    fallidas: Array<{ codigo: string; agenda: TablaExcel | 'cd' | 'simulacion'; error: string }>;
    caida: boolean;
  };
}
