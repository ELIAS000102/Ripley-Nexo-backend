import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { PaisDto } from '../../../nucleo/dto/pais.dto.js';

export class ReporteCdsDto extends PaisDto {
  /** Cuántos días mostrar desde la fecha inicial */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  dias?: number = 3;

  /** Opcional. Si es anterior a hoy, se ignora y se usa hoy. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'desde debe tener el formato YYYY-MM-DD',
  })
  desde?: string;
}

/** GET /reportes/cds/actualizaciones?pais=PE[&dia=2026-12-03][&limite=60] */
export class ListarActualizacionesCdsDto extends PaisDto {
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

/** POST /reportes/cds/ids/olvidar: de esos CDs, o de todo el país */
export class OlvidarIdsCdsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  codes?: string[];
}
