/**
 * Cuándo vence un token, si lo trae escrito dentro.
 *
 * Un JWT lleva su vencimiento (`exp`) en la segunda parte, que va en base64 y se
 * lee sin clave. No se comprueba la firma: es solo para avisar a su dueño, quien
 * decide si el token vale sigue siendo Ripley. Un token opaco, o un JWT sin
 * `exp`, da null: su duración no se sabe hasta que Ripley responde 401.
 */
export function vencimientoDeToken(token: string): string | null {
  const partes = token
    .trim()
    .replace(/^Bearer\s+/i, '')
    .split('.');
  if (partes.length !== 3) return null;

  try {
    const datos = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8')) as { exp?: unknown } | null;
    const exp = Number(datos?.exp);
    if (!Number.isFinite(exp) || exp <= 0) return null;

    // El estándar son segundos; hay emisores que lo ponen en milisegundos
    return new Date(exp > 1e11 ? exp : exp * 1000).toISOString();
  } catch {
    return null;
  }
}
