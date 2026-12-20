import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleRef } from '@nestjs/core';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import { BusEnVivo } from '../../src/en-vivo/bus-en-vivo.js';
import {
  EN_CURSO_SIN_AVISOS_MS,
  EnVivoService,
  JUNTAR_MS,
  REPASO_SIN_AVISOS_MS,
} from '../../src/en-vivo/en-vivo.service.js';
import type { FuenteEnVivo } from '../../src/en-vivo/fuentes-en-vivo.js';
import { NotificacionesService } from '../../src/notificaciones/notificaciones.service.js';

/**
 * Nexo en vivo: el backend lee una vez y empuja a todos los paneles lo que
 * cambió, en vez de que cada pestaña pregunte cada 2 s.
 */

type Evento = { evento: string; datos: unknown };

function panel(usuarioId = 'u1') {
  const eventos: Evento[] = [];
  return {
    eventos,
    estados: () => eventos.filter((e) => e.evento === 'estado').map((e) => e.datos),
    suscriptor: { usuarioId, enviar: (evento: string, datos: unknown) => eventos.push({ evento, datos }) },
  };
}

function servicio(fuentes: FuenteEnVivo[]) {
  const s = new EnVivoService({} as SupabaseService, {} as ModuleRef, new BusEnVivo());
  s.usarFuentes(fuentes);
  return s;
}

/** Una fuente de prueba: devuelve lo que diga `valor` y cuenta las lecturas */
function fuente(extra: Partial<FuenteEnVivo> = {}) {
  const estado = { valor: { version: 'v1', enCurso: null as unknown } };
  const leer = vi.fn(async (pais: string) => ({ pais, ...estado.valor }));
  const f: FuenteEnVivo = {
    reporte: 'st',
    paises: ['PE'],
    tablas: ['st_reportes', 'st_actualizaciones'],
    leer,
    enCurso: (d) => !!(d as { enCurso?: unknown }).enCurso,
    ...extra,
  };
  return { f, leer, estado };
}

