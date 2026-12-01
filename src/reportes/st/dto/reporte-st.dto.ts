import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaisDto } from '../../../nucleo/dto/pais.dto.js';

/**
 * Topes de la configuración.
 *
 * Cada tienda son dos lecturas a la API corporativa por reporte: cien tiendas
 * son doscientas, que ya es más de lo que conviene pedirle de una vez.
 */
export const GRUPOS_MAXIMOS = 20;
export const TIENDAS_MAXIMAS = 100;
export const BLOQUEOS_MAXIMOS = 500;

/** GET /reportes/st */
export class ReporteStDto extends PaisDto {
  /** Primer día del reporte; por defecto, hoy en el país */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'desde debe tener el formato YYYY-MM-DD' })
  desde?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(8, { message: 'semanas puede ser como mucho 8: más es demasiado para leer de una vez' })
  semanas?: number = 4;

  /**
   * Con qué matriz: "auto" (por defecto) usa la de un evento en las recepciones
   * de su vigencia en cada tienda y la base el resto; "valle" o "regular",
   * siempre la base; el nombre de un evento, ese evento todos los días en sus tiendas.
   */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  malla?: string;

  /** El grupo de matrices de lead time; por defecto, el primero que se creó en el país */
  @IsOptional()
  @IsUUID('all', { message: 'grupo es el id de un grupo de lead time' })
  grupo?: string;
}

/** GET /reportes/st/configuracion */
export class ConfiguracionStDto extends PaisDto {
  @IsOptional()
  @IsUUID('all', { message: 'grupo es el id de un grupo de lead time' })
  grupo?: string;
}

/** GET /reportes/st/malla */
export class MallaStDto extends ConfiguracionStDto {
  @IsString()
  @IsNotEmpty()
  codigo: string;
}

export class LadoDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  code: string | null;

  @IsString()
  @MaxLength(160)
  nombre: string;
}

export class AgendaRecepcionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  scheduleId: string;

  @IsString({ message: 'la agenda no tiene capacidad: elige otra' })
  @IsNotEmpty({ message: 'la agenda no tiene capacidad: elige otra' })
  @MaxLength(60)
  capacityId: string;

  @IsString()
  @MaxLength(160)
  nombre: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  servicio: string | null;
}

export class AgendaTransferenciaDto extends AgendaRecepcionDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => LadoDto)
  origen: LadoDto | null;

  @ValidateNested()
  @Type(() => LadoDto)
  destino: LadoDto;

  @IsIn(['origen', 'destino'])
  buscadaPor: 'origen' | 'destino';
}

export class TiendaStDto {
  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'el código de la tienda son de 3 a 6 cifras' })
  codigo: string;

  @IsString()
  @MaxLength(160)
  nombre: string;

  @ValidateNested()
  @Type(() => AgendaRecepcionDto)
  recepcion: AgendaRecepcionDto;

  @ValidateNested()
  @Type(() => AgendaTransferenciaDto)
  transferencia: AgendaTransferenciaDto;

  /** Las agendas de picking de la tienda (retiro en tienda y despacho): opcionales */
  @IsOptional()
  @ValidateNested()
  @Type(() => AgendaPickingDto)
  pickingRt?: AgendaPickingDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => AgendaPickingDto)
  pickingDt?: AgendaPickingDto | null;

  /** Dónde está, para simular la entrega desde el CD */
  @IsOptional()
  @ValidateNested()
  @Type(() => LugarDto)
  lugar?: LugarDto | null;

  /** Desde cuántos días después de hoy se lee su recepción (manda sobre la del grupo) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30)
  recepcionDesde?: number | null;
}

export class AgendaPickingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  scheduleId: string;

  @IsString()
  @MaxLength(160)
  nombre: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  servicio: string | null;
}

export class LugarDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  regionId: string;

  @IsString()
  @MaxLength(120)
  region: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  comunaId: string;

  @IsString()
  @MaxLength(120)
  comuna: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  oficinaId?: string | null;
}

export class CdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  id: string;

  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'el código del CD son de 3 a 6 cifras' })
  codigo: string;

  @IsString()
  @MaxLength(160)
  nombre: string;

  @ValidateNested()
  @Type(() => AgendaPickingDto)
  picking: AgendaPickingDto;
}

export class SimulacionStDto {
  @IsString()
  @Matches(/^\d{4,20}$/, { message: 'el SKU son solo cifras' })
  sku: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10)
  metodo: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10)
  servicio: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  canal?: string;
}

export class BloqueoDto {
  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'el código de la tienda del bloqueo son de 3 a 6 cifras' })
  codigo: string;

  @IsIn(['inventario', 'feriado'])
  tipo: 'inventario' | 'feriado';

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'desde debe tener el formato YYYY-MM-DD' })
  desde: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'hasta debe tener el formato YYYY-MM-DD' })
  hasta: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  nota?: string | null;
}

export class GrupoStDto {
  @IsString()
  @IsNotEmpty({ message: 'cada grupo necesita un nombre' })
  @MaxLength(80)
  nombre: string;

  @IsArray()
  @ArrayMaxSize(TIENDAS_MAXIMAS)
  @ValidateNested({ each: true })
  @Type(() => TiendaStDto)
  tiendas: TiendaStDto[];

  /** Desde cuántos días después de hoy se lee la recepción de sus tiendas */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30)
  recepcionDesde?: number | null;
}

/**
 * PUT /reportes/st/configuracion: los grupos enteros.
 *
 * Se reemplaza todo, como los bloques de un atajo: el panel edita
 * la configuración completa y reconciliar altas, bajas y cambios de orden
 * tienda por tienda sería mucho código para nada.
 */
export class GuardarConfiguracionStDto {
  @IsArray()
  @ArrayMaxSize(GRUPOS_MAXIMOS, { message: `Son demasiados grupos: el máximo es ${GRUPOS_MAXIMOS}.` })
  @ValidateNested({ each: true })
  @Type(() => GrupoStDto)
  grupos: GrupoStDto[];

  /*
   * Lo del reporte como el Excel. Opcionales: quien guarda solo los grupos (el
   * panel de prueba) no los manda, y entonces se conservan los guardados.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => CdDto)
  cd?: CdDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SimulacionStDto)
  simulacion?: SimulacionStDto | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BLOQUEOS_MAXIMOS)
  @ValidateNested({ each: true })
  @Type(() => BloqueoDto)
  bloqueos?: BloqueoDto[];
}

/** GET /reportes/st/excel */
export class ReporteStExcelDto extends PaisDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  malla?: string;

  @IsOptional()
  @IsUUID('all', { message: 'grupo es el id de un grupo de lead time' })
  grupo?: string;
}
