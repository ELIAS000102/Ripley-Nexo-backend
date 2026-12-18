/**
 * El G12: un tablero de Perú con la primera fecha disponible de cada flujo de
 * entrega y cuánto se lleva ocupado ese día.
 *
 * Se arma igual que un atajo, pero no es uno ni comparte nada con ellos:
 *
 *   la plantilla → sus componentes (los cuadros) → bloques por tipo → ítems
 *
 * Cada ítem dice a qué fila del cuadro pertenece y se escribe con códigos y
 * nombres —el operador 1111, el distrito Breña, la agenda "Agenda Picking RT"—,
 * nunca con identificadores internos de Ripley: si un operador cambia de
 * dirección, se cambia el distrito y nada más.
 */

/** Los cuadros de la plantilla. Cuáles hay y cómo se calcula cada uno lo fija el código */
export type ClaveComponente =
  | 'dd_lima'
  | 'sfs'
  | 'store_to_store'
  | 'pickup_lima'
  | 'pickup_provincia'
  | 'sts_lima'
  | 'sts_provincia'
  | 'dd_troncal'
  | 'dd_courier_bt'
  | 'picking_aldeas'
  | 'retiro_cercano'
  | 'se_express'
  | 'sg_lima'
  | 'sg_provincia';

/**
 * Qué hace un bloque:
 * - `simulacion`: la primera fecha de entrega que da el simulador;
 * - `picking`, `recepcion`, `despacho`: lo ocupado y lo asignado de una agenda;
 * - `capacidad`: un cupo escrito a mano por día de la semana, para lo que no
 *   tiene agenda en Ripley (Paquetería Lima, Big Ticket, Same Day…).
 */
export type TipoBloqueG12 = 'simulacion' | 'picking' | 'recepcion' | 'despacho' | 'capacidad';

/**
 * Cómo se calcula un cuadro:
 * - `simulada`: la fecha sale del simulador y la capacidad de ese día;
 * - `primer_dia`: la fecha es el primer día de la agenda activo y con cupo.
 */
export type RecetaG12 = 'simulada' | 'primer_dia';

export interface ItemG12 {
  /** La fila del cuadro a la que pertenece: el nombre que se ve en la plantilla */
  fila: string;
  nota?: string;
  /** Los campos de su tipo de bloque, por código o nombre */
  campos: Record<string, string | number>;
  /**
   * Solo en "Cupo a mano" (2026-12-13): el cupo de una fecha concreta
   * (YYYY-MM-DD), que manda sobre el de su día de la semana. Un incremento de un
   * día ya no se queda para la semana siguiente; las fechas pasadas se borran al
   * guardar.
   */
  ajustes?: Record<string, number>;
}

export interface BloqueG12 {
  tipo: TipoBloqueG12;
  nota?: string;
  /**
   * Solo en simulación: se simula primero un ítem y, si no da fecha, el resto
   * no se pide (quedan "omitidos"). Ahorra decenas de llamadas cuando un
   * servicio —RE— no está habilitado en ninguna tienda. Como la "muestra"
   * del Excel. En Site to store no se usa (2026-11-24): SE se simula según la
   * agenda de recepción de cada tienda (`simularSiAgenda`).
   */
  muestra?: boolean;
  items: ItemG12[];
}

export interface FilaG12 {
  nombre: string;
  /** Si es una fila de total: las filas que suma (Paquetería Lima Total) */
  suma?: string[];
  /**
   * Solo Despacho domicilio: los SUB_FLUJO del Oracle que suma esta fila. Sin
   * ellos, el nombre de la fila (como el SUMIFS del Excel). Uno que acaba en `*`
   * es un prefijo: "SD_RM*" suma todos los turnos del Same Day.
   */
  oracle?: string[];
  /**
   * Se pinta sombreada en la plantilla, como una fila de total (Big Ticket Lima,
   * 2026-11-15). Solo es presentación: no cambia ningún cálculo.
   */
  resaltada?: boolean;
}

