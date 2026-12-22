/**
 * Formas que devuelve el backend al agente de IA.
 *
 * Todas siguen el mismo criterio: **el modelo paga por token**, así que aquí se
 * devuelve lo mínimo que hace falta para responder, ya resuelto. Nada de
 * identificadores internos, nada de campos que el modelo no vaya a leer, y la
 * aritmética hecha —un modelo de lenguaje se equivoca calculando porcentajes—.
 */

/**
 * La cabecera que acompaña a toda respuesta del agente: **solo el país**, que
 * confirma cuál se usó cuando no se indicó ninguno.
 */
export interface ContextoAgente {
  pais: string;
}

// ───────────────────────── Capacidad ─────────────────────────

/**
 * Un día de capacidad, ya normalizado.
 *
 * Picking y despacho devuelven formas distintas (fechas ISO contra DD-MM-YYYY,
 * asignado numérico contra texto); aquí se unifican. `disponible` y `uso` se
 * calculan en el backend a propósito.
 */
export interface DiaCapacidad {
  fecha: string;
  activo: boolean;
  asignado: number;
  ocupado: number;
  disponible: number;
  /** Porcentaje de ocupación, entero */
  uso: number;
}

/** Una agenda con sus días */
export interface AgendaCapacidad {
  agenda: string;
  /** Tipo de servicio en picking; lista de servicios en despacho */
  servicio: string | null;
  /** Solo en despacho */
  zona?: string;
  unidad: string | null;
  dias: DiaCapacidad[];
  /**
   * El primer día de la ventana con la agenda activa y cupo libre, o null si
   * no hay ninguno. Calculado en el backend: es una cuenta, no un juicio.
   */
  primerDiaDisponible?: string | null;
  /**
   * Los ids de Ripley de la agenda, solo si se piden (`consultar(dto, { conIds: true })`):
   * el G12 los guarda para leer sus capacidades directamente la próxima vez.
   */
  ids?: { agendaId: string; capacidadId?: string | null; zonaId?: string | null };
}

/**
 * Una agenda ya resuelta, con sus ids de Ripley: con ella se leen sus días
 * directamente (los atajos la guardan tras su primera consulta; el G12 tiene la
 * suya, con los mismos campos).
 */
export interface AgendaConIds {
  /** scheduleId (picking y recepción) o mainScheduleId (despacho) */
  id: string;
  /** Recepción: el id de su capacidad, con el que se leen los días */
  capacidadId?: string | null;
  nombre: string;
  servicio: string | null;
  zona?: string | null;
  zonaId?: string | null;
  unidad?: string | null;
}

/**
 * Un almacén u operador con sus agendas.
 *
 * Anidado, igual que la consulta de tipos de servicio: es la forma que el
 * prompt ya sabe presentar —una tabla por grupo, nunca una tabla gigante
 * mezclándolos— y evita repetir el código de la oficina en cada fila.
 */
export interface OficinaCapacidad {
  /** El código, y entre paréntesis el alias si se preguntó por él */
  oficina: string;
  agendas: AgendaCapacidad[];
  /** Por qué esta oficina no se pudo consultar, cuando las demás sí */
  error?: string;
  /** Solo con `conIds`: a alguna agenda no se le pudieron leer los días (sus ids no se guardan) */
  incompleta?: boolean;
}

export interface CapacidadRespuesta {
  tipo: 'picking' | 'despacho' | 'recepcion';
  pais: string;
  /**
   * Un elemento por código pedido. Viene siempre, aunque se haya pedido uno
   * solo: dos formas que interpretar según cuántos vinieran es una de más.
   */
  oficinas: OficinaCapacidad[];
  desde: string;
  /** Agendas que no se pudieron consultar, para que el agente no invente */
  sinDatos: string[];
}

// ───────────────────────── Capacidad de transferencia ─────────────────────────

/** Una agenda de transferencia con sus días: la de un origen hacia un destino */
export interface AgendaTransferenciaCapacidad extends AgendaCapacidad {
  /** El clúster de destino, con el código de su almacén delante: "20021 - Chorrillos" */
  destino: string;
}

