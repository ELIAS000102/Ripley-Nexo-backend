import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModoAgenteService } from '../../../src/seguridad/agente/modo.service.js';

/**
 * El modo editor: lo que decide si el agente puede escribir. Que lo compruebe
 * antes de cada cambio se fija en agente-v3/aplicar.spec.ts.
 */

describe('ModoAgenteService', () => {
  let modo: ModoAgenteService;

  beforeEach(() => {
    modo = new ModoAgenteService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('arranca en consultor', () => {
    expect(modo.estado('ana').modo).toBe('consultor');
  });

  it('caduca solo a la media hora', () => {
    vi.useFakeTimers();

    modo.activar('ana');
    expect(modo.estado('ana').modo).toBe('editor');

    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(modo.estado('ana').modo).toBe('editor');

    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(modo.estado('ana').modo).toBe('consultor');
  });

  it('volver a activarlo renueva el tiempo', () => {
    vi.useFakeTimers();

    modo.activar('ana');
    vi.advanceTimersByTime(29 * 60 * 1000);
    modo.activar('ana');

    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(modo.estado('ana').modo).toBe('editor');
  });

  it('informa de cuánto queda, para que el panel pueda avisar', () => {
    const estado = modo.activar('ana');

    expect(estado.modo).toBe('editor');
    expect(estado.minutosRestantes).toBeGreaterThan(25);
    expect(estado.expiraEn).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('es de cada persona: el de una no vale para otra', () => {
    modo.activar('ana');

    expect(modo.estado('luis').modo).toBe('consultor');
  });

  it('desactivarlo vuelve a consultor en el acto', () => {
    modo.activar('ana');
    modo.desactivar('ana');

    expect(modo.estado('ana').modo).toBe('consultor');
  });
});
