import type { Request } from 'express';

/**
 * Quién hace la petición, tal como lo resuelve el guard de sesión
 * (seguridad/sesion). Vive aquí, en el núcleo, porque lo lee casi todo el
 * backend —la auditoría, el cliente de Ripley, cada service que actúa en
 * nombre de alguien— y nadie de eso debería depender de cómo se inicia sesión.
 */

/**
 * El usuario ya validado que el guard adjunta a cada request.
 * Solo lleva lo que viene en el token: el rol y los datos personales viven en
 * la tabla `profiles` y se leen aparte, para no tener dos fuentes de verdad.
 */
export interface UsuarioAutenticado {
  id: string;
  email: string;
}

/** Request de Express con el usuario que resolvió el guard */
export interface RequestConUsuario extends Request {
  usuario?: UsuarioAutenticado;
}