/**
 * Las agendas que salen de una sucursal de stock.
 *
 * La clave es `origen` y no `oficina` a propósito: lo que se encadena a otro
 * paso son los DESTINOS ("las sucursales de la SE con su capacidad de
 * transferencia"), y el origen no se pasa.
 */
export interface OrigenCapacidad {
  origen: string;
  agendas: AgendaTransferenciaCapacidad[];
  error?: string;
}

export interface CapacidadTransferenciaRespuesta {
  pais: string;
  desde: string;
  origenes: OrigenCapacidad[];
  sinDatos: string[];
}

// ───────────────────────── Reporte de CDs ─────────────────────────

/**
 * El reporte es lo que más contexto consumía: una fila suelta por cada
 * combinación de CD, jornada y fecha, con los nombres de campo repetidos en
 * todas. Aquí va pivotado y en tuplas posicionales `[utilizado, asignado, uso]`,
 * alineadas con el array `fechas`. Una celda pasa de ~148 caracteres a ~15.
 */
/**
 * Un día de una jornada: lo que se enseña en cada celda.
 *
 * Llevaba solo [utilizado, asignado, uso] y la agente pintaba "0 / 250 (0%)"
 * igual para un día abierto sin pedidos que para uno cerrado. Ahora lleva el
 * disponible y si el día está abierto.
 */
export type CeldaReporte = [asignado: number, ocupado: number, disponible: number, uso: number, abierta: 0 | 1];

export interface JornadaReporte {
  jornada: string;
  /** Una celda por fecha, en el mismo orden que `fechas` */
  dias: CeldaReporte[];
}

export interface CdReporte {
  cd: string;
  nombre: string;
  /** Las jornadas configuradas del CD que tienen capacidad en el rango */
  jornadas: JornadaReporte[];
  /** Suma de esas jornadas, por fecha */
  total: CeldaReporte[];
  /** Configuradas, pero sin capacidad asignada ningún día del rango: no van en la tabla */
  sinCapacidad: string[];
  /** Jornadas que el CD tiene en Ripley y no forman su reporte */
  excluidas: string[];
  /** La jornada y el día con más uso del rango */
  masCargada: { jornada: string; fecha: string; uso: number } | null;
}

export interface ReporteRespuesta {
  contexto: ContextoAgente;
  /** Cabeceras de columna, formato DD/MM */
  fechas: string[];
  cds: CdReporte[];
  /** Leyenda de las tuplas, para que el modelo no tenga que adivinar */
  formato: string;
  sinDatos: string[];
}

// ───────────────────────── Transferencias ─────────────────────────

export interface Transferencia {
  origen: string;
  destino: string;
  habilitada: boolean;
  /** Días de preparación antes de que salga */
  preparacion: number;
  /** Días de tránsito */
  transito: number;
  /** preparacion + transito, resuelto aquí para que el modelo no sume */
  desfase: number;
  /** Días en español, o "todos los días" si están los siete */
  dias: string;
}

export interface TransferenciaRespuesta {
  contexto: ContextoAgente;
  /**
   * El origen que se usó porque no se dijo ninguno (el 20026 en Perú). Viene
   * para decirlo en la respuesta: "desde la 20026, el origen por defecto".
   */
  origenPorDefecto?: string;
  /**
   * Las relaciones encontradas.
   *
   * Si no se pidió ningún destino, son todos los del origen. Si se pidieron
   * uno o varios, son los que se resolvieron: **una sola forma que
   * interpretar**, vengan uno o veinte.
   */
  destinos: Transferencia[];
  /**
   * Los destinos pedidos que no dieron una relación, con su motivo.
   *
   * Van aparte y no como un aviso suelto porque preguntar por once destinos y
   * que fallen dos no puede leerse igual que si hubieran fallado los once.
   */
  noEncontrados?: Array<{ destino: string; motivo: string }>;
  /** Explica por qué no hay resultado, en vez de devolver vacío sin más */
  aviso?: string;
}

