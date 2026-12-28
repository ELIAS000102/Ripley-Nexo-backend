import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CADA_MS, LimpiezaService, PRIMERA_MS } from '../../src/limpieza/limpieza.service.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';

/** La limpieza diaria: a su hora, y sin romper nada si falta el SQL o la base no responde */
function montar(respuesta: () => Promise<unknown> = async () => ({ data: { mensajes: 2 }, error: null })) {
  const rpc = vi.fn(respuesta);
  return { rpc, limpieza: new LimpiezaService({ admin: { rpc } } as unknown as SupabaseService) };
}

describe('La limpieza diaria', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('corre al rato de arrancar y después una vez al día, hasta que se para', async () => {
    const { rpc, limpieza } = montar();
    limpieza.programar();
    await vi.advanceTimersByTimeAsync(PRIMERA_MS - 1);
    expect(rpc).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('nexo_limpiar_antiguos');
    await vi.advanceTimersByTimeAsync(CADA_MS * 2);
    expect(rpc).toHaveBeenCalledTimes(3);
    limpieza.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(CADA_MS * 2);
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it('sin el SQL, o si la base falla, no rompe', async () => {
    const sinSql = montar(async () => ({ data: null, error: { code: 'PGRST202', message: 'no existe' } }));
    await expect(sinSql.limpieza.limpiar()).resolves.toBeUndefined();
    const caida = montar(async () => Promise.reject(new Error('sin red')));
    await expect(caida.limpieza.limpiar()).resolves.toBeUndefined();
  });
});
