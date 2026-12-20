import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsNotEmpty, IsString } from 'class-validator';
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
