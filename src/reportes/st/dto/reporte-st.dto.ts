import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { PaisDto } from '../../../nucleo/dto/pais.dto.js';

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
