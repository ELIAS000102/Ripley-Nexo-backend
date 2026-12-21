import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { esDuplicado, falloSupabase, faltaTabla } from '../nucleo/supabase/errores.js';
import { asegurarTurnoDelPais } from '../reportes/comun/turno-pais.js';
import type { FotoMapaRutas } from './interfaces/mapa-rutas.interface.js';

/** Sin latido en este tiempo, una actualización quedó abandonada (el backend se reinició a mitad) */
const ABANDONADA_MS = 3 * 60_000;
const DIAS_HISTORIAL = 30;
export const SQL_MAPA_RUTAS =
  'Faltan las tablas del mapa de rutas en Supabase: ejecuta docs/sql/supabase/14-mapa-rutas.sql.';

export type EstadoActualizacionMapa = 'en_curso' | 'terminada' | 'cancelada' | 'abandonada' | 'fallida';

/** Un OPL de una actualización: cuántas zonas lleva de cuántas */
export interface PasoMapa {
  clave: string;
  titulo: string;
  total: number;
  hechas: number;
  errores: number;
}

export interface ActualizacionMapa {
  id: string;
  pais: string;
  estado: EstadoActualizacionMapa;
  usuarioEmail: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number;
  total: number;
  actual: string | null;
  error: string | null;
  pasos: PasoMapa[];
  /** Un OPL (`opl`), unos grupos (`grupos`) o todo el país (los dos null) */
  parametros: ParametrosActualizacionMapa | null;
}

export interface ParametrosActualizacionMapa {
  opl: string | null;
  /** Los grupos leídos, por id y con su nombre (para el aviso) */
  grupos?: { id: string; nombre: string }[] | null;
}

interface FilaActualizacion {
  id: string;
  pais: string;
  estado: EstadoActualizacionMapa;
  usuario_email: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number | null;
  total: number | null;
  actual: string | null;
  error: string | null;
  pasos?: PasoMapa[] | null;
  parametros?: ParametrosActualizacionMapa | null;
}

const aActualizacion = (f: FilaActualizacion): ActualizacionMapa => ({
  id: f.id,
  pais: f.pais,
  estado: f.estado,
  usuarioEmail: f.usuario_email,
  inicio: f.inicio,
  fin: f.fin,
  latido: f.latido,
  hechas: f.hechas ?? 0,
  total: f.total ?? 0,
  actual: f.actual,
  error: f.error,
  pasos: f.pasos ?? [],
  parametros: f.parametros ?? null,
});

/**
 * Lo que el mapa de rutas guarda en Supabase (14-mapa-rutas.sql), como los reportes:
 * - `mapa_rutas_actualizaciones`: quién actualiza, cuánto lleva y cómo terminó. Una a
 *   la vez por país (índice único), y ninguna mientras esa persona actualiza un
 *   reporte del mismo país;
 * - `mapa_rutas_fotos`: la última foto de cada país, la que ve todo el equipo.
 *
 * La configuración (qué OPL) va en la tabla común `reportes`, tipo `mapa_rutas`.
 */
@Injectable()
export class DatosMapaRutasService {
  private readonly logger = new Logger(DatosMapaRutasService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /** La que está en curso en el país; una sin latido hace rato se da por abandonada */
  async enCurso(pais: string): Promise<ActualizacionMapa | null> {
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .eq('estado', 'en_curso')
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer la actualización en curso de las rutas del mapa');
    }
    if (!data) return null;
    const a = aActualizacion(data as FilaActualizacion);
    if (Date.now() - new Date(a.latido ?? a.inicio).getTime() > ABANDONADA_MS) {
      await this.terminar(a.id, 'abandonada', 'El backend dejó de dar señal de vida (se reinició a mitad).');
      return null;
    }
    return a;
  }

  /** La última que terminó, bien o no */
  async ultima(pais: string): Promise<ActualizacionMapa | null> {
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .neq('estado', 'en_curso')
      .order('inicio', { ascending: false })
      .limit(1);
    if (error) return null;
    const fila = ((data ?? []) as FilaActualizacion[])[0];
    return fila ? aActualizacion(fila) : null;
  }

