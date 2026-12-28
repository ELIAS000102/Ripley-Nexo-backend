import { describe, expect, it, vi } from 'vitest';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import { ChatsService } from '../../src/chats/chats.service.js';

/**
 * chat_mensajes.datos: la respuesta entera de la v3 del agente, para que el panel
 * vuelva a dibujar sus tablas al reabrir el chat (agente-v3/PLAN.md).
 *
 * Lo que se fija: que se guarda solo en las respuestas del agente que la traen, y
 * que vuelve al leer el chat.
 */
function armar() {
  const insertado: unknown[] = [];
  const seleccionado: string[] = [];
  const from = vi.fn((tabla: string) => {
    if (tabla === 'chats') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'c1', titulo: 'Un chat', usuario_id: 'ana' },
              error: null,
            }),
          }),
        }),
        update: () => ({ eq: async () => ({ error: null }) }),
      };
    }
    const respuesta = (campos: string) => {
      seleccionado.push(campos);
      return { data: [{ id: 1, rol: 'agente', texto: 'F', creado_en: 'x' }], error: null };
    };
    return {
      insert: (fila: Record<string, unknown>) => {
        insertado.push(fila);
        return {
          select: (campos: string) => ({
            single: async () => {
              const r = respuesta(campos);
              return { ...r, data: r.data?.[0] ?? null };
            },
          }),
        };
      },
      select: (campos: string) => ({ eq: () => ({ order: async () => respuesta(campos) }) }),
    };
  });
  const servicio = new ChatsService({ admin: { from } } as unknown as SupabaseService);
  return { servicio, insertado, seleccionado };
}

const DATOS = { v: 3, tipo: 'resultado', frase: 'F', resultados: [] };

describe('chat_mensajes.datos (la v3 del agente)', () => {
  it('una respuesta del agente con sus datos los guarda; sin datos, como siempre', async () => {
    const { servicio, insertado } = armar();
    await servicio.agregarMensaje('ana', 'c1', 'agente', 'F', DATOS);
    await servicio.agregarMensaje('ana', 'c1', 'agente', 'otra');
    expect(insertado).toEqual([
      { chat_id: 'c1', rol: 'agente', texto: 'F', datos: DATOS },
      { chat_id: 'c1', rol: 'agente', texto: 'otra' },
    ]);
  });

  it('lo que escribe la persona nunca lleva datos', async () => {
    const { servicio, insertado } = armar();
    await servicio.agregarMensaje('ana', 'c1', 'usuario', 'hola', DATOS);
    expect(insertado).toEqual([{ chat_id: 'c1', rol: 'usuario', texto: 'hola' }]);
  });

  it('al leer el chat vienen los datos', async () => {
    const { servicio, seleccionado } = armar();
    await servicio.mensajes('ana', 'c1');
    expect(seleccionado.at(-1)).toContain('datos');
  });
});