// ───────────────────────── Tipos de servicio ─────────────────────────

export interface ServicioAgenda {
  code: string;
  descripcion: string;
  activo: boolean;
  enCheckout: boolean;
  /**
   * Máximo de ocurrencias, tal como se llama en el panel.
   *
   * Estaba en la respuesta de Ripley y se descartaba al compactar. No es un
   * campo interno ni un identificador: es parte de la configuración por la que
   * se pregunta, y faltaba en la respuesta del agente sin que nada lo dijera.
   */
  maxOcurrencia: number | null;
  /** Días de holgura */
  diasHolgura: number | null;
  /** Horas de corte, ya aplanadas */
  cortes: string[];
}

/**
 * Un operador con los servicios de su agenda.
 *
 * Anidado y no plano, al revés que la edición: allí la unidad es el cambio
 * —un servicio de un operador— y aquí es el operador con su lista. Además es
 * la forma que el prompt ya sabe presentar: una tabla por grupo, no una tabla
 * gigante mezclándolos.
 */
export interface OplConServicios {
  opl: string;
  zona: string;
  agenda: string;
  servicios: ServicioAgenda[];
  /** Por qué este operador no se pudo consultar, cuando los demás sí */
  error?: string;
  /**
   * Los ids de Ripley del operador, su zona y su agenda, solo si se piden
   * (`consultar(u, dto, { conIds: true })`): los atajos los guardan para leer
   * sus servicios directamente la próxima vez. `avisos`: los de ese operador
   * ("tiene 3 zonas; se consultó …"), que se repiten al leer con los ids.
   */
  ids?: IdsOpl;
}

/** Un servicio de la búsqueda masiva ya resuelto: su método, su código y los orígenes (sin los dos catálogos) */
export interface MasivoResuelto {
  metodo: string;
  servicio: string;
  origenes: string[];
}

/** Una simulación ya resuelta: el almacén, el producto y cada destino con sus ids (solo falta simular) */
export interface SimulacionResuelta {
  almacen: { id: string; code: string; nombre: string } | null;
  almacenPorDefecto?: boolean;
  producto: { sku: number | string; nombre?: string | null };
  destinos: Array<{
    code: string;
    distrito: string;
    operador: { id: string; nombre: string };
    regionId: string;
    communeId: string;
  }>;
}

/** Lo que hace falta para leer los servicios de un operador sin buscarlo: su courier, zona y agenda */
export interface IdsOpl {
  courier: string;
  mainZone: string;
  mainSchedule: string;
  avisos: string[];
}

export interface TipoServicioRespuesta {
  contexto: ContextoAgente;
  /**
   * Un elemento por operador pedido. Viene siempre, aunque se haya pedido uno
   * solo: dos formas que interpretar según cuántos vinieran es una de más.
   */
  opls: OplConServicios[];
  sinDatos: string[];
}

// ───────────────────────── Simulación ─────────────────────────

/** Una combinación OPL × tipo de servicio, con su fecha de entrega */
export interface ResultadoSimulacion {
  opl: string;
  destino: string;
  /** Tipo de servicio que devolvió Ripley: con servicio vacío vienen varios */
  servicio: string;
  entrega: string | null;
  /** Días de calendario de la venta a la entrega */
  dias?: number;
  /**
   * Por qué tarda eso, en una línea: solo las reglas que suman días y, si hay
   * transferencia, la ruta. "Plazo transferencia +2 · 20026 → 20040". El
   * detalle entero (las 17 reglas) está en el apartado de simulación del panel.
   */
  calculo?: string;
  /** Solo si esa combinación falló; las demás siguen valiendo */
  error?: string;
}

export interface SimulacionRespuesta {
  contexto: ContextoAgente;
  parametros: {
    /** null significa que se pidieron todos los tipos aplicables */
    servicio: string | null;
    metodo: string;
    /** La fuente de stock; null si no se fijó y el país no tiene una por defecto (la eligió Ripley) */
    almacen: string | null;
    /** true si no se dijo y se usó la de por defecto del país: hay que decirlo */
    almacenPorDefecto?: boolean;
    sku: string;
    cantidad: number;
  };
  resultados: ResultadoSimulacion[];
  aviso?: string;
}