export interface ComponenteG12 {
  clave: ClaveComponente;
  filas: FilaG12[];
  bloques: BloqueG12[];
  /**
   * Solo los cuadros con simulación: el grupo de Lead time (matrices o mallas)
   * con el que el apartado "Lead Time" compara sus fechas (2026-12-03). Se cruza
   * por el código del operador de cada fila. Sin él, el cuadro no se compara.
   * `null` al guardar = quitarlo; sin la clave = se queda el guardado.
   */
  grupoLeadtimeId?: string | null;
}

export interface ParteResumenG12 {
  componente: ClaveComponente;
  /** Una fila concreta; sin ella, el total del componente */
  fila?: string;
}

export interface LineaResumenG12 {
  nombre: string;
  partes: ParteResumenG12[];
}

export interface ConfiguracionG12 {
  componentes: ComponenteG12[];
  resumen: LineaResumenG12[];
  /** Solicitudes (RS_SOLICITUDES del Excel): qué agendas revisar, con qué umbral y en qué días. Falta en las de antes */
  solicitudes?: ConfiguracionSolicitudesG12;
}

// ───────────────────────── Solicitudes ─────────────────────────

/**
 * Solicitudes: los días de agenda que pasan su umbral de ocupación, para pedir
 * más capacidad (la hoja RS_SOLICITUDES del Excel, 2026-11-14). Revisa una
 * lista propia de agendas —no las de los cuadros del G12— sin las del CD.
 */
export type TipoSolicitudG12 = 'picking' | 'recepcion' | 'despacho';
export type ClusterG12 = 'LIMA' | 'PROVINCIA';

/**
 * Qué días se revisan de cada agenda, desde hoy: como los tramos del Excel
 * (picking desde hoy, recepción de Lima desde mañana, provincia desde pasado…).
 * Sin fecha mínima teórica (decisión del usuario): se revisan todos.
 */
export type VentanaSolicitudG12 =
  'picking' | 'recepcion_lima' | 'recepcion_lima_se' | 'recepcion_provincia' | 'recepcion_cronograma' | 'despacho';

export interface AgendaSolicitudG12 {
  tipo: TipoSolicitudG12;
  cluster: ClusterG12;
  /** La tienda u OPL como se ve en la lista: "Breña", "SFS Piura" */
  nombre: string;
  ventana: VentanaSolicitudG12;
  /** Como un ítem del G12 de su tipo: código, servicio, zona, agenda (por nombre, nunca ids) */
  campos: Record<string, string | number>;
}

export interface ConfiguracionSolicitudesG12 {
  /** Ocupación (utilizado / asignado, de 0 a 1) a partir de la cual —estrictamente por encima— se solicita */
  umbrales: Record<TipoSolicitudG12, number>;
  /** Días que se revisan: desde (días desde hoy) y cuántos */
  ventanas: Record<VentanaSolicitudG12, { desde: number; dias: number }>;
  agendas: AgendaSolicitudG12[];
}

export type RangoSolicitudG12 = '1. < 50%' | '2. 50-79%' | '3. 80-99%' | '4. 100%+' | 'SIN CAPACIDAD';

export interface DiaSolicitudG12 {
  fecha: string;
  utilizado: number;
  asignado: number;
  disponible: number;
  /** Utilizado sobre asignado, en %, entero; null sin capacidad */
  porcentaje: number | null;
  rango: RangoSolicitudG12;
  /** solicitar: pasa el umbral · ok · sin_capacidad: asignado 0 (no se solicita, se avisa) */
  estado: 'solicitar' | 'ok' | 'sin_capacidad';
}

