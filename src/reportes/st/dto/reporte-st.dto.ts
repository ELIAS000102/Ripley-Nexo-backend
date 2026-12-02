import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { PaisDto } from '../../../nucleo/dto/pais.dto.js';
import { DIAS_PICKING_MAXIMOS, SEMANAS_MAXIMAS } from '../configuracion-st.js';

/*
 * El cuerpo de la configuración no lleva DTO de clase: lo comprueba entero
 * `normalizarConfiguracionSt`, igual al guardar que al importar el Excel, y dice
 * cada error con su grupo y su tienda.
 */

/** PUT /reportes/st/configuracion?pais=CL[&version=…][&forzar=true] */
export class GuardarConfiguracionStQueryDto extends PaisDto {
  /** El `actualizadoEn` de la que se abrió: si alguien guardó después, 409 */
  @IsOptional()
  @IsString()
  version?: string;

  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  forzar?: string;
}

/** POST /reportes/st/actualizaciones?pais=CL[&alcance=todo|st|picking][&semanas=4][&dias=7] */
export class LanzarActualizacionStDto extends PaisDto {
  /** Todo, solo las tiendas del ST, o solo los pickings RT y DT */
  @IsOptional()
  @IsIn(['todo', 'st', 'picking'])
  alcance?: 'todo' | 'st' | 'picking';

  /** Semanas de las tiendas del ST, desde hoy */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SEMANAS_MAXIMAS)
  semanas?: number;

  /** Días de los pickings RT y DT, desde hoy */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(DIAS_PICKING_MAXIMOS)
  dias?: number;
}

/** GET /reportes/st/actualizaciones?pais=CL[&dia=2026-12-01][&limite=60] */
export class ListarActualizacionesStDto extends PaisDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dia debe tener el formato YYYY-MM-DD' })
  dia?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limite?: number;
}
