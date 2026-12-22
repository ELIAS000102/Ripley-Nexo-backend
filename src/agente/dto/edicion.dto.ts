import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';
import { POR_VEZ } from '../constantes/limites.constants.js';

/**
 * Entradas de lo que el agente puede cambiar.
 *
 * Mismo criterio que en las consultas: todo entra por nombre o código visible,
 * nunca por identificador interno. Y uno propio de escribir — **lo que no se
 * indica no se toca**: un campo ausente conserva su valor, no se pone a cero.
 */

/**
 * Un vacío es "no lo estoy indicando", no un false.
 *
 * Pueden llegar todos los campos de una herramienta, rellenos o no, y sin
 * esto "solo cambia la hora de corte" apagaría el servicio de paso.
 */
function aBooleano(value: unknown): boolean | undefined {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return undefined;
}

/**
 * Lo mismo con los números, y **sin `@Type(() => Number)`**: ese decorador
 * corre antes y convierte el vacío en `Number('') === 0`, que ya borró una
 * capacidad asignada que nadie pidió cambiar.
 */
function aNumero(value: unknown): unknown {
  if (value === '' || value === null || value === undefined) return undefined;

  const numero = Number(value);
  return Number.isNaN(numero) ? value : numero;
}

/**
 * Y lo mismo con el texto: `''` es "no lo estoy indicando".
 *
 * Es el que faltaba, y se notó. `@IsOptional()` de class-validator solo se
 * salta la validación cuando el valor es `undefined` o `null` — **el vacío sí
 * la pasa**, así que un `corte: ''` al desactivar un servicio
 * chocaba contra el formato HH:MM y tumbaba la petición entera por un campo
 * que nadie había rellenado.
 */
function aTexto(value: unknown): string | undefined {
  if (typeof value !== 'string') return value as undefined;

  const limpio = value.trim();
  return limpio === '' ? undefined : limpio;
}

/** Tope de días de preparación o tránsito: más es un dedazo */
const DIAS_MAXIMOS = 60;

/**
 * Tope de lo que el agente puede asignar en un día.
 *
 * No es un límite de la operación: las agendas reales rondan los miles. Es una
 * red contra un cero de más o un número inventado, que en una escritura no se
 * nota hasta que alguien mira el panel.
 */
const ASIGNADO_MAXIMO = 100_000;

/**
 * Cambiar uno o varios días de una agenda. **Solo funciona en modo editor.**
 *
 * Todo entra por nombre o código visible, igual que en las consultas, y hay un
 * campo por cada cosa que hace falta para identificar UNA agenda. Si con lo que
 * llega quedan varias, el backend no elige: responde con las opciones.
 */
export class EditarCapacidadDto extends PaisDto {
  /**
   * Qué clase de agenda. **Las tres se piden igual**: mismo campo `codigo`,
   * mismos filtros, misma forma de respuesta.
   *
   * Recepción es un tercer valor y no una herramienta aparte a propósito: el
   * esquema de cada herramienta se le cobra al modelo en cada petición, y una
   * más costaría tokens en todas las conversaciones para decir lo que ya cabe
   * en este campo.
   */
  @IsString()
  @IsIn(['picking', 'despacho', 'recepcion'], {
    message: 'tipo debe ser "picking", "despacho" o "recepcion"',
  })
  tipo: 'picking' | 'despacho' | 'recepcion';

  /**
   * Almacén en picking (20026), operador logístico en despacho (1130), tienda
   * u operador que recibe en recepción (20021).
   * **Admite varios por coma o por espacios.**
   *
   * El tope real no es el número de oficinas sino cuántos días de agenda se
   * escriben —oficinas × jornadas × días—, que crece muy rápido.
   */
  @IsString()
  @IsNotEmpty()
  codigo: string;

  /** Picking y recepción: tipo de servicio de la agenda ("S", "ST", "SE") */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  servicio?: string;

  /** Despacho: nombre de la zona; admite coincidencia parcial */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  zona?: string;