/** Una agenda revisada: la de la lista, y los días de su ventana */
export interface FilaSolicitudG12 {
  tipo: TipoSolicitudG12;
  cluster: ClusterG12;
  nombre: string;
  /** El servicio (jornada) de la agenda: RT, SS, ST, SG, DT, S… */
  servicio: string | null;
  codigo: string;
  zona: string | null;
  /** La agenda de Ripley (su nombre) y su id, si se conoce */
  agenda: string | null;
  agendaId: string | null;
  dias: DiaSolicitudG12[];
  /** No se pudo leer: por qué */
  error: string | null;
  aviso?: string | null;
}

/** Lo último generado de Solicitudes de un país, el mismo para todos */
export interface SolicitudesG12 {
  pais: string;
  hoy: string;
  generado: string;
  usuarioEmail: string | null;
  actualizacionId: string | null;
  umbrales: Record<TipoSolicitudG12, number>;
  filas: FilaSolicitudG12[];
}

// ───────────────────────── Lo que se lee de Ripley ─────────────────────────

/** Un día de una agenda, ya normalizado */
export interface DiaG12 {
  fecha: string;
  activo: boolean;
  asignado: number;
  ocupado: number;
  disponible: number;
}

export interface AgendaLeidaG12 {
  agenda: string;
  servicio: string | null;
  zona?: string;
  dias: DiaG12[];
}

/** Cómo fue una petición a Ripley: cuándo, cuánto tardó y cuántas veces se intentó */
export interface MetaPeticionG12 {
  inicio: string;
  ms: number;
  intentos: number;
  /** Por qué falló cada intento que se repitió (429, API caída…) */
  reintentos: string[];
  /**
   * Las llamadas que salieron de verdad a Ripley para esta petición, reintentos
   * incluidos: una fila del Excel son varias (operador → zonas → agendas →
   * capacidad). 0 si todo salió de lo ya leído en la actualización. Falta en
   * las actualizaciones de antes de contarlas.
   */
  llamadas?: number;
  /**
   * Lo que esperó a que se abriera la ventana del cupo de Ripley (110 llamadas
   * cada 60 s por token). Va dentro de \`ms\`. Falta en las de antes de medirlo.
   */
  esperaMs?: number;
  /**
   * De dónde salieron los ids de Ripley con los que se pidió (2026-11-14):
   * 'guardados' (de g12_ids, sin buscarlos), 'consultados' (ítem nuevo o
   * cambiado: se buscaron y se guardaron) o 'reconsultados' (Ripley dijo que
   * un id guardado ya no existía). Falta en las de antes.
   */
  ids?: OrigenIdsG12;
}

export type OrigenIdsG12 = 'guardados' | 'consultados' | 'reconsultados';

/** Todo lo que devolvió el simulador, por servicio: lo que el Excel volcaba en sus hojas DC, STS, RT… */
export interface RespuestaSimulacionG12 {
  servicios: Array<{
    servicio: string;
    agenda: string | null;
    zona: string | null;
    opciones: Array<{
      fecha: string | null;
      horaCorte: string | null;
      almacen: string | null;
      operador: string | null;
      tamano: string | null;
    }>;
  }>;
  errores: string[];
  mensaje: string | null;
}

/** Una regla del cálculo de Ripley, con los días que suma a la entrega (como en el apartado Simulación) */
export interface PasoSimulacionG12 {
  /** El nodo: "warehouse" (sucursal de stock) o "courier" (operador logístico) */
  tipo: string;
  funcion: string;
  activo: boolean;
  /** La fecha que arrastra la regla, tal como la manda Ripley */
  fecha: string;
  diasAgregados: number;
  /** La entrega parcial después de la regla, YYYY-MM-DD */
  fechaParcial: string;
}

/** Un tramo del recorrido físico del pedido: de qué nodo a cuál, y cuándo cada cosa */
export interface TramoRecorridoG12 {
  secuencia: number | null;
  origen: string | null;
  origenNombre: string | null;
  destino: string | null;
  destinoNombre: string | null;
  planificacionPicking: string | null;
  picking: string | null;
  transferenciaOpl: string | null;
  transferencia: string | null;
  recepcion: string | null;
  despacho: string | null;
}

