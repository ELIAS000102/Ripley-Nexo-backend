import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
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

/** La configuración del mapa de un país, entera */
export class GuardarConfiguracionMapaRutasDto extends PaisDto {
  @IsArray()
  @ArrayMaxSize(60, { message: 'Como mucho 60 OPL en el mapa' })
  @ValidateNested({ each: true })
  @Type(() => OplMapaDto)
  opls: OplMapaDto[];

  /** El `actualizadoEn` que se leyó: 409 si otra persona guardó después */
  @IsOptional()
  @IsString()
  version?: string;

  /** Guardar encima aunque otra persona haya guardado después */
  @IsOptional()
  @IsBoolean()
  forzar?: boolean;
}

/** «Actualizar rutas»: todo el país o un OPL de la configuración */
export class ActualizarMapaRutasDto extends PaisDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  opl?: string;
}