  /**
   * Nombre de la agenda; admite coincidencia parcial.
   *
   * En despacho identifica cuál dentro de la zona. En picking **también
   * filtra**, y ahí hace falta más de lo que parece: un almacén puede tener
   * cinco agendas con el mismo tipo de servicio —la buena y varias marcadas
   * "NO FUNCIONAL"—, y sin este campo no había forma de desempatarlas.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  agenda?: string;

  /** El primer día que se cambia, o el único si no hay `hasta` */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fecha debe tener el formato YYYY-MM-DD',
  })
  fecha: string;

  /**
   * Último día del rango, incluido. Si se omite, se cambia solo `fecha`.
   *
   * El rango se confirma una vez y se aplica en una sola llamada. Antes era un
   * día por llamada, con su confirmación cada uno: "cierra del 29 al 2" se
   * convertía en cuatro idas y venidas y el usuario abandonaba a mitad.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'hasta debe tener el formato YYYY-MM-DD',
  })
  hasta?: string;

  /**
   * Capacidad asignada. Si se omite, se deja la que ya tenía.
   *
   * El `''` cuenta como ausente: sin esto, "solo desactiva el día" con el
   * asignado vacío no haría lo que se pidió.
   *
   * La conversión a número va **dentro** de este `@Transform` y no en un
   * `@Type(() => Number)` aparte. Con los dos decoradores, el tipado corre
   * primero: convertía el `''` en `Number('') === 0` y aquí ya llegaba un cero
   * indistinguible de uno pedido a propósito. El resultado era que desactivar
   * un día **borraba su capacidad asignada** sin que nadie lo hubiera pedido.
   */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(ASIGNADO_MAXIMO, {
    message: `asignado no puede pasar de ${ASIGNADO_MAXIMO}: revisa el número`,
  })
  asignado?: number;

  /**
   * Lo que tiene que quedar DISPONIBLE, en vez del asignado: "pon la
   * disponibilidad en 30" es asignado = ocupado + 30, calculado aquí día a día
   * con lo ocupado de cada uno. Se pedía como asignado y el día con 94
   * ocupados acababa en "no puedo dejarlo en 30". Va o esto o `asignado`.
   */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(ASIGNADO_MAXIMO, {
    message: `disponible no puede pasar de ${ASIGNADO_MAXIMO}: revisa el número`,
  })
  disponible?: number;

  /** Si el día acepta pedidos. Si se omite, se deja como estaba. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  activa?: boolean;

  /**
   * El atajo del que salió lo que se cambia ("BT LIMA"). Con él, cada
   * código se cambia en el servicio, la zona y la agenda que el atajo tiene
   * guardados, sin volver a preguntar cuál: es lo que se enseñó. Un código
   * que no está en él se cambia como siempre. Con `codigo` = "todos", se
   * cambian todos los suyos.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @MaxLength(80)
  atajo?: string;
}

/**
 * Cambiar uno o varios días de una agenda de TRANSFERENCIA: cuánto puede
 * transferir al día un origen a un destino. **Solo en modo editor.**
 *
 * Mismas reglas que la capacidad de una agenda —lo no indicado no se toca, una
 * agenda ambigua no se elige, nada en el pasado, nunca por debajo de lo
 * ocupado—, con la agenda identificada por su origen y su destino.
 */
export class EditarCapacidadTransferenciaDto extends PaisDto {
  /** Sucursal(es) de stock de donde SALE, por coma */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  origen?: string;

  /** Clúster(es) de destino: código de su almacén o nombre, por coma */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  destino?: string;

  /** Tipo de servicio de la agenda ("ST", "SG"), para desempatar */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  servicio?: string;

  /** Nombre de la agenda, o "todas" para todas las que encajen */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  agenda?: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fecha debe tener el formato YYYY-MM-DD' })
  fecha: string;

  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'hasta debe tener el formato YYYY-MM-DD' })
  hasta?: string;

  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(ASIGNADO_MAXIMO, { message: `asignado no puede pasar de ${ASIGNADO_MAXIMO}: revisa el número` })
  asignado?: number;

  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  activa?: boolean;
}

// ───────────────────────── Tipo de servicio de un OPL ─────────────────────────

/**
 * Topes de los dos números de configuración de un servicio.
 *
 * No son límites de la operación —los valores reales son de un dígito— sino de
 * lo que tiene sentido escribir desde un chat sin revisarlo: una holgura de
 * novecientos días o diez mil ocurrencias es un dedazo, no una decisión.
 */
const DIAS_HOLGURA_MAXIMOS = 90;
const OCURRENCIAS_MAXIMAS = 999;

/**
 * Cambiar un servicio dentro de la agenda de un operador logístico.
 *
 * La agenda se identifica igual que al consultarla —operador, zona, agenda— y
 * el servicio por su código visible. Los identificadores internos que exige la
 * API corporativa los resuelve el backend releyendo el estado actual.
 */
export class EditarTipoServicioDto extends PaisDto {
  /** Código o nombre del operador logístico */
  @IsString()
  @IsNotEmpty()
  opl: string;

  /** Código del servicio dentro de la agenda: "SD", "ST", "RC"… */
  @IsString()
  @IsNotEmpty()
  servicio: string;

  /** Nombre de la zona; admite coincidencia parcial */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  zona?: string;

  /** Nombre de la agenda; admite coincidencia parcial */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  agenda?: string;