/**
 * Por qué sale esa fecha: de la venta a la entrega, la opción del simulador que
 * da la fecha de la fila. Solo de esa opción, no de todas: son ~160 simulaciones
 * por actualización y el resto no se mira.
 */
export interface TrazaSimulacionG12 {
  fechaVenta: string | null;
  fechaEntrega: string | null;
  horaCorte: string | null;
  almacen: string | null;
  operador: string | null;
  tamano: string | null;
  bultos: number | null;
  /** La suma de los días que agregan los pasos: de la venta a la entrega */
  diasTotales: number;
  pasos: PasoSimulacionG12[];
  recorrido: TramoRecorridoG12[];
}

/** Lo que devolvió un ítem de simulación */
export interface SimulacionG12 {
  servicio: string;
  /** Primera fecha de entrega, YYYY-MM-DD; null si Ripley no dio ninguna */
  fecha: string | null;
  /** Lo que se mandó, por nombre, para enseñarlo en el detalle */
  pedido: Record<string, string | number | null>;
  agenda?: string | null;
  zona?: string | null;
  /** Por qué no hay fecha, si Ripley lo dijo */
  mensaje?: string | null;
  /** La simulación no se pudo hacer: el operador no existe, la API falló… */
  error?: string | null;
  /** No se pidió: la muestra del bloque no dio fecha, o (Site to store SE) su agenda está cerrada o sin cupo hoy */
  omitida?: boolean;
  meta?: MetaPeticionG12;
  /** De la venta a la entrega, la opción que da la fecha: los pasos del cálculo y el recorrido. Falta en las de antes */
  traza?: TrazaSimulacionG12 | null;
  /** Todo lo que devolvió Ripley; solo va en el registro de peticiones, no en las filas */
  respuesta?: RespuestaSimulacionG12 | null;
  /** De paso, hasta el registro: de dónde salieron sus ids (va a meta.ids) */
  origenIds?: OrigenIdsG12;
}

/** Lo que devolvió un ítem de agenda (picking, recepción o despacho) */
export interface AgendaG12 {
  tipo: 'picking' | 'recepcion' | 'despacho';
  pedido: Record<string, string | number | null>;
  agendas: AgendaLeidaG12[];
  error?: string | null;
  /** Se encontró, pero no como se pidió (la zona del Excel no existe y el operador tiene una sola) */
  aviso?: string | null;
  meta?: MetaPeticionG12;
  /** De paso, hasta el registro: de dónde salieron sus ids (va a meta.ids) */
  origenIds?: OrigenIdsG12;
}

/** Una petición del G12 a Ripley, para el registro: qué se pidió, qué volvió y cómo fue */
export interface PeticionG12 {
  /** El cuadro, o 'solicitudes' para las de Solicitudes */
  componente: ClaveComponente | 'solicitudes';
  cuadro: string;
  fila: string;
  /** El número del bloque en el cuadro, desde 1 */
  bloque: number;
  tipo: TipoBloqueG12;
  pedido: Record<string, string | number | null>;
  /** ok: con fecha o con agenda · sin_fecha: Ripley respondió sin fecha · omitida: por la muestra · error */
  estado: 'ok' | 'sin_fecha' | 'omitida' | 'error';
  mensaje: string | null;
  meta: MetaPeticionG12 | null;
  /** Lo que volvió: la respuesta del simulador o las agendas con sus días */
  datos: RespuestaSimulacionG12 | AgendaLeidaG12[] | null;
}

/** Lo que alimenta una fila, ya leído */
export interface EntradasFilaG12 {
  simulaciones: SimulacionG12[];
  agendas: AgendaG12[];
  /** Los cupos a mano: por día de la semana, de lunes (0) a domingo (6), y los de una fecha concreta */
  fijas: Array<{ semana: Array<number | null>; ajustes: Record<string, number> }>;
}

// ───────────────────────── El reporte ─────────────────────────

