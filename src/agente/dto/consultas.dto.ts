import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';

/**
 * Entradas de las consultas del agente.
 *
 * Todas aceptan lo que una persona diría en voz alta —un código visible, el
 * nombre de una tienda, el de un distrito— y nunca identificadores internos: el
 * agente no los conoce y pedírselos al usuario era el fallo más repetido.
 *
 * Las fechas van en YYYY-MM-DD, que es el formato que un modelo de lenguaje
 * produce bien; la conversión al DD-MM-YYYY de Ripley la hace el backend.
 */
class ConVentanaDto extends PaisDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'desde debe tener el formato YYYY-MM-DD',
  })
  desde?: string;
}

// ───────────────────────── Capacidad ─────────────────────────

export class ConsultarCapacidadDto extends ConVentanaDto {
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
   * Código visible de la oficina: el almacén en picking (20026), el operador
   * logístico en despacho (1130), la tienda u operador que recibe en recepción
   * (20021). **Admite varios por coma o por espacios.**
   *
   * Hasta `POR_VEZ` (30), el tope común del agente.
   */
  @IsString()
  @IsNotEmpty()
  codigo: string;

  /** Filtra por tipo de servicio en picking y recepción ("S", "ST", "SE"…) */
  @IsOptional()
  @IsString()
  servicio?: string;

  /** Filtra por nombre de zona en despacho; admite coincidencia parcial */
  @IsOptional()
  @IsString()
  zona?: string;

  /**
   * Filtra por nombre de agenda, en los tres tipos. Admite parcial.
   *
   * Faltaba, y hacía falta: una zona puede tener varias agendas y un almacén
   * varias del mismo servicio, así que sin este campo no había forma de pedir
   * una concreta —solo todas las de la zona—. El apartado del panel sí la pide,
   * y un atajo que copia esos campos no podía reproducirla.
   *
   * **Lo exacto gana sobre lo parecido**, igual que al editar: pedir
   * "Zona 1401 - Suc. Aldea 6 Lima/Metropolitana" no trae además la que termina
   * en "BT".
   */
  @IsOptional()
  @IsString()
  agenda?: string;

  /** Cuántos días devolver. Se acota para no inundar el contexto del modelo. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  dias?: number = 7;
}

// ───────────────────────── Capacidad de transferencia ─────────────────────────

/**
 * Cuánto puede transferir al día una sucursal de stock a un clúster de destino.
 *
 * **Es otra cosa que la transferencia entre sucursales** (`/agente/transferencia`),
 * que da la relación —habilitada, preparación, tránsito, desfase—. Aquí son
 * unidades por día, y por eso es su propia herramienta: con dos ejes, origen
 * y destino, meterla en el `codigo` de la capacidad obligaba a explicar que
 * unas veces es el origen y otras no.
 *
 * Al menos uno de los dos lados. Los dos admiten varios por coma.
 */
export class ConsultarCapacidadTransferenciaDto extends ConVentanaDto {
  /** Sucursal(es) de stock de donde SALE: "20026" */
  @IsOptional()
  @IsString()
  origen?: string;

  /** Clúster(es) de destino: el código de su almacén ("20021") o su nombre ("PICKIT") */
  @IsOptional()
  @IsString()
  destino?: string;

  /** Tipo de servicio de la agenda ("ST", "SG") */
  @IsOptional()
  @IsString()
  servicio?: string;

  /** Nombre de la agenda; admite parcial y lo exacto gana */
  @IsOptional()
  @IsString()
  agenda?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  dias?: number = 7;
}

// ───────────────────────── Reporte ─────────────────────────

export class ConsultarReporteDto extends ConVentanaDto {
  /**
   * Un CD concreto, por código o por su nombre de siempre.
   *
   * Omitirlo devuelve los dos del país, que es lo que se pide casi siempre
   * ("el reporte de los CDs de Perú"). Indicarlo acota a uno: "CD Villa El
   * Salvador", "aldeas", "fulfillment GV" — se resuelven en el backend, porque
   * son nombres de la operación y no están en ningún catálogo de Ripley.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && !value.trim() ? undefined : value))
  @IsString()
  cd?: string;

  /**
   * Tope de 14, más bajo que el del reporte normal.
   *
   * La respuesta crece con cada día multiplicado por cada jornada de cada CD, y
   * por encima de dos semanas agota el contexto del modelo antes de que pueda
   * responder. Un cliente humano sí puede pedir más.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(14)
  dias?: number = 7;
}

// ───────────────────────── Transferencias ─────────────────────────

export class ConsultarTransferenciaDto extends PaisDto {
  /**
   * Código o nombre del almacén de donde SALE el stock (la fuente).
   *
   * Si se omite, se usa el de por defecto del país (el 20026, CD Villa El
   * Salvador, en Perú) y la respuesta lo dice en "origenPorDefecto". Admite
   * los alias de los CDs: "CD Villa" es el 20026.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  origen?: string;

  /**
   * Código o nombre del almacén que RECIBE. Si se omite, se devuelven todos
   * los destinos del origen.
   *
   * **Admite varios por coma.** El agente pregunta qué operadores tienen un
   * servicio, recibe once códigos y a continuación pregunta por la
   * transferencia de esos once: tratarlos como un único destino literal no
   * encontraba nada y respondía que la relación no existe, siendo falso.
   */
  @IsOptional()
  @IsString()
  destino?: string;
}

// ───────────────────────── Tipos de servicio ─────────────────────────

export class ConsultarTipoServicioDto extends PaisDto {
  /**
   * Código o nombre del operador logístico. **Admite varios por coma.**
   *
   * La edición ya los aceptaba y la consulta no, así que el agente respondía
   * "haz las consultas de uno en uno" — obedeciendo a su herramienta, que se
   * lo decía con todas las letras. La asimetría estaba aquí.
   */
  @IsString()
  @IsNotEmpty()
  opl: string;

