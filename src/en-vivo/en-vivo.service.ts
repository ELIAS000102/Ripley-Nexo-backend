import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { faltaFuncion } from '../nucleo/supabase/errores.js';
import { BusEnVivo } from './bus-en-vivo.js';
import { armarFuentes, type FuenteEnVivo, type ReporteEnVivo } from './fuentes-en-vivo.js';

/** El canal privado de Realtime por el que la base avisa de cada cambio (13-en-vivo.sql) */
export const CANAL = 'nexo:cambios';

/** Un aviso de la base: qué tabla cambió y, si la tabla lo tiene, de qué país o de quién */
export interface AvisoDeTabla {
  tabla: string;
  pais?: string | null;
  usuario?: string | null;
}

/** Un panel conectado: a quién pertenece y cómo se le escribe un evento */
export interface Suscriptor {
  usuarioId: string;
  enviar(evento: string, datos: unknown): void;
}

/** Lo último leído de una fuente en un país, y cuándo toca releerla */
interface Tema {
  fuente: FuenteEnVivo;
  pais: string;
  dato?: unknown;
  json?: string;
  proxima: number;
  leyendo: boolean;
  /** Llegó un aviso mientras se leía: se vuelve a leer al terminar */
  otraVez: boolean;
}

/** Varios avisos seguidos (una publicación del G12 escribe varias tablas) se juntan en una lectura */
export const JUNTAR_MS = 300;
/** Con los avisos de la base: mientras hay una actualización en curso, por si quien la corría se cayó */
export const EN_CURSO_CON_AVISOS_MS = 10_000;
/** Sin ellos (falta el SQL o se cortó Realtime): el progreso, como antes, cada 2 s */
export const EN_CURSO_SIN_AVISOS_MS = 2_000;
/** Con los avisos de la base: un repaso cada 3 min (lo que vence por tiempo, como un Excel que se desconecta) */
export const REPASO_CON_AVISOS_MS = 3 * 60_000;
/** Sin ellos: cada 30 s */
export const REPASO_SIN_AVISOS_MS = 30_000;
/** Tras un error al leer, no se insiste antes de esto */
export const TRAS_ERROR_MS = 30_000;
const TIC_MS = 250;

/**
 * Nexo en vivo: en vez de que cada pestaña pregunte cada 2 s si algo cambió,
 * el backend lee **una vez** el estado de cada reporte cuando la base avisa de
 * un cambio y lo empuja a todos los paneles conectados (GET /en-vivo).
 *
 * - La base avisa por Realtime (canal privado, solo la service role lo escucha)
 *   desde triggers en las tablas de los reportes. Así también llega lo que no
 *   pasa por el backend, como el Excel de DD Lima.
 * - Solo se empuja lo que cambió (se compara con lo último enviado).
 * - Mientras una actualización está en curso, su progreso llega a todos.
 * - Sin paneles conectados no se lee nada.
 * - Sin los avisos de la base (falta 13-en-vivo.sql o se cortó Realtime), el
 *   backend relee por su cuenta: 2 s con una actualización en curso y 30 s si
 *   no. Una lectura para todos, no una por pestaña.
 *
 * Supone una sola réplica del backend: es la que tiene a los paneles conectados.
 */