export type EstadoFilaG12 = 'ok' | 'off' | 'apagado' | 'error' | 'sin_configurar';

export interface DetalleAgendaG12 {
  tipo: string;
  pedido: Record<string, string | number | null>;
  agenda: string | null;
  servicio: string | null;
  zona?: string | null;
  /** El día que se miró */
  dia: string | null;
  asignado: number | null;
  ocupado: number | null;
  activo: boolean | null;
  aviso?: string | null;
}

export interface FilaReporteG12 {
  nombre: string;
  /** Una fila que suma otras (Paquetería Lima Total) */
  esTotal: boolean;
  /** El servicio con el que salió la fecha: RT o RE, ST o SE */
  flujo: string | null;
  fecha: string | null;
  leadTime: { dias: number; etiqueta: string } | null;
  /** null: no hay de dónde sacarlo (las unidades de DD Lima vienen del Oracle) */
  unidades: number | null;
  /** DD Lima: los SUB_FLUJO del Oracle que sumó esta fila (los que encajan con su configuración, de cualquier día) */
  subFlujosOracle?: string[];
  /**
   * DD Lima: las unidades de cada SUB_FLUJO en la fecha de la fila (2026-12-11).
   * En el Big Ticket Lima, sus seis sucursales siempre ("Big Ticket Lima 1401"…),
   * aunque no tengan unidades; suman las unidades de la fila.
   */
  desgloseOracle?: Array<{ subFlujo: string; unidades: number }>;
  /**
   * Solo las filas de cupo a mano (2026-12-14): el cupo de cada día desde hoy
   * (14 días), con sus ajustes por fecha. El panel lo cruza con el consumo del
   * Oracle de esos días; el monitoreo sigue mirando solo `fecha`.
   */
  cuposPorFecha?: Record<string, number>;
  capacidad: number | null;
  /** Utilizado sobre asignado, en entero; null sin capacidad */
  porcentaje: number | null;
  estado: EstadoFilaG12;
  detalle: {
    simulaciones: SimulacionG12[];
    agendas: DetalleAgendaG12[];
    capacidadFija: number | null;
    avisos: string[];
  };
}

export interface TotalG12 {
  unidades: number | null;
  capacidad: number;
  porcentaje: number | null;
}

export interface ComponenteReporteG12 {
  clave: ClaveComponente;
  titulo: string;
  receta: RecetaG12;
  filas: FilaReporteG12[];
  total: TotalG12;
}

export interface GrupoReporteG12 {
  clave: string;
  titulo: string;
  componentes: ClaveComponente[];
  /** Pickup y Site to Store: Lima + Provincia */
  total: TotalG12 | null;
}

export interface LineaResumenReporteG12 extends TotalG12 {
  nombre: string;
  /** Alguna parte no tiene unidades todavía (el Oracle de DD Lima) */
  incompleta: boolean;
}

/** Un cuadro tal como está guardado para todos: cuándo y quién lo generó, y sus peticiones */
export interface CuadroReporteG12 {
  clave: ClaveComponente;
  /** El día (del país) en que se generó */
  hoy: string;
  generado: string;
  usuarioEmail: string | null;
  actualizacionId: string | null;
  componente: ComponenteReporteG12;
  /** Vacías en el reporte ligero: se piden aparte (GET cuadros/:clave), solo para "Datos" */
  peticiones: PeticionG12[];
  /** Cuántas peticiones tuvo y cuántas con error (también en el ligero) */
  totalPeticiones?: number;
  errores?: number;
}

