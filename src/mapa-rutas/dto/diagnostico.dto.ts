import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';

/** La fase 0 del mapa de rutas: qué se le pregunta a Ripley para medir antes de construir */
export class DiagnosticoMapaRutasDto extends PaisDto {
  /** Código visible de un OPL real ("1130"). Sin él solo se lee la geografía */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  opl?: string;

  /**
   * Los métodos de entrega cuyos servicios se cruzan con las rutas del OPL
   * (`?metodos=DP,RT`). Por defecto, solo DP; `todos` los recorre todos.
   */
  @IsOptional()
  @Transform(({ value }) =>
    (Array.isArray(value) ? value : String(value ?? '').split(','))
      .map((m: unknown) => String(m).trim().toUpperCase())
      .filter(Boolean),
  )
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  metodos?: string[];
}
