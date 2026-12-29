import { describe, expect, it } from 'vitest';
import { TokenRipleyService } from '../../../src/ripley/token/token-ripley.service.js';
import { vencimientoDeToken } from '../../../src/ripley/token/vencimiento.js';

const jwt = (datos: unknown) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(datos)).toString('base64url')}.firma`;
const EXP = Date.UTC(2027, 0, 5, 12) / 1000;
const VENCE = '2027-01-05T12:00:00.000Z';

describe('vencimientoDeToken', () => {
  it('lee el exp de un JWT, con o sin Bearer y con acentos dentro', () => {
    expect(vencimientoDeToken(jwt({ exp: EXP, nombre: 'José Ñañez' }))).toBe(VENCE);
    expect(vencimientoDeToken(` Bearer ${jwt({ exp: EXP })}\n`)).toBe(VENCE);
  });

  it('acepta el exp en milisegundos', () => {
    expect(vencimientoDeToken(jwt({ exp: EXP * 1000 }))).toBe(VENCE);
  });

  it('da null si el token no lo dice', () => {
    for (const t of ['', 'abcdef123456', 'a.b.c', jwt({ iat: 1 }), jwt({ exp: 'x' }), jwt({ exp: 1e300 }), jwt(null)])
      expect(vencimientoDeToken(t)).toBeNull();
  });
});

describe('TokenRipleyService.estado', () => {
  const servicio = (filas: unknown[]) =>
    new TokenRipleyService(
      { admin: { from: () => ({ select: () => ({ eq: async () => ({ data: filas, error: null }) }) }) } } as never,
      {
        descifrar: (t: string) => {
          if (t === 'roto') throw new Error('ilegible');
          return t;
        },
      } as never,
    );

  it('dice cuándo vence sin devolver nunca el token', async () => {
    const token = jwt({ exp: EXP });
    const estado = await servicio([{ pais: 'PE', actualizado_en: 'ayer', token_cifrado: token }]).estado('u');

    expect(estado).toEqual([
      { pais: 'PE', configurado: true, actualizadoEn: 'ayer', venceEn: VENCE },
      { pais: 'CL', configurado: false, actualizadoEn: null, venceEn: null },
    ]);
    expect(JSON.stringify(estado)).not.toContain(token);
  });

  it('un token ilegible no tumba el estado', async () => {
    const [pe] = await servicio([{ pais: 'PE', actualizado_en: 'ayer', token_cifrado: 'roto' }]).estado('u');
    expect(pe).toMatchObject({ configurado: true, venceEn: null });
  });
});