@Injectable()
export class EnVivoService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EnVivoService.name);
  private readonly suscriptores = new Set<Suscriptor>();
  private temas: Tema[] = [];
  private tic: ReturnType<typeof setInterval> | null = null;
  private canal: RealtimeChannel | null = null;
  private dejarDeEscuchar: (() => void) | null = null;
  /** Si los avisos de la base llegan: se confirma con una prueba de ida y vuelta al suscribirse */
  private avisosActivos = false;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly modulos: ModuleRef,
    private readonly bus: BusEnVivo,
  ) {}

  onApplicationBootstrap(): void {
    this.usarFuentes(armarFuentes(this.modulos));
    this.dejarDeEscuchar = this.bus.escuchar(({ usuarioId, evento, datos }) => this.enviarA(usuarioId, evento, datos));
    // En las pruebas no se abre ninguna conexión
    if (!process.env.VITEST && process.env.EN_VIVO !== 'no') this.escucharLaBase();
  }

  onModuleDestroy(): void {
    this.pararTic();
    this.dejarDeEscuchar?.();
    if (this.canal) void this.supabase.admin.removeChannel(this.canal).catch(() => undefined);
    this.canal = null;
  }

  /** Las fuentes a empujar (en las pruebas se pasan a mano) */
  usarFuentes(fuentes: FuenteEnVivo[]): void {
    this.temas = fuentes.flatMap((fuente) =>
      fuente.paises.map((pais) => ({ fuente, pais, proxima: 0, leyendo: false, otraVez: false })),
    );
  }

  get conAvisos(): boolean {
    return this.avisosActivos;
  }

  get conectados(): number {
    return this.suscriptores.size;
  }

  /**
   * Un panel que se conecta: recibe al momento lo último que se sabe de cada
   * reporte y, después, cada cambio. Devuelve cómo desconectarlo.
   */
  suscribir(suscriptor: Suscriptor): () => void {
    this.suscriptores.add(suscriptor);
    this.enviarSeguro(suscriptor, 'hola', { avisos: this.avisosActivos });
    for (const tema of this.temas) {
      if (tema.json !== undefined) this.enviarTema(suscriptor, tema);
    }
    if (!this.tic) {
      // Lo que se sabía antes de quedarse sin paneles puede estar viejo: se relee todo
      const ahora = Date.now();
      for (const tema of this.temas) tema.proxima = Math.min(tema.proxima, ahora);
      this.tic = setInterval(() => this.revisar(), TIC_MS);
      this.tic.unref?.();
      this.revisar();
    }
    return () => {
      this.suscriptores.delete(suscriptor);
      if (!this.suscriptores.size) this.pararTic();
    };
  }

  /** Un aviso de la base: se relee (juntando los que lleguen seguidos) lo que dependa de esa tabla */
  avisoDeTabla(aviso: AvisoDeTabla): void {
    if (!aviso?.tabla) return;
    const cuando = Date.now() + JUNTAR_MS;
    for (const tema of this.temas) {
      if (!tema.fuente.tablas.includes(aviso.tabla)) continue;
      if (aviso.pais && aviso.pais !== tema.pais) continue;
      if (tema.leyendo) tema.otraVez = true;
      else tema.proxima = Math.min(tema.proxima, cuando);
    }
    // Su Excel de carga (la clave, si está conectado) es solo suyo: que su panel relea su estado
    if (aviso.tabla === 'g12_claves_carga' && aviso.usuario) this.enviarA(aviso.usuario, 'mio', { reporte: 'g12' });
  }

  /** Lo que toca leer ahora: cada tema a su ritmo, nunca dos lecturas del mismo a la vez */
  revisar(): void {
    if (!this.suscriptores.size) return;
    const ahora = Date.now();
    for (const tema of this.temas) {
      if (!tema.leyendo && tema.proxima <= ahora) void this.leer(tema);
    }
  }

  private async leer(tema: Tema): Promise<void> {
    tema.leyendo = true;
    tema.otraVez = false;
    let espera: number;
    try {
      const dato = await tema.fuente.leer(tema.pais);
      const json = JSON.stringify(dato ?? null);
      if (json !== tema.json) {
        tema.json = json;
        tema.dato = dato ?? null;
        for (const s of this.suscriptores) this.enviarTema(s, tema);
      }
      espera = this.ritmo(tema);
    } catch (e) {
      this.logger.debug(`No se pudo leer ${tema.fuente.reporte} de ${tema.pais}: ${(e as Error).message ?? e}`);
      espera = TRAS_ERROR_MS;
    } finally {
      tema.leyendo = false;
    }
    tema.proxima = Date.now() + (tema.otraVez ? JUNTAR_MS : espera);
  }

  private ritmo(tema: Tema): number {
    const enCurso = tema.fuente.enCurso?.(tema.dato) ?? false;
    if (enCurso) return this.avisosActivos ? EN_CURSO_CON_AVISOS_MS : EN_CURSO_SIN_AVISOS_MS;
    return this.avisosActivos ? REPASO_CON_AVISOS_MS : REPASO_SIN_AVISOS_MS;
  }

  private enviarTema(s: Suscriptor, tema: Tema): void {
    const { fuente, pais, dato } = tema;
    const datos = fuente.paraUsuario ? fuente.paraUsuario(dato, s.usuarioId) : dato;
    this.enviarSeguro(s, 'estado', { reporte: fuente.reporte satisfies ReporteEnVivo, pais, datos });
  }

  /** Un evento solo para los paneles de esa persona */
  enviarA(usuarioId: string, evento: string, datos?: unknown): void {
    for (const s of this.suscriptores) {
      if (s.usuarioId === usuarioId) this.enviarSeguro(s, evento, datos ?? {});
    }
  }

  private enviarSeguro(s: Suscriptor, evento: string, datos: unknown): void {
    try {
      s.enviar(evento, datos);
    } catch {
      // Un panel que se fue a medias: se le quita
      this.suscriptores.delete(s);
    }
  }

  private pararTic(): void {
    if (this.tic) clearInterval(this.tic);
    this.tic = null;
  }

  /** Cambia el ritmo: sin avisos, lo que esperaba 3 min se relee ya al ritmo corto */
  private marcarAvisos(activos: boolean): void {
    if (this.avisosActivos === activos) return;
    this.avisosActivos = activos;
    if (activos) this.logger.log('Nexo en vivo: llegan los avisos de la base');
    else {
      this.logger.warn('Nexo en vivo: sin los avisos de la base; el backend relee los reportes cada 30 s');
      const tope = Date.now() + REPASO_SIN_AVISOS_MS;
      for (const tema of this.temas) tema.proxima = Math.min(tema.proxima, tope);
    }
    for (const s of this.suscriptores) this.enviarSeguro(s, 'hola', { avisos: activos });
  }

  /**
   * Se suscribe al canal de la base. Supabase reintenta solo si se corta; cada
   * vez que vuelve, una prueba de ida y vuelta (nexo_en_vivo_probar) confirma
   * que los avisos llegan (que el SQL está).
   */
  private escucharLaBase(): void {
    try {
      const canal = this.supabase.admin.channel(CANAL, { config: { private: true } });
      canal.on('broadcast', { event: 'cambio' }, (m) => {
        if (m.payload) this.avisoDeTabla(m.payload as AvisoDeTabla);
      });
      canal.on('broadcast', { event: 'prueba' }, () => this.marcarAvisos(true));
      canal.subscribe((estado) => {
        if (estado === 'SUBSCRIBED') void this.probar();
        else this.marcarAvisos(false);
      });
      this.canal = canal;
    } catch (e) {
      this.logger.warn(`Nexo en vivo: no se pudo abrir el canal de la base: ${(e as Error).message ?? e}`);
    }
  }

  private async probar(): Promise<void> {
    const { error } = await this.supabase.admin.rpc('nexo_en_vivo_probar');
    if (!error) return;
    this.marcarAvisos(false);
    this.logger.warn(
      faltaFuncion(error)
        ? 'Nexo en vivo: falta ejecutar docs/sql/supabase/13-en-vivo.sql en Supabase'
        : `Nexo en vivo: la prueba del canal falló: ${error.message}`,
    );
  }
}
