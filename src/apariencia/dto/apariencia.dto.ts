import { IsIn } from 'class-validator';

/**
 * Las apariencias que puede tener Nexo. «fecha» no es una más: deja que el
 * panel ponga la de temporada cuando toca y la normal el resto del año.
 */
export const APARIENCIAS = ['fecha', 'normal', 'navidad', 'anio-nuevo'] as const;
export type Apariencia = (typeof APARIENCIAS)[number];

/** PUT /apariencia */
export class AparienciaDto {
  @IsIn(APARIENCIAS, { message: `apariencia es una de: ${APARIENCIAS.join(', ')}` })
  apariencia: Apariencia;
}
