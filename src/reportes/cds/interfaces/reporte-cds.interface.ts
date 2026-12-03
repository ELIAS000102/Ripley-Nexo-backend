// Respuestas de Ripley que comparten varios módulos
export type {
  CapacitiesResponse,
  CapacityByDay,
  OfficeRow,
  RipleyListResponse,
  ScheduleRow,
  ServiceRow,
} from '../../../ripley/interfaces/ripley.interface.js';

/**
 * Un centro de distribución, tal como lo configura la operación en el panel.
 *
 * No hay ninguno escrito en el código: viven en la tabla `reportes` (tipo
 * "cd"), por país. De aquí salen el reporte de los CDs y lo que la agente sabe
 * de cada uno: cómo se llama, qué jornadas tiene y entre cuáles puede mover
 * capacidad.
 */
export interface Cd {
  code: string;
  nombre: string;
  /**
   * Jornadas de picking que forman el reporte de este CD.
   *
   * Ripley devuelve más de las que la operación considera suyas —agendas de
   * prueba, restos de configuraciones viejas—, y sumarlas todas infla el
   * porcentaje de uso. Las demás no se consultan, y se informan en vez de
   * descartarse en silencio.
   */
  jornadas: string[];
  /** Otras formas de nombrarlo en el chat: "villa", "ves", "aldeas" */
  alias: string[];
  /** Entre estas jornadas la agente reasigna capacidad sin pedir autorización */
  libres: string[];
  /** Estas jornadas pueden reasignarse entre fechas distintas */
  cruzanFecha: string[];
}

/** El grano fino del reporte: un CD, una jornada, un día */
export interface RegistroReporte {
  cd: string;
  jornada: string;
  fecha: string; // YYYY-MM-DD
  asignado: number;
  utilizado: number;
  porcentaje: number; // utilizado / asignado, en entero
  activo: boolean; // el día está activo
  agendaActiva: boolean;
  sinDato: boolean; // la agenda no tiene ese día configurado
}

/** Una agenda que no se pudo consultar */
export interface FalloReporte {
  cd: string;
  jornada: string | null;
  agenda: string | null;
  error: string;
}

export interface ReporteCds {
  parametros: {
    pais: string;
    desde: string;
    dias: number;
    fechas: string[];
  };
  cds: Cd[];
  jornadas: { code: string }[];
  registros: RegistroReporte[];
  /** Por CD, las jornadas que tiene en Ripley y no forman su reporte: no se consultan */
  excluidas: Record<string, string[]>;
  cobertura: {
    agendas: number;
    exitosas: number;
    /** Agendas que existen pero no tienen capacidades creadas */
    vacias: number;
    fallidas: FalloReporte[];
  };
}

/**
 * Una petición a Ripley de una actualización del reporte, como en el ST: qué
 * se pidió, cómo salió y si fue con los ids guardados o hubo que buscarlos.
 *
 * - `agendas`: buscar el almacén y sus agendas de picking (solo cuando no hay
 *   ids guardados, o cambió el CD);
 * - `capacidad`: los días de una agenda.
 */
export interface PeticionCds {
  orden: number;
  /** Código del CD */
  cd: string;
  /** Su nombre en el reporte (el primer alias, o el nombre) */
  cdNombre: string;
  tipo: 'agendas' | 'capacidad';
  jornada: string | null;
  agenda: string | null;
  pedido: Record<string, string | number | null>;
  /** `sin_datos`: Ripley respondió sin días en el rango (o la agenda no tiene capacidades) */
  estado: 'ok' | 'sin_datos' | 'omitida' | 'error';
  mensaje: string | null;
  meta: { inicio: string; ms: number; ids: 'guardados' | 'consultados' | null } | null;
}

/** Una agenda de picking de un CD, ya resuelta: lo que hace falta para pedir sus días */
export interface AgendaIdsCd {
  jornada: string;
  /** El id de la capacidad de esta agenda en este almacén */
  scheduleId: string;
  nombre: string;
  activa: boolean;
}

/**
 * Los ids de Ripley de un CD. Se buscan una vez (el almacén, sus agendas y el
 * catálogo de servicios) y se guardan en `cds_ids`: las actualizaciones
 * siguientes piden directo los días de cada agenda. La `firma` es el código y
 * las jornadas configuradas: si cambian, se vuelven a buscar.
 */
export interface IdsCd {
  code: string;
  firma: string;
  warehouseId: string;
  agendas: AgendaIdsCd[];
  /** Las jornadas que tiene en Ripley y no forman su reporte */
  excluidas: string[];
  /** Agendas de sus jornadas sin capacidad en este almacén o sin servicio */
  sinCapacidad: { jornada: string | null; agenda: string }[];
  /** Todas las jornadas que tiene en Ripley (para elegirlas en la configuración) */
  todas: string[];
  consultadoEn: string;
}
