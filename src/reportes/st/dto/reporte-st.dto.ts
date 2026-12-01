import { IsIn, IsOptional, IsString } from 'class-validator';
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
