/**
 * Lo único que se le cuenta al cliente sobre sus tokens.
 * El valor nunca sale del backend, ni siquiera hacia su dueño.
 */
export interface EstadoToken {
  pais: string;
  configurado: boolean;
  actualizadoEn: string | null;
  /** Cuándo vence, si el propio token lo dice (JWT con `exp`); si no, null */
  venceEn: string | null;
}
