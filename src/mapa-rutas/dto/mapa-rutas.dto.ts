import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';

/** Un OPL de la configuración: lo que manda el panel (los ids se resuelven en el backend) */
export class OplMapaDto {
  @IsString()
  @IsNotEmpty()
  code: string;

  /** Las zonas que se ven (`mainZone`); sin ellas o con null, todas */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  zonas?: string[] | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'El color va como #rrggbb' })
  color?: string | null;
}

/** Un grupo de OPL; sin id, es nuevo (el backend le pone uno) */
export class GrupoMapaDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{1,40}$/, { message: 'El id de un grupo va en minúsculas, números y guiones' })
  id?: string;

  @IsString()
  @IsNotEmpty({ message: 'Cada grupo necesita un nombre' })
  @MaxLength(60)
  nombre: string;

  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => OplMapaDto)
  opls: OplMapaDto[];
}

/** La configuración del mapa de un país, entera: sus grupos y, en cada uno, sus OPL */
export class GuardarConfiguracionMapaRutasDto extends PaisDto {
  @IsArray()
  @ArrayMaxSize(30, { message: 'Como mucho 30 grupos en el mapa' })
  @ValidateNested({ each: true })
  @Type(() => GrupoMapaDto)
  grupos: GrupoMapaDto[];

  /** El `actualizadoEn` que se leyó: 409 si otra persona guardó después */
  @IsOptional()
  @IsString()
  version?: string;

  /** Guardar encima aunque otra persona haya guardado después */
  @IsOptional()
  @IsBoolean()
  forzar?: boolean;
}

/** «Actualizar rutas»: todo el país, unos grupos (`grupos=a,b`) o un OPL de la configuración */
export class ActualizarMapaRutasDto extends PaisDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  opl?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').map((x) => x.trim()).filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  grupos?: string[];
}

/** «Rutas por OPL»: lee un OPL cualquiera solo para quien lo pide */
export class ConsultarOplMapaDto extends PaisDto {
  @IsString()
  @IsNotEmpty({ message: 'Falta el código del OPL' })
  @MaxLength(20)
  opl: string;
}
