import { BadGatewayException, BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import { esVencida, TareasService } from '../../src/tareas/tareas.service.js';

/**
 * El tablero de tareas: cómo arma las columnas, qué guarda al crear, editar y
 * mover, qué deja en el registro de uso y qué responde si falta su SQL.
 */

const ANA = '11111111-1111-4111-8111-111111111111';
const LUIS = '22222222-2222-4222-8222-222222222222';
const PERFILES = [
  { id: ANA, nombre: 'Ana', apellido: 'Pérez' },
  { id: LUIS, nombre: 'Luis', apellido: null },
];

const fila = (x: Record<string, unknown>) => ({
  id: 't1',
  titulo: 'Revisar mallas',
  descripcion: null,
  estado: 'pendiente',
  prioridad: 'media',
  responsable_id: null,
  fecha_limite: null,
  completada_en: null,
  creado_por: 'ana@ripley.com',
  creado_en: '2026-12-01T10:00:00Z',
  actualizado_en: '2026-12-01T10:00:00Z',
  ...x,
});

/** Un Supabase de mentira: cada tabla responde con lo que se le dé y anota lo que se escribe */
function armar({ tareas = [] as ReturnType<typeof fila>[], sinTabla = false } = {}) {
  const escrito: { op: string; valores?: unknown }[] = [];
  const cambios: { antes: unknown; despues: unknown }[] = [];
  const consulta = (tabla: string) => {
    let op = 'select';
    let valores: unknown;
    const filtros: [string, unknown][] = [];
    const resolver = (uno: boolean) => {
      if (tabla === 'tareas' && sinTabla) return { data: null, error: { code: '42P01', message: 'relation "tareas" does not exist' } };
      if (op !== 'select') escrito.push({ op, valores });
      if (tabla === 'profiles') {
        const r = PERFILES.filter((p) => filtros.every(([k, v]) => (p as Record<string, unknown>)[k] === v));
        return { data: uno ? (r[0] ?? null) : r, error: null };
      }
      if (op === 'insert') return { data: fila(valores as Record<string, unknown>), error: null };
      const r = tareas.filter((t) => filtros.every(([k, v]) => (t as Record<string, unknown>)[k] === v));
      if (op === 'update') return { data: { ...r[0], ...(valores as object) }, error: null };
      return { data: uno ? (r[0] ?? null) : r, error: null };
    };
    const q = {
      select: () => q,
      insert: (v: unknown) => ((op = 'insert'), (valores = v), q),
      update: (v: unknown) => ((op = 'update'), (valores = v), q),
      delete: () => ((op = 'delete'), q),
      eq: (k: string, v: unknown) => (filtros.push([k, v]), q),
      is: (k: string, v: unknown) => (filtros.push([k, v]), q),
      order: async () => resolver(false),
      single: async () => resolver(true),
      maybeSingle: async () => resolver(true),
      // Supabase deja hacer `await` a la consulta sin cerrarla (delete().eq(), select())
      // oxlint-disable-next-line unicorn/no-thenable
      then: (ok: (x: unknown) => unknown) => Promise.resolve(resolver(false)).then(ok),
    };
    return q;
  };
  const supabase = { admin: { from: vi.fn(consulta) } } as unknown as SupabaseService;
  const auditoria = {
    registrarCambio: (antes: unknown, despues: unknown) => cambios.push({ antes, despues }),
  } as unknown as ContextoPeticion;
  return { servicio: new TareasService(supabase, auditoria), escrito, cambios };
}

const ANA_USUARIO = { id: ANA, email: 'ana@ripley.com' };

describe('TareasService', () => {
  it('arma las cuatro columnas en orden, con lo urgente primero y el nombre del responsable', async () => {
    const { servicio } = armar({
      tareas: [
        fila({ id: 'a', prioridad: 'baja' }),
        fila({ id: 'b', prioridad: 'alta', responsable_id: LUIS }),
        fila({ id: 'c', estado: 'hecha' }),
        fila({ id: 'd', prioridad: 'alta', fecha_limite: '2026-12-02' }),
      ],
    });
    const t = await servicio.tablero();
    expect(t.columnas.map((c) => c.titulo)).toEqual(['Pendiente', 'En curso', 'En revisión', 'Hecha']);
    expect(t.columnas[0].tareas.map((x) => x.id)).toEqual(['d', 'b', 'a']);
    expect(t.columnas[0].tareas[1].responsable).toEqual({ id: LUIS, nombre: 'Luis' });
    expect(t.equipo.map((i) => i.nombre)).toEqual(['Ana Pérez', 'Luis']);
    expect(t.resumen).toMatchObject({ total: 4, porEstado: { pendiente: 3, hecha: 1 } });
  });

  it('una tarea vence si su fecha ya pasó y no está hecha', () => {
    expect(esVencida('2026-12-01', 'en_curso', '2026-12-04')).toBe(true);
    expect(esVencida('2026-12-04', 'en_curso', '2026-12-04')).toBe(false);
    expect(esVencida('2026-12-01', 'hecha', '2026-12-04')).toBe(false);
    expect(esVencida(null, 'pendiente', '2026-12-04')).toBe(false);
  });

  it('crea la tarea en «pendiente» con quién la creó y la deja en el registro de uso', async () => {
    const { servicio, escrito, cambios } = armar();
    const t = await servicio.crear({ titulo: 'Cargar la malla de Cyber', responsableId: ANA }, ANA_USUARIO);
    expect(escrito[0]).toMatchObject({
      op: 'insert',
      valores: { estado: 'pendiente', prioridad: 'media', responsable_id: ANA, creado_por: 'ana@ripley.com' },
    });
    expect(t.responsable).toEqual({ id: ANA, nombre: 'Ana Pérez' });
    expect(cambios[0].antes).toBeNull();
  });

  it('no asigna a quien no es usuario del panel', async () => {
    const { servicio, escrito } = armar();
    await expect(
      servicio.crear({ titulo: 'Algo', responsableId: '33333333-3333-4333-8333-333333333333' }, ANA_USUARIO),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(escrito).toHaveLength(0);
  });

  it('al editar solo cambia lo que llega y registra el antes y el después de eso', async () => {
    const { servicio, escrito, cambios } = armar({ tareas: [fila({ prioridad: 'baja' })] });
    await servicio.actualizar('t1', { prioridad: 'alta' }, ANA_USUARIO);
    expect(escrito[0].valores).toMatchObject({ prioridad: 'alta', actualizado_por: 'ana@ripley.com' });
    expect(escrito[0].valores).not.toHaveProperty('titulo');
    expect(cambios[0]).toEqual({ antes: { prioridad: 'baja' }, despues: { prioridad: 'alta' } });
  });

  it('mover a «hecha» anota cuándo, y reabrirla lo borra', async () => {
    const { servicio, escrito } = armar({ tareas: [fila({ estado: 'en_revision' })] });
    const hecha = await servicio.mover('t1', 'hecha', ANA_USUARIO);
    expect(hecha.estado).toBe('hecha');
    expect(hecha.completadaEn).toEqual(expect.any(String));

    const otra = armar({ tareas: [fila({ estado: 'hecha', completada_en: '2026-12-03T12:00:00Z' })] });
    await otra.servicio.mover('t1', 'en_curso', ANA_USUARIO);
    expect(otra.escrito[0].valores).toMatchObject({ estado: 'en_curso', completada_en: null });
    expect(escrito).toHaveLength(1);
  });

  it('mover a la misma columna no escribe nada', async () => {
    const { servicio, escrito } = armar({ tareas: [fila({ estado: 'en_curso' })] });
    await servicio.mover('t1', 'en_curso', ANA_USUARIO);
    expect(escrito).toHaveLength(0);
  });

  it('una tarea que no existe es un 404', async () => {
    const { servicio } = armar();
    await expect(servicio.borrar('nada')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sin la tabla, dice qué SQL ejecutar', async () => {
    const { servicio } = armar({ sinTabla: true });
    const error = await servicio.tablero().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as Error).message).toContain('12-tareas.sql');
  });
});