  /**
   * El atajo del que salieron los operadores ("Estado del Next Day y Same
   * Day de chile"): cada uno se cambia en la zona y la agenda que él tiene
   * guardadas, sin preguntar cuál —el 1088 tiene cuatro zonas y el atajo ya
   * dice que es la Zona 4—. Lo que se diga en `zona` o `agenda` manda
   * sobre lo guardado. Con `opl` = "todos", todos los suyos.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @MaxLength(80)
  atajo?: string;

  /** Si el servicio está activo. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  activo?: boolean;

  /** Si aparece en el checkout. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  enCheckout?: boolean;

  /**
   * Día de la semana cuya hora de corte se cambia, en español.
   *
   * Un día por llamada a propósito: cambiar los siete de golpe es la clase de
   * cosa que nadie revisa entera. Los días que no se nombran conservan su hora.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  dia?: string;

  /** La hora de corte nueva para ese día, en HH:MM de 24 horas */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'corte debe tener el formato HH:MM en 24 horas',
  })
  corte?: string;

  /**
   * Días de holgura. Omítelo para dejarlo como está.
   *
   * Es un dato de configuración y se consulta desde el chat, así que no poder
   * cambiarlo ahí obligaba a abrir el panel para mover un número que ya se
   * estaba mirando. El tope no es de la operación: es una red contra un dedazo
   * en una escritura que nadie va a revisar fila por fila.
   */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(DIAS_HOLGURA_MAXIMOS)
  diasHolgura?: number;

  /** Máximo de ocurrencias. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(OCURRENCIAS_MAXIMAS)
  maxOcurrencia?: number;
}

// ───────────────────────── Activación masiva ─────────────────────────

/**
 * Tope de agendas que el agente puede cambiar de una vez.
 *
 * Una búsqueda amplia devuelve cientos. Cambiar cientos desde un chat, con una
 * sola confirmación y sin ver la lista, no es una operación que nadie pueda
 * revisar: por encima de esto se hace desde el panel, que las enseña todas.
 */
const AGENDAS_MAXIMAS = POR_VEZ;

/**
 * Activar o desactivar en bloque las agendas que tienen un tipo de servicio.
 *
 * Es la operación más peligrosa que el agente puede hacer, porque toca muchas
 * filas de una vez. Por eso `opls` no es opcional por comodidad: sin él se
 * cambian **todas** las agendas del servicio, y eso exige que el usuario lo
 * haya pedido así de explícito.
 */
export class EditarMasivoDto extends PaisDto {
  /** Código del tipo de servicio ("SE") o su descripción */
  @IsString()
  @IsNotEmpty()
  servicio: string;

  /**
   * Código del método de entrega. No hace falta: lo determina el servicio.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  metodo?: string;

  /**
   * Operadores a los que se limita el cambio, separados por coma.
   *
   * Omitirlo significa "todas las agendas de ese servicio", que es lo que
   * hace falta declarar a conciencia.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  opls?: string;

  /** Orígenes de stock separados por coma. Si se omite, todos. */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  origenes?: string;

  /** Deja fuera las que ya están desactivadas */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  soloActivas?: boolean;

  /**
   * Solo estas agendas, por su nombre exacto. Lo usa el «Deshacer» del agente
   * v3: vuelve a como estaban SOLO las agendas que cambió, no las demás del
   * mismo operador que ya estaban así.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  agendas?: string[];

  /** El estado nuevo. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  activo?: boolean;

  /** Si aparecen en el checkout. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  enCheckout?: boolean;

  /**
   * Cuántas agendas como mucho. El backend se niega si la búsqueda trae más:
   * es la diferencia entre un cambio acotado y uno que nadie revisó.
   */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(1)
  @Max(AGENDAS_MAXIMAS)
  maximo?: number = AGENDAS_MAXIMAS;
}

// ───────────────────────── Transferencia entre sucursales ─────────────────────────

/**
 * Cambiar la relación de transferencia entre dos almacenes.
 *
 * `origen` es de donde SALE el stock y `destino` quien lo recibe; la relación
 * cuelga del origen. El destino es obligatorio: sin él no hay una relación
 * concreta que cambiar. El origen, si no se dice, es el de por defecto del país
 * (el 20026 en Perú), y la respuesta lo dice.
 */
export class EditarTransferenciaDto extends PaisDto {
  /** Código, nombre o alias ("CD Villa") del almacén de donde SALE el stock. Vacío = el de por defecto */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  origen?: string;

  /**
   * Código o nombre del almacén que RECIBE. Admite varios por coma.
   *
   * "Sube el desfase de la 20021 y la 20022 a 4 días" es una decisión, no dos:
   * pedir una confirmación por destino convierte una frase en una conversación
   * y el usuario abandona a mitad. El backend los resuelve todos antes de
   * escribir ninguno.
   */
  @IsString()
  @IsNotEmpty()
  destino: string;

  /** Si se puede transferir. Omítelo para dejarlo como está. */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  habilitada?: boolean;

