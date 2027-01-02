import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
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

/** Una zona del editor, con su id */
export class ZonaExportarDto {
  @IsString()
  mainZone: string;

  @IsString()
  nombre: string;
}

/** Un OPL del editor tal como está, para el Excel */
export class OplExportarDto {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsOptional()
  @IsString()
  nombre?: string;

  @IsOptional()
  @IsString()
  id?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ZonaExportarDto)
  zonas?: ZonaExportarDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  elegidas?: string[] | null;

  @IsOptional()
  @IsString()
  color?: string | null;
}

export class GrupoExportarDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  nombre: string;

  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => OplExportarDto)
  opls: OplExportarDto[];
}

/** La configuración del editor, guardada o no, para exportarla */
export class ExportarConfiguracionMapaRutasDto {
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => GrupoExportarDto)
  grupos: GrupoExportarDto[];
}

/** Las rutas que llegan a lo que se mira en el mapa, para el Excel */
export class ExportarRutasLugarDto {
  @IsIn(['departamento', 'provincia', 'distrito', 'region', 'comuna'])
  tipo: string;

  /** «Lima y Callao»: para el nombre del archivo */
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  nombre: string;

  /** Los ids de Ripley de sus distritos */
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  distritos: string[];

  /** Los códigos de los OPL que se ven (los de los grupos elegidos o del grupo abierto) */
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  opls: string[];
}

/** «Actualizar ids»: todos los OPL del mapa o uno */
export class ActualizarIdsMapaDto extends PaisDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  opl?: string;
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
