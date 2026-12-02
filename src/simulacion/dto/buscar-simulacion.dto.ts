import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';

export class ProvinciasDto extends PaisDto {
  @IsString()
  @IsNotEmpty()
  regionId: string;
}

/** Sin provincia, todas las comunas de la región (Chile no tiene provincias) */
export class DistritosDto extends ProvinciasDto {
  @IsOptional()
  @IsString()
  provinciaId?: string;
}
