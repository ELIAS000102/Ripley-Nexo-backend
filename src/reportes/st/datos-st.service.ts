import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { enTrozos, leerTodo } from '../../nucleo/supabase/leer-todo.js';
import { esDuplicado, falloSupabase, faltaTabla } from '../../nucleo/supabase/errores.js';
import type { ReporteSt, TipoIdsSt } from './interfaces/reporte-st.interface.js';

/** Sin latido en este tiempo, una actualización quedó abandonada (el backend se reinició a mitad) */
const ABANDONADA_MS = 3 * 60_000;
const DIAS_HISTORIAL = 30;

export interface FilaIdsSt {
  firma: string;
  tipo: TipoIdsSt;
  ids: unknown;
  consultadoEn: string;
}

export type EstadoActualizacionSt = 'en_curso' | 'terminada' | 'cancelada' | 'abandonada' | 'fallida';
export interface ActualizacionSt {
  id: string;
  pais: string;
  estado: EstadoActualizacionSt;
  usuarioEmail: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number;
  total: number;
  actual: string | null;
  error: string | null;
}

interface FilaActualizacion {
  id: string;
  pais: string;
  estado: EstadoActualizacionSt;
  usuario_email: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number;
  total: number;
  actual: string | null;
  error: string | null;
}
const aActualizacion = (f: FilaActualizacion): ActualizacionSt => ({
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
});

/**
 * Lo que el Reporte ST guarda en Supabase, como el G12:
 * - `st_ids`: los ids de Ripley de cada tienda (sus dos agendas y lo del
 *   simulador), consultados una vez;
 * - `st_actualizaciones`: quién actualiza, cuánto lleva y cómo terminó. Una a
 *   la vez por país (lo asegura un índice único);
 * - `st_reportes`: el último reporte de cada país, el que ve todo el equipo.
 *
 * Sin las tablas (SQL sin correr), los ids se consultan en cada actualización y
 * actualizar responde qué SQL ejecutar.
 */
@Injectable()
export class DatosStService {
  private readonly logger = new Logger(DatosStService.name);

  constructor(private readonly supabase: SupabaseService) {}

  // ───────── Ids ─────────

  async cargarIds(pais: string): Promise<Map<string, FilaIdsSt>> {
    const { data, error } = await leerTodo((desde, hasta) =>
      this.supabase.admin
        .from('st_ids')
        .select('firma, tipo, ids, consultado_en')
        .eq('pais', pais)
        .order('firma')
        .range(desde, hasta),
    );
    if (error) {
      this.avisar(error, 'leer los ids');
      return new Map();
    }
    return new Map(
      ((data ?? []) as Array<{ firma: string; tipo: TipoIdsSt; ids: unknown; consultado_en: string }>).map((f) => [
        f.firma,
        { firma: f.firma, tipo: f.tipo, ids: f.ids, consultadoEn: f.consultado_en },
      ]),
    );
  }

  async guardarIds(pais: string, filas: FilaIdsSt[]): Promise<void> {
    if (!filas.length) return;
    const { error } = await this.supabase.admin.from('st_ids').upsert(
      filas.map((f) => ({ pais, firma: f.firma, tipo: f.tipo, ids: f.ids, consultado_en: f.consultadoEn })),
      { onConflict: 'pais,firma' },
    );
    if (error) this.avisar(error, 'guardar los ids');
  }

  /** Olvida los ids del país (o solo esas firmas): se vuelven a consultar en la próxima actualización */
  async olvidarIds(pais: string, firmas?: string[]): Promise<number> {
    if (firmas && !firmas.length) return 0;
    let olvidados = 0;
    for (const trozo of firmas ? enTrozos(firmas) : [null]) {
      let consulta = this.supabase.admin.from('st_ids').delete().eq('pais', pais);
      if (trozo) consulta = consulta.in('firma', trozo);
      const { data, error } = await consulta.select('firma');
      if (error) {
        this.avisar(error, 'olvidar los ids');
        return olvidados;
      }
      olvidados += (data ?? []).length;
    }
    return olvidados;
  }

  // ───────── Actualizaciones ─────────

  /** La que está en curso en el país; una sin latido hace rato se da por abandonada */
  async enCurso(pais: string): Promise<ActualizacionSt | null> {
    const { data, error } = await this.supabase.admin
      .from('st_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .eq('estado', 'en_curso')
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer la actualización en curso del Reporte ST');
    }
    if (!data) return null;
    const a = aActualizacion(data as FilaActualizacion);
    if (Date.now() - new Date(a.latido ?? a.inicio).getTime() > ABANDONADA_MS) {
      await this.terminar(a.id, 'abandonada', 'El backend dejó de dar señal de vida (se reinició a mitad).');
      return null;
    }
    return a;
  }

