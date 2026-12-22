import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UsuarioAutenticado } from '../../../src/nucleo/contexto/usuario.interface.js';
import { InterrupcionAgenteController } from '../../../src/seguridad/agente/interrupcion.controller.js';
import { InterrupcionAgenteService } from '../../../src/seguridad/agente/interrupcion.service.js';

/**
 * El botón "Detener" del chat: la petición detenida queda apuntada a nombre de
 * quien la detuvo. Que el agente no lea ni escriba nada más se fija en
 * agente-v3/motor.spec.ts y agente-v3/turno.spec.ts.
 */
describe('InterrupcionAgenteService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sin interrumpir, nada está interrumpido', () => {
    const s = new InterrupcionAgenteService();

    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(false);
    expect(s.estaInterrumpida(undefined, 'ana')).toBe(false);
    expect(s.estaInterrumpida(null, 'ana')).toBe(false);
  });

  it('detiene esa petición y no las demás', () => {
    const s = new InterrupcionAgenteService();

    expect(s.interrumpir('peticion-1', 'ana')).toEqual({ interrumpida: true });
    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(true);
    expect(s.estaInterrumpida('peticion-2', 'ana')).toBe(false);
  });

  it('la petición de otra persona no se toca, ni aunque la detenga antes', () => {
    const s = new InterrupcionAgenteService();
    s.interrumpir('peticion-1', 'luis');
    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(false);

    s.interrumpir('peticion-1', 'ana');
    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(true);
  });

  it('caduca a los quince minutos', () => {
    vi.useFakeTimers();
    const s = new InterrupcionAgenteService();
    s.interrumpir('peticion-1', 'ana');

    vi.advanceTimersByTime(14 * 60 * 1000);
    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(true);
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(s.estaInterrumpida('peticion-1', 'ana')).toBe(false);
  });

  it('no crece sin control: con demasiadas, caen las más antiguas', () => {
    const s = new InterrupcionAgenteService();
    for (let i = 0; i <= 2000; i++) s.interrumpir(`p-${i}`, 'ana');

    expect(s.estaInterrumpida('p-0', 'ana')).toBe(false);
    expect(s.estaInterrumpida('p-1', 'ana')).toBe(true);
    expect(s.estaInterrumpida('p-2000', 'ana')).toBe(true);
  });

  it('la ruta del panel la detiene a nombre de quien tiene la sesión', () => {
    const s = new InterrupcionAgenteService();
    const r = new InterrupcionAgenteController(s).interrumpir({ id: 'ana' } as UsuarioAutenticado, {
      peticion: 'peticion-panel-1',
    });

    expect(r).toEqual({ interrumpida: true });
    expect(s.estaInterrumpida('peticion-panel-1', 'ana')).toBe(true);
  });
});
