import { SetMetadata } from '@nestjs/common';

export const ES_PUBLICO = 'esPublico';

/**
 * Exime a un endpoint del guard global de autenticación.
 * Lo usan el login (sin esto no habría forma de conseguir el primer token) y
 * GET /salud, que Railway llama sin sesión.
 */
export const Publico = () => SetMetadata(ES_PUBLICO, true);