// ───────────────────────── Búsqueda masiva ─────────────────────────

/** Una agenda encontrada por servicio, sin identificadores internos */
/**
 * Una agenda de la búsqueda masiva.
 *
 * Dos campos se omiten cuando no aportan, y con once agendas eso son unos
 * doscientos tokens que además se quedan doce turnos en la memoria del chat:
 *
 * - `servicio` no viaja: es el mismo por el que se preguntó y ya está arriba.
 * - `zona` solo cuando difiere de `agenda`. En la práctica casi siempre son la
 *   misma cadena ("Zona RT PLN" y "Zona RT PLN"), y repetirla no dice nada.
 */
export interface AgendaMasiva {
  opl: string;
  agenda: string;
  /** Solo si no coincide con `agenda` */
  zona?: string;
  activa: boolean;
  enCheckout: boolean;
}

export interface BusquedaMasivaRespuesta {
  contexto: ContextoAgente;
  /** Códigos ya resueltos, por si el usuario los dio por su nombre */
  metodo: string;
  servicio: string;
  origenes: string[];
  /** Cuenta todas las agendas del servicio, también las desactivadas */
  resumen: {
    total: number;
    activas: number;
    enCheckout: number;
  };
  /** Todas: ya no se recortan. Si se pidió soloActivas, solo esas */
  agendas: AgendaMasiva[];
}

/**
 * Varios servicios en una llamada ("RE, RT"): una búsqueda por servicio, en el
 * orden pedido. Una que falle lleva su motivo y no tumba a las demás.
 */
export interface BusquedaMasivaVarias {
  contexto: ContextoAgente;
  busquedas: Array<Omit<BusquedaMasivaRespuesta, 'contexto'> | { servicio: string; error: string }>;
}

// ───────────────────────── Edición ─────────────────────────

/** El estado de un día, antes o después de tocarlo */
export interface EstadoDia {
  fecha: string;
  activo: boolean;
  asignado: number;
  ocupado: number;
  disponible: number;
  uso: number;
}

/**
 * Un día del rango, con lo que se le hizo.
 *
 * `error` no aborta el resto: un día que no existe en la agenda se anota y se
 * sigue con los demás. Cuando lo lleva, `despues` viene en null.
 */
export interface DiaEditado {
  fecha: string;
  antes: EstadoDia | null;
  despues: EstadoDia | null;
  error?: string;
}

/**
 * Lo que se devuelve tras escribir.
 *
 * Lleva el antes y el después **releídos de Ripley**, no lo que se pidió: si el
 * agente informa de lo que creía que iba a pasar en vez de lo que pasó, el
 * usuario se entera del desajuste en el peor momento, que es más tarde.
 *
 * Siempre es una lista, aunque se haya pedido un solo día: así el agente no
 * tiene dos formas que interpretar según cuántos días vinieran.
 */
/** Una agenda con lo que le pasó a cada día pedido */
export interface AgendaEditada {
  agenda: string;
  zona?: string;
  dias: DiaEditado[];
  /** Por qué esta agenda no se tocó, cuando las demás sí */
  error?: string;
}

/** Una oficina con las agendas que se le tocaron */
export interface OficinaEditada {
  oficina: string;
  /**
   * Una entrada por agenda pedida.
   *
   * Viene siempre, aunque se haya pedido una sola: dos formas que interpretar
   * según cuántas vinieran es una de más.
   */
  agendas: AgendaEditada[];
  /** Por qué esta oficina no se pudo tocar, cuando las demás sí */
  error?: string;
}

export interface EdicionRespuesta {
  contexto: ContextoAgente;
  tipo: 'picking' | 'despacho' | 'recepcion' | 'transferencia';
  /** Un elemento por código pedido, igual que en la consulta */
  oficinas: OficinaEditada[];
  resumen: {
    pedidos: number;
    cambiados: number;
    sinCambiar: number;
  };
}