  /** Toma el turno del país. 409 si alguien ya actualiza, o si esta persona actualiza un reporte del país */
  async crear(
    pais: string,
    usuario: UsuarioAutenticado,
    parametros: ParametrosActualizacionMapa,
    pasos: PasoMapa[],
  ): Promise<ActualizacionMapa> {
    const otra = await this.enCurso(pais);
    if (otra) throw ocupado(otra);
    await asegurarTurnoDelPais(this.supabase.admin, pais, 'rutas', usuario.id);
    const ahora = new Date().toISOString();
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_actualizaciones')
      .insert({
        pais,
        estado: 'en_curso',
        usuario_id: usuario.id,
        usuario_email: usuario.email ?? null,
        inicio: ahora,
        latido: ahora,
        hechas: 0,
        total: pasos.reduce((n, p) => n + p.total, 0),
        actual: 'Leyendo las zonas de los OPL',
        pasos,
        parametros,
      })
      .select('*')
      .single();
    if (esDuplicado(error)) {
      const enMarcha = await this.enCurso(pais);
      throw enMarcha
        ? ocupado(enMarcha)
        : new ConflictException('Alguien acaba de empezar a actualizar las rutas del mapa. Espera a que termine.');
    }
    if (error || !data) falloSupabase(this.logger, error, 'empezar la actualización de las rutas del mapa', SQL_MAPA_RUTAS);
    const limite = new Date(Date.now() - DIAS_HISTORIAL * 86_400_000).toISOString();
    void Promise.resolve(
      this.supabase.admin.from('mapa_rutas_actualizaciones').delete().lt('inicio', limite),
    ).catch(() => undefined);
    return aActualizacion(data as FilaActualizacion);
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo cancelarla o darla por abandonada) */
  async latir(
    id: string,
    avance: { hechas?: number; total?: number; actual?: string | null; pasos?: PasoMapa[] } = {},
  ): Promise<boolean> {
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_actualizaciones')
      .update({ latido: new Date().toISOString(), ...avance })
      .eq('id', id)
      .eq('estado', 'en_curso')
      .select('id');
    if (error) return true;
    return (data ?? []).length > 0;
  }

  async terminar(id: string, estado: Exclude<EstadoActualizacionMapa, 'en_curso'>, error?: string | null) {
    await this.supabase.admin
      .from('mapa_rutas_actualizaciones')
      .update({ estado, fin: new Date().toISOString(), error: error ?? null, actual: null })
      .eq('id', id)
      .eq('estado', 'en_curso');
  }

  // ───────── La foto de cada país ─────────

  async guardarFoto(foto: FotoMapaRutas): Promise<void> {
    const { error } = await this.supabase.admin.from('mapa_rutas_fotos').upsert(
      {
        pais: foto.pais,
        generado: foto.generado,
        usuario_email: foto.usuarioEmail,
        actualizacion_id: foto.actualizacionId,
        foto,
      },
      { onConflict: 'pais' },
    );
    if (error) falloSupabase(this.logger, error, 'guardar la foto de las rutas del mapa', SQL_MAPA_RUTAS);
  }

  async leerFoto(pais: string): Promise<FotoMapaRutas | null> {
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_fotos')
      .select('foto')
      .eq('pais', pais)
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer la foto de las rutas del mapa');
    }
    return ((data as { foto?: FotoMapaRutas } | null)?.foto ?? null) as FotoMapaRutas | null;
  }

  /** Cuándo se generó la foto guardada: la versión que miran los paneles */
  async versionFoto(pais: string): Promise<string | null> {
    const { data, error } = await this.supabase.admin
      .from('mapa_rutas_fotos')
      .select('generado')
      .eq('pais', pais)
      .maybeSingle();
    if (error) return null;
    return (data as { generado?: string } | null)?.generado ?? null;
  }
}

export function ocupado(a: ActualizacionMapa) {
  return new ConflictException(
    `${a.usuarioEmail ?? 'Otra persona'} está actualizando las rutas del mapa de ${a.pais} (${a.hechas} de ${a.total} zonas). Cuando termine, lo verás aquí.`,
  );
}
