import 'reflect-metadata';
import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AparienciaService, VIGENCIA_MS } from '../../src/apariencia/apariencia.service.js';
import { AparienciaDto } from '../../src/apariencia/dto/apariencia.dto.js';
import type { EnVivoService } from '../../src/en-vivo/en-vivo.service.js';
import type { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import type { PerfilService } from '../../src/seguridad/sesion/perfil.service.js';

/** La apariencia de Nexo: quién la cambia, a quién le llega y qué pasa si falta su SQL */

const SIN_TABLA = { code: '42P01', message: 'relation "nexo_apariencia" does not exist' };
const USUARIO = { id: 'u1', email: 'dev@ripley.com' };

function armar({ rol = 'desarrollador', fila = null as string | null, error = null as object | null } = {}) {
  const base = { fila, error };
  const leer = vi.fn(async () => ({ data: base.fila ? { apariencia: base.fila } : null, error: base.error }));
  const upsert = vi.fn(async (v: { apariencia: string }) => {
    if (!base.error) base.fila = v.apariencia;
    return { error: base.error };
  });
  const supabase = { admin: { from: () => ({ select: () => ({ maybeSingle: leer }), upsert }) } };
  const registrarCambio = vi.fn();
  const enviarATodos = vi.fn();
  const servicio = new AparienciaService(
    supabase as unknown as SupabaseService,
    { obtener: async () => ({ rol }) } as unknown as PerfilService,
    { registrarCambio } as unknown as ContextoPeticion,
    { enviarATodos } as unknown as EnVivoService,
  );
  return { servicio, leer, upsert, registrarCambio, enviarATodos, base };
}

describe('Apariencia de Nexo', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('va por fecha si nadie eligió, si falta la tabla o si lo guardado no se conoce', async () => {
    expect(await armar().servicio.leer()).toEqual({ apariencia: 'fecha' });
    expect(await armar({ error: SIN_TABLA }).servicio.leer()).toEqual({ apariencia: 'fecha' });
    expect(await armar({ fila: 'carnaval' }).servicio.leer()).toEqual({ apariencia: 'fecha' });
  });

  it('otro fallo de la base no se disfraza de «por fecha»', async () => {
    const { servicio } = armar({ error: { code: '08006', message: 'sin conexión' } });
    await expect(servicio.leer()).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('recuerda lo leído un minuto', async () => {
    const { servicio, leer, base } = armar({ fila: 'navidad' });
    await servicio.leer();
    await servicio.leer();
    expect(leer).toHaveBeenCalledTimes(1);
    base.fila = 'normal';
    vi.advanceTimersByTime(VIGENCIA_MS + 1);
    expect(await servicio.leer()).toEqual({ apariencia: 'normal' });
  });

  it.each(['desarrollador', 'Desarrollador', 'developer'])('con el rol «%s» la cambia para todos', async (rol) => {
    const { servicio, upsert, registrarCambio, enviarATodos } = armar({ rol, fila: 'navidad' });
    expect(await servicio.cambiar('normal', USUARIO)).toEqual({ apariencia: 'normal' });
    expect(upsert.mock.calls[0][0]).toMatchObject({ id: true, apariencia: 'normal', cambiada_por: USUARIO.email });
    expect(registrarCambio).toHaveBeenCalledWith({ apariencia: 'navidad' }, { apariencia: 'normal' });
    expect(enviarATodos).toHaveBeenCalledWith('apariencia', { apariencia: 'normal' });
    // La lectura siguiente ya es la nueva, sin esperar al minuto
    expect(await servicio.leer()).toEqual({ apariencia: 'normal' });
  });

  it.each(['user', 'admin', null])('con el rol «%s» no se puede', async (rol) => {
    const { servicio, upsert, enviarATodos } = armar({ rol: rol as string });
    await expect(servicio.cambiar('normal', USUARIO)).rejects.toBeInstanceOf(ForbiddenException);
    expect(upsert).not.toHaveBeenCalled();
    expect(enviarATodos).not.toHaveBeenCalled();
  });

  it('sin la tabla, al cambiarla dice qué SQL ejecutar y no avisa a nadie', async () => {
    const { servicio, enviarATodos } = armar({ error: SIN_TABLA });
    await expect(servicio.cambiar('normal', USUARIO)).rejects.toThrow('16-apariencia.sql');
    expect(enviarATodos).not.toHaveBeenCalled();
  });

  it('solo admite las apariencias que existen', async () => {
    for (const apariencia of ['fecha', 'normal', 'navidad', 'anio-nuevo'])
      expect(await validate(plainToInstance(AparienciaDto, { apariencia }))).toHaveLength(0);
    expect(await validate(plainToInstance(AparienciaDto, { apariencia: 'carnaval' }))).toHaveLength(1);
  });
});