/** Deja correr el reloj y las promesas pendientes */
async function avanzar(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('Nexo en vivo', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sin paneles conectados no lee nada', async () => {
    const { f, leer } = fuente();
    const s = servicio([f]);
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'PE' });
    await avanzar(60_000);
    expect(leer).not.toHaveBeenCalled();
  });

  it('al conectarse, saluda y manda el estado; después solo lo que cambia', async () => {
    const { f, leer, estado } = fuente();
    const s = servicio([f]);
    const p = panel();
    s.suscribir(p.suscriptor);
    expect(p.eventos[0]).toEqual({ evento: 'hola', datos: { avisos: false } });
    await avanzar(0);
    expect(p.estados()).toEqual([{ reporte: 'st', pais: 'PE', datos: { pais: 'PE', version: 'v1', enCurso: null } }]);

    // Un aviso sin cambio real: se lee, pero no se manda nada
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'PE' });
    await avanzar(JUNTAR_MS + 300);
    expect(leer).toHaveBeenCalledTimes(2);
    expect(p.estados()).toHaveLength(1);

    estado.valor = { version: 'v2', enCurso: null };
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'PE' });
    await avanzar(JUNTAR_MS + 300);
    expect(p.estados()).toHaveLength(2);
    expect((p.estados()[1] as { datos: { version: string } }).datos.version).toBe('v2');
  });

  it('una tanda de avisos seguidos se junta en una sola lectura', async () => {
    const { f, leer } = fuente();
    const s = servicio([f]);
    s.suscribir(panel().suscriptor);
    await avanzar(0);
    leer.mockClear();
    for (let i = 0; i < 10; i++) s.avisoDeTabla({ tabla: 'st_actualizaciones', pais: 'PE' });
    await avanzar(JUNTAR_MS + 300);
    expect(leer).toHaveBeenCalledTimes(1);
  });

  it('un aviso de otra tabla u otro país no relee', async () => {
    const { f, leer } = fuente();
    const s = servicio([f]);
    s.suscribir(panel().suscriptor);
    await avanzar(0);
    leer.mockClear();
    s.avisoDeTabla({ tabla: 'g12_cuadros', pais: 'PE' });
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'CL' });
    await avanzar(JUNTAR_MS + 300);
    expect(leer).not.toHaveBeenCalled();
  });

  it('sin avisos de la base, relee cada 30 s; con una actualización en curso, cada 2 s', async () => {
    const { f, leer, estado } = fuente();
    const s = servicio([f]);
    s.suscribir(panel().suscriptor);
    await avanzar(0);
    leer.mockClear();
    await avanzar(REPASO_SIN_AVISOS_MS + 300);
    expect(leer).toHaveBeenCalledTimes(1);

    estado.valor = { version: 'v1', enCurso: { hechas: 1 } };
    await avanzar(REPASO_SIN_AVISOS_MS + 300);
    leer.mockClear();
    await avanzar(EN_CURSO_SIN_AVISOS_MS * 3 + 300);
    expect(leer.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('cuando se va el último panel, deja de leer', async () => {
    const { f, leer } = fuente();
    const s = servicio([f]);
    const dejar = s.suscribir(panel().suscriptor);
    await avanzar(0);
    dejar();
    leer.mockClear();
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'PE' });
    await avanzar(REPASO_SIN_AVISOS_MS * 2);
    expect(leer).not.toHaveBeenCalled();
    expect(s.conectados).toBe(0);
  });

  it('un panel nuevo recibe al momento lo último que se sabe, sin otra lectura', async () => {
    const { f, leer } = fuente();
    const s = servicio([f]);
    s.suscribir(panel().suscriptor);
    await avanzar(0);
    leer.mockClear();
    const otro = panel('u2');
    s.suscribir(otro.suscriptor);
    expect(otro.estados()).toHaveLength(1);
    expect(leer).not.toHaveBeenCalled();
  });

  it('la parte de cada persona se arma para cada panel', async () => {
    const { f } = fuente({
      reporte: 'cds',
      paraUsuario: (d, usuarioId) => ({ ...(d as object), mio: usuarioId }),
    });
    const s = servicio([f]);
    const a = panel('ana');
    const b = panel('beto');
    s.suscribir(a.suscriptor);
    s.suscribir(b.suscriptor);
    await avanzar(0);
    expect((a.estados()[0] as { datos: { mio: string } }).datos.mio).toBe('ana');
    expect((b.estados()[0] as { datos: { mio: string } }).datos.mio).toBe('beto');
  });

  it('su clave del Excel avisa solo a su panel y relee el G12 de todos los países', async () => {
    const { f, leer } = fuente({ reporte: 'g12', paises: ['PE', 'CL'], tablas: ['g12_claves_carga'] });
    const s = servicio([f]);
    const ana = panel('ana');
    const beto = panel('beto');
    s.suscribir(ana.suscriptor);
    s.suscribir(beto.suscriptor);
    await avanzar(0);
    leer.mockClear();
    s.avisoDeTabla({ tabla: 'g12_claves_carga', pais: null, usuario: 'ana' });
    await avanzar(JUNTAR_MS + 300);
    expect(ana.eventos.some((e) => e.evento === 'mio')).toBe(true);
    expect(beto.eventos.some((e) => e.evento === 'mio')).toBe(false);
    expect(leer.mock.calls.map((c) => c[0]).sort()).toEqual(['CL', 'PE']);
  });

  it('un error al leer no tumba el canal: se reintenta más tarde', async () => {
    const { f, leer } = fuente();
    leer.mockRejectedValueOnce(new Error('Supabase no responde'));
    const s = servicio([f]);
    const p = panel();
    s.suscribir(p.suscriptor);
    await avanzar(0);
    expect(p.estados()).toHaveLength(0);
    await avanzar(REPASO_SIN_AVISOS_MS + 300);
    expect(p.estados()).toHaveLength(1);
  });

  it('un panel que ya no está se quita sin afectar a los demás', async () => {
    const { f, estado } = fuente();
    const s = servicio([f]);
    const bien = panel('ana');
    s.suscribir(bien.suscriptor);
    s.suscribir({
      usuarioId: 'beto',
      enviar: (evento) => {
        if (evento === 'estado') throw new Error('se fue');
      },
    });
    await avanzar(0);
    expect(s.conectados).toBe(1);
    estado.valor = { version: 'v2', enCurso: null };
    s.avisoDeTabla({ tabla: 'st_reportes', pais: 'PE' });
    await avanzar(JUNTAR_MS + 300);
    expect(bien.estados()).toHaveLength(2);
  });

  it('una notificación nueva le llega al momento solo a su dueño', async () => {
    const bus = new BusEnVivo();
    const s = new EnVivoService({} as SupabaseService, {} as ModuleRef, bus);
    s.usarFuentes([]);
    bus.escuchar(({ usuarioId, evento }) => s.enviarA(usuarioId, evento));
    const ana = panel('ana');
    const beto = panel('beto');
    s.suscribir(ana.suscriptor);
    s.suscribir(beto.suscriptor);

    const insert = vi.fn(async () => ({ error: null }));
    const supabase = { admin: { from: () => ({ insert }) } } as unknown as SupabaseService;
    await new NotificacionesService(supabase, bus).avisar('ana', { tipo: 'x', titulo: 't', mensaje: 'm' });
    expect(ana.eventos.map((e) => e.evento)).toContain('avisos');
    expect(beto.eventos.map((e) => e.evento)).not.toContain('avisos');
  });
});

describe('GET /en-vivo', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('abre un text/event-stream, escribe los eventos y se suelta al cerrarse', async () => {
    const { EnVivoController, LATIDO_MS, DURACION_MS } = await import('../../src/en-vivo/en-vivo.controller.js');
    const { EventEmitter } = await import('node:events');
    const s = new EnVivoService({} as SupabaseService, {} as ModuleRef, new BusEnVivo());
    s.usarFuentes([]);
    const req = new EventEmitter();
    const escrito: string[] = [];
    const cabeceras: Record<string, string> = {};
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      status: vi.fn(),
      setHeader: (k: string, v: string) => (cabeceras[k] = v),
      flushHeaders: vi.fn(),
      write: (t: string) => escrito.push(t),
      end: vi.fn(function (this: { writableEnded: boolean }) {
        this.writableEnded = true;
      }),
    });
    new EnVivoController(s).abrir({ id: 'ana' } as never, req as never, res as never);
    expect(cabeceras['Content-Type']).toContain('text/event-stream');
    expect(escrito.join('')).toContain('event: hola\ndata: {"avisos":false}\n\n');
    expect(s.conectados).toBe(1);

    s.enviarA('ana', 'avisos');
    expect(escrito.at(-1)).toBe('event: avisos\ndata: {}\n\n');
    await avanzar(LATIDO_MS);
    expect(escrito.at(-1)).toBe(': latido\n\n');

    req.emit('close');
    expect(s.conectados).toBe(0);

    // Y a los 20 min se cierra solo (el panel se reconecta con su token de ese momento)
    const req2 = new EventEmitter();
    const res2 = Object.assign(new EventEmitter(), { ...res, writableEnded: false, end: vi.fn() });
    new EnVivoController(s).abrir({ id: 'ana' } as never, req2 as never, res2 as never);
    await avanzar(DURACION_MS);
    expect(res2.end).toHaveBeenCalled();
    expect(s.conectados).toBe(0);
  });
});