  /** Días de preparación antes de que salga */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(DIAS_MAXIMOS, {
    message: `preparacion no puede pasar de ${DIAS_MAXIMOS} días: revisa el número`,
  })
  preparacion?: number;

  /** Días de tránsito */
  @IsOptional()
  @Transform(({ value }) => aNumero(value))
  @IsInt()
  @Min(0)
  @Max(DIAS_MAXIMOS, {
    message: `transito no puede pasar de ${DIAS_MAXIMOS} días: revisa el número`,
  })
  transito?: number;

  /**
   * Días de la semana en los que se puede transferir, en español y por coma.
   *
   * "lunes, martes" deja habilitados esos dos y apaga el resto. "todos" o
   * "ninguno" valen. Omitirlo deja los días como están.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  dias?: string;
}

// ───────────────────────── Cortar un CD ─────────────────────────

/**
 * Cortar (o reabrir) el picking de un centro de distribución entero.
 *
 * Existe porque "desactiva todas las jornadas del CD de hoy" se resolvía con
 * una llamada por jornada y **una confirmación cada vez**: siete preguntas
 * seguidas para una sola decisión.
 */
export class EditarCdDto extends PaisDto {
  /**
   * Código o nombre del CD. Omitirlo, o nombrar al país, son **todos** los
   * del país: "el CD de Perú" son los dos.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  cd?: string;

  /** El primer día, o el único si no hay `hasta`. Por defecto, hoy. */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fecha debe tener el formato YYYY-MM-DD',
  })
  fecha?: string;

  /** Último día del rango, incluido */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'hasta debe tener el formato YYYY-MM-DD',
  })
  hasta?: string;

  /**
   * Jornadas concretas por coma. Omitirlo son **todas** las del CD, que es lo
   * que se pide al cortar: se deja por si hace falta acotar.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  jornadas?: string;

  /** `false` corta, `true` reabre. Obligatorio: no hay valor por defecto. */
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean({ message: 'activa tiene que ser "true" o "false"' })
  activa: boolean;
}

// ───────────────────────── Reasignar capacidad ─────────────────────────

/** Tope de unidades por reasignación: red contra un cero de más */
const UNIDADES_MAXIMAS = 100_000;

/**
 * Mover capacidad de una jornada a otra dentro del mismo CD.
 *
 * Son dos escrituras que solo valen juntas, así que el backend comprueba todo
 * antes de tocar nada: las jornadas, las unidades libres, la autorización y
 * las fechas.
 */
export class ReasignarCapacidadDto extends PaisDto {
  /** Código o nombre del CD */
  @IsString()
  @IsNotEmpty()
  cd: string;

  /** Jornada de la que SALE la capacidad */
  @IsString()
  @IsNotEmpty()
  origen: string;

  /** Jornada que la RECIBE */
  @IsString()
  @IsNotEmpty()
  destino: string;

  /** Cuántas unidades se mueven */
  @Transform(({ value }) => aNumero(value))
  @IsInt({ message: 'unidades tiene que ser un número entero' })
  @Min(1, { message: 'unidades tiene que ser al menos 1' })
  @Max(UNIDADES_MAXIMAS, {
    message: `unidades no puede pasar de ${UNIDADES_MAXIMAS}: revisa el número`,
  })
  unidades: number;

  /**
   * El día de la jornada de ORIGEN, la que cede. Por defecto, hoy.
   *
   * Se llamaba solo `fecha`, y con "pasa 30 del DX de mañana al ND de hoy" el
   * agente la leyó como "la fecha de la reasignación" —hoy— y puso mañana en
   * `fechaDestino`: justo al revés. Con el nombre dice de qué jornada es.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fechaOrigen debe tener el formato YYYY-MM-DD',
  })
  fechaOrigen?: string;

  /** Lo mismo que `fechaOrigen`, con su nombre de antes: si vienen los dos, manda `fechaOrigen` */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fecha debe tener el formato YYYY-MM-DD',
  })
  fecha?: string;

  /**
   * Fecha del destino, **solo si es distinta de la del origen**.
   *
   * Una reasignación ocurre dentro del mismo día; cruzar fechas está cerrado
   * salvo para ND y DX en Chile, que es la excepción acordada.
   */
  @IsOptional()
  @Transform(({ value }) => aTexto(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'fechaDestino debe tener el formato YYYY-MM-DD',
  })
  fechaDestino?: string;

  /**
   * Que quien lo pide declara tener permiso para esta pareja de jornadas.
   *
   * No lo decide el agente: lo dice la persona en el chat y el agente lo
   * traslada. Las parejas libres de cada CD no lo necesitan.
   */
  @IsOptional()
  @Transform(({ value }) => aBooleano(value))
  @IsBoolean()
  autorizado?: boolean;
}