export interface ReporteG12 {
  /** La de lo guardado (la misma que da /estado): si no cambia, no hace falta volver a pedirlo */
  version: string;
  /** `generado`: el más reciente de sus cuadros (null si no hay ninguno) */
  parametros: { pais: string; hoy: string; generado: string | null };
  /** Los cuadros guardados, el mismo para todos; los que faltan no están */
  cuadros: CuadroReporteG12[];
  /** La última carga de unidades del Oracle (DD Lima), o null si nunca se cargó */
  oracle: {
    cargadoEn: string;
    filas: number;
    desde: string | null;
    hasta: string | null;
    origen: string;
    usuarioEmail?: string | null;
    consultadoEn?: string | null;
  } | null;
  /** Los consumos de esa carga, tal como los devolvió la consulta: los enseña "Datos" en Despacho domicilio */
  consumos: Array<{ fecha: string; zona?: string; subFlujo: string; unidades: number }>;
  /** Las filas de cada cuadro según la configuración: las de los que faltan se pintan en espera */
  filas: Record<string, string[]>;
  /** Las filas que la configuración pide resaltar, por cuadro (se leen al armar el reporte: no hace falta volver a Ripley) */
  resaltadas: Record<string, string[]>;
  /** El monitoreo de capacidad de DD Lima (null: no se pudo leer, o falta su SQL) */
  monitoreo: MonitoreoG12 | null;
  /** Cada petición a Ripley de este reporte */
  peticiones: PeticionG12[];
  grupos: GrupoReporteG12[];
  componentes: ComponenteReporteG12[];
  resumen: { fecha: string; lineas: LineaResumenReporteG12[]; total: LineaResumenReporteG12 };
  cobertura: {
    simulaciones: { total: number; conFecha: number; omitidas: number; fallidas: number };
    agendas: { total: number; fallidas: number };
    /** Peticiones que hubo que repetir (429, API caída) */
    reintentadas: number;
  };
  avisos: string[];
}

/** Qué tan cerca del límite está un módulo de DD Lima (umbrales por defecto 90, 95 y 100 %) */
export type NivelMonitorG12 = 'normal' | 'vigilancia' | 'critico' | 'lleno';

/** Un módulo de DD Lima medido: su capacidad para su fecha y lo que lleva */
export interface FilaMonitorG12 {
  fila: string;
  fecha: string | null;
  capacidad: number | null;
  unidades: number | null;
  porcentaje: number | null;
  nivel: NivelMonitorG12;
}

/** Una alerta: un módulo y una fecha mientras estuvo sobre el umbral */
export interface AlertaG12 {
  id: string;
  fila: string;
  fecha: string;
  nivel: Exclude<NivelMonitorG12, 'normal'>;
  nivelMaximo: Exclude<NivelMonitorG12, 'normal'>;
  porcentaje: number;
  porcentajeMaximo: number;
  unidades: number | null;
  capacidad: number | null;
  abiertaEn: string;
  actualizadaEn: string;
  /** null: sigue abierta */
  cerradaEn: string | null;
  /** 'bajo', 'fecha' o 'sin_fila' */
  motivoCierre: string | null;
}

/**
 * El monitoreo de capacidad de DD Lima: mientras algún módulo esté sobre el
 * umbral, los Excel de carga suben unidades solos cada pocos minutos.
 */
export interface MonitoreoG12 {
  vigilando: boolean;
  vigilandoDesde: string | null;
  /** El peor nivel de las alertas abiertas */
  nivel: NivelMonitorG12;
  /** La última medición (cada subida de unidades) */
  medidoEn: string | null;
  /** El día del cuadro DD Lima del que salen las capacidades, y cuándo se publicaron (null: no hay) */
  hoy: string | null;
  capacidadesEn: string | null;
  ajustes: {
    umbralVigilancia: number;
    umbralCritico: number;
    umbralLleno: number;
    umbralSalida: number;
    cadaVigilandoS: number;
    cadaBaseS: number;
    horarioDesde: string;
    horarioHasta: string;
  };
  filas: FilaMonitorG12[];
  /** Las de hoy: abiertas, o cerradas hoy */
  alertas: AlertaG12[];
}

// ───────────────────────── Lead Time: simulación contra la teoría ─────────────────────────

