import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import { SaludModule } from '../../src/salud/salud.module.js';
import { CacheSesiones } from '../../src/seguridad/sesion/cache-sesiones.service.js';
import { SupabaseAuthGuard } from '../../src/seguridad/sesion/guards/supabase-auth.guard.js';

/**
 * Railway pregunta sin sesión: si el guard la pidiera, respondería 401 y
 * ningún despliegue llegaría a publicarse.
 */
describe('GET /salud', () => {
  let app: INestApplication;
  const getUser = vi.fn();

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [SaludModule],
      providers: [
        CacheSesiones,
        { provide: SupabaseService, useValue: { anon: { auth: { getUser } } } },
        { provide: ContextoPeticion, useValue: { identificarUsuario: vi.fn() } },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
      ],
    }).compile();
    app = modulo.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(() => app.close());

  it('responde 200 sin sesión y sin preguntar a Supabase', async () => {
    const r = await request(app.getHttpServer()).get('/salud').expect(200);
    expect(r.body).toEqual({ ok: true });
    expect(getUser).not.toHaveBeenCalled();
  });
});
