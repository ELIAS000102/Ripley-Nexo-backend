import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaisDto } from '../../../nucleo/dto/pais.dto.js';

/** Las zonas cuyas rutas se consultan: `?zonas=a,b` o `?zonas=a&zonas=b` */
export class ListarRutasDto extends PaisDto {
  @Transform(({ value }) =>
    (Array.isArray(value) ? value : String(value ?? '').split(','))
      .map((z: unknown) => String(z).trim())
      .filter(Boolean),
  )
  @IsArray()
  @ArrayMinSize(1, { message: 'Elige al menos una zona' })
  @ArrayMaxSize(20, { message: 'Como mucho 20 zonas a la vez' })
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  zonas: string[];
}

/** Cómo veía el panel lo que cambia, con los nombres que enseña: si en Ripley ya no es así, no se guarda */
export class AntesRutaDto {
  @IsOptional()
  @IsBoolean()
  activa?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  frecuencia?: number[];

  @IsOptional()
  @IsInt()
  ultimaMilla?: number;

  /** «Días» u «Horas» */
  @IsOptional()
  @IsString()
  formato?: string | null;

  /** El nombre del tamaño */
  @IsOptional()
  @IsString()
  volumenMin?: string | null;

  @IsOptional()
  @IsString()
  volumenMax?: string | null;
}

/** Lo que cambia de un distrito; lo que no llega se queda como está en Ripley */
export class CambioRutaDto {
  /** Id del distrito o comuna (`communeOrDistrict.id`) */
  @IsString()
  @IsNotEmpty()
  distrito: string;

  /** La ruta del distrito, por si el mismo distrito estuviera en dos */
  @IsOptional()
  @IsString()
  mainRoute?: string;

  @IsOptional()
  @IsBoolean()
  activa?: boolean;

  /** Días de reparto: 1 = lunes … 7 = domingo */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  frecuencia?: number[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  ultimaMilla?: number;

  /** 1 = días, 2 = horas */
  @IsOptional()
  @IsIn([1, 2])
  formato?: 1 | 2;

  /** Id del tamaño (de /configuracion/rutas/catalogos) */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  volumenMin?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  volumenMax?: string;

  /** Con él, 409 si alguien cambió en Ripley lo mismo que se va a guardar */
  @IsOptional()
  @ValidateNested()
  @Type(() => AntesRutaDto)
  antes?: AntesRutaDto;
}

/** Los cambios de una zona: Ripley guarda la zona entera de una vez */
export class GuardarRutasDto extends PaisDto {
  @IsString()
  @IsNotEmpty()
  mainZone: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'No hay cambios que guardar' })
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CambioRutaDto)
  cambios: CambioRutaDto[];
}