/**
 * Cómo sale la fecha del simulador frente a la teórica de la matriz o malla
 * vinculada (la hoja COMPARACION_TEORICA del Excel):
 * ok, la misma · atraso, después · adelanto, antes · sin_fecha, el simulador no
 * dio fecha · sin_teorica, el código no está en el grupo o no da fechas.
 */
export type EstadoLeadTimeG12 = 'ok' | 'atraso' | 'adelanto' | 'sin_fecha' | 'sin_teorica';

/** Una etapa de la fila: la fecha teórica y la del recorrido del simulador */
export interface EtapaLeadTimeG12 {
  /** venta, picking, transferencia, recepcion, despacho (matrices); transito, recojo (mallas) */
  etapa: string;
  teorica: string | null;
  simulada: string | null;
  /** Días de la teórica a la del simulador; null si falta alguna */
  desfase: number | null;
}

/** Una fila de un cuadro, comparada */
export interface FilaLeadTimeG12 {
  fila: string;
  /** El servicio con el que salió la fecha de la fila (RT, RE, ST, SE, S…) */
  flujo: string | null;
  /** El código con el que se buscó en el grupo: el operador de la simulación */
  codigo: string | null;
  /** Cómo se llama en la matriz o malla, y el código que encajó ("4014/S" en una malla) */
  nombre: string | null;
  codigoLeadtime: string | null;
  /** La hora de corte con la que se cuenta el día de venta (HH:MM): la puesta a mano o la del simulador */
  corte: string | null;
  /** De dónde sale: la configuración de Lead time (de la fila o del cuadro) o el simulador */
  corteOrigen: 'fila' | 'cuadro' | 'simulador' | null;
  /** La hora de corte de la opción del simulador, aunque mande otra */
  corteSimulador: string | null;
  /** El instante de la venta que simuló Ripley */
  ventaEn: string | null;
  /** El día de venta con el que se calcula la teórica: el de la venta o, pasado el corte, el siguiente */
  venta: string;
  teorica: string | null;
  simulada: string | null;
  /** Días de la teórica a la del simulador: positivo, atraso; negativo, adelanto */
  desfase: number | null;
  estado: EstadoLeadTimeG12;
  /** Con qué se calculó la teórica: la base o el evento */
  usada: string | null;
  /** Por qué no hay teórica */
  motivo: string | null;
  etapas: EtapaLeadTimeG12[];
}

export interface CuadroLeadTimeG12 {
  clave: ClaveComponente;
  titulo: string;
  /** El grupo vinculado; null si el cuadro no tiene ninguno */
  grupo: { id: string; nombre: string; tipo: 'matriz' | 'malla' } | null;
  /** Cuándo se generó el cuadro (sus simulaciones); null si todavía no */
  hoy: string | null;
  generado: string | null;
  conteo: Record<EstadoLeadTimeG12, number>;
  filas: FilaLeadTimeG12[];
  /** Algo que impide comparar: el grupo ya no existe, el cuadro no se ha generado… */
  aviso: string | null;
}

/**
 * La configuración propia del apartado Lead Time (2026-12-18): la hora de corte
 * con la que se cuenta el día de venta, por cuadro (todas sus filas) o por fila
 * (manda sobre la del cuadro). Sin ninguna, la del simulador.
 */
export interface CorteLeadTimeCuadroG12 {
  clave: ClaveComponente;
  /** HH:MM para todas las filas del cuadro; null, la del simulador */
  corte: string | null;
  /** Las filas con su propia hora de corte */
  filas: Array<{ fila: string; corte: string }>;
}

export interface ConfiguracionLeadTimeG12 {
  cuadros: CorteLeadTimeCuadroG12[];
}

/** El apartado Lead Time del G12: se calcula al pedirlo, con lo guardado, sin ir a Ripley */
export interface LeadTimeG12 {
  pais: string;
  hoy: string;
  calculado: string;
  /** Solo los cuadros con simulación, en el orden de la plantilla */
  cuadros: CuadroLeadTimeG12[];
}