  async ultima(pais: string): Promise<ActualizacionSt | null> {
    const { data, error } = await this.supabase.admin
      .from('st_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .neq('estado', 'en_curso')
      .order('inicio', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return null;
    return data ? aActualizacion(data as FilaActualizacion) : null;
  }

  async crear(pais: string, usuario: UsuarioAutenticado, total: number): Promise<ActualizacionSt> {
    const otra = await this.enCurso(pais);
    if (otra) throw this.ocupado(otra);
    const ahora = new Date().toISOString();
    const { data, error } = await this.supabase.admin
      .from('st_actualizaciones')
      .insert({
        pais,
        estado: 'en_curso',
        usuario_id: usuario.id,
        usuario_email: usuario.email ?? null,
        inicio: ahora,
        latido: ahora,
        hechas: 0,
        total,
      })
      .select('*')
      .single();
    if (esDuplicado(error)) {
      const enMarcha = await this.enCurso(pais);
      throw enMarcha
        ? this.ocupado(enMarcha)
        : new ConflictException('Alguien acaba de empezar a actualizar el Reporte ST. Espera a que termine.');
    }
    if (error || !data)
      falloSupabase(
        this.logger,
        error,
        'empezar la actualización del Reporte ST',
        'Faltan las tablas del Reporte ST en Supabase: ejecuta docs/sql/supabase/10-reporte-st.sql.',
      );
    const limite = new Date(Date.now() - DIAS_HISTORIAL * 86_400_000).toISOString();
    void Promise.resolve(this.supabase.admin.from('st_actualizaciones').delete().lt('inicio', limite)).catch(
      () => undefined,
    );
    return aActualizacion(data as FilaActualizacion);
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo darla por abandonada) */
  async latir(id: string, avance: { hechas?: number; actual?: string | null } = {}): Promise<boolean> {
    const { data, error } = await this.supabase.admin
      .from('st_actualizaciones')
      .update({
        latido: new Date().toISOString(),
        ...(avance.hechas !== undefined ? { hechas: avance.hechas } : {}),
        ...(avance.actual !== undefined ? { actual: avance.actual } : {}),
      })
      .eq('id', id)
      .eq('estado', 'en_curso')
      .select('id');
    if (error) return true;
    return (data ?? []).length > 0;
  }

  async terminar(id: string, estado: Exclude<EstadoActualizacionSt, 'en_curso'>, error?: string | null): Promise<void> {
    await this.supabase.admin
      .from('st_actualizaciones')
      .update({ estado, fin: new Date().toISOString(), error: error ?? null, actual: null })
      .eq('id', id)
      .eq('estado', 'en_curso');
  }

  // ───────── El reporte de cada país ─────────

  async guardarReporte(pais: string, r: ReporteSt): Promise<void> {
    const { error } = await this.supabase.admin
      .from('st_reportes')
      .upsert(
        {
          pais,
          generado: r.generado,
          hoy: r.parametros.hoy,
          usuario_email: r.usuarioEmail,
          actualizacion_id: r.actualizacionId,
          reporte: r,
        },
        { onConflict: 'pais' },
      );
    if (error) falloSupabase(this.logger, error, 'guardar el Reporte ST');
  }

  async leerReporte(pais: string): Promise<ReporteSt | null> {
    const { data, error } = await this.supabase.admin
      .from('st_reportes')
      .select('reporte')
      .eq('pais', pais)
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer el Reporte ST');
    }
    return ((data as { reporte: ReporteSt } | null)?.reporte as ReporteSt) ?? null;
  }

  /** Cuándo se generó el reporte del país: si cambia, el panel lo vuelve a pedir */
  async versionReporte(pais: string): Promise<string | null> {
    const { data, error } = await this.supabase.admin
      .from('st_reportes')
      .select('generado')
      .eq('pais', pais)
      .maybeSingle();
    if (error) return null;
    return (data as { generado: string } | null)?.generado ?? null;
  }

  private ocupado(a: ActualizacionSt) {
    return new ConflictException(
      `${a.usuarioEmail ?? 'Otra persona'} está actualizando el Reporte ST de ${a.pais} (${a.hechas} de ${a.total} tiendas). Cuando termine, lo verás aquí.`,
    );
  }

  private avisar(error: { code?: string; message?: string }, que: string) {
    this.logger.warn(
      faltaTabla(error)
        ? 'Faltan las tablas del Reporte ST en Supabase: los ids se consultan en cada actualización (ejecuta docs/sql/supabase/10-reporte-st.sql).'
        : `No se pudo ${que} del Reporte ST: ${error.message ?? 'sin respuesta'}`,
    );
  }
}