  /** Nombre de la zona; admite coincidencia parcial. Si se omite, la primera. */
  @IsOptional()
  @IsString()
  zona?: string;

  /** Nombre de la agenda; admite coincidencia parcial. Si se omite, la primera. */
  @IsOptional()
  @IsString()
  agenda?: string;
}

// ───────────────────────── Simulación ─────────────────────────

export class SimularAgenteDto extends PaisDto {
  /**
   * Tipo de servicio: "SD", "SE", "DT", "ST"…
   *
   * Vacío pide todos los tipos aplicables al destino. **Por sí solo no basta**:
   * hace falta el operador. "SD" a secas disparaba una lista de OPL escrita en
   * el código; esa lista está ahora en los atajos, y la revisión de
   * siempre se pide por su nombre.
   */
  @IsOptional()
  @IsString()
  servicio?: string;

  /**
   * Método de entrega. **Normalmente no hace falta**: lo determina el servicio
   * (RT para ST/SS/SG/SE/RT/RE, DP para DT/SD/S/EX/AT/OP).
   */
  @IsOptional()
  @IsString()
  metodo?: string;

  /**
   * Código del operador, o varios separados por coma ("1111,1110").
   *
   * Es lo único que Ripley no puede suponer —es quién entrega—, así que sin él
   * no hay nada que simular.
   */
  @IsOptional()
  @IsString()
  operador?: string;

  /** Código o nombre del almacén que aporta el stock. Hay uno por defecto. */
  @IsOptional()
  @IsString()
  almacen?: string;

  // ── Punto de entrega. Opcional: sin él se usa Lima - Lima - Lima.

  @IsOptional()
  @IsString()
  region?: string;

  @IsOptional()
  @IsString()
  provincia?: string;

  @IsOptional()
  @IsString()
  distrito?: string;

  // ── Venta simulada

  /** Fecha de la venta, DD/MM/YYYY. Si se omite, hoy. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{2}\/\d{2}\/\d{4}$/, {
    message: 'fecha debe tener el formato DD/MM/YYYY',
  })
  fecha?: string;

  /** Hora de la venta, HH:MM. Si se omite, la hora actual. */
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'hora debe tener el formato HH:MM',
  })
  hora?: string;

  /** Si se omite se usa un SKU de referencia */
  @IsOptional()
  @IsString()
  sku?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  cantidad?: number = 1;
}

// ───────────────────────── Búsqueda masiva ─────────────────────────

export class BuscarMasivoDto extends PaisDto {
  /** Código del tipo de servicio ("SE") o su descripción. Lo único obligatorio. */
  @IsString()
  @IsNotEmpty()
  servicio: string;

  /**
   * Código del método de entrega ("RT") o su descripción.
   *
   * **No hace falta mandarlo**: el tipo de servicio ya determina el método
   * (RT para ST/SS/SG/SE/RT/RE, DP para DT/SD/S/EX/AT/OP) y el backend lo
   * resuelve. Solo se acepta para acotar cuando un mismo nombre de servicio
   * existiera en los dos métodos.
   */
  @IsOptional()
  @IsString()
  metodo?: string;

  /**
   * Orígenes de stock separados por coma. Si se omite, se buscan todos: el
   * agente no tiene por qué conocer el catálogo.
   */
  @IsOptional()
  @IsString()
  origenes?: string;

  /** Deja fuera las agendas desactivadas, que suelen ser la mayoría */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  soloActivas?: boolean = false;
}
