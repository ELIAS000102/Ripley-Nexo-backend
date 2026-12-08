import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { leerTodo } from '../../nucleo/supabase/leer-todo.js';
import { esDuplicado, falloSupabase, faltaColumna, faltaTabla } from '../../nucleo/supabase/errores.js';
import { sumarDias } from '../../nucleo/fechas.js';
import { asegurarTurnoDelPais } from '../comun/turno-pais.js';
import type { PeticionCds, ReporteCds } from './interfaces/reporte-cds.interface.js';

/** Sin latido en este tiempo, una actualización quedó abandonada (el backend se reinició a mitad) */
const ABANDONADA_MS = 3 * 60_000;
const DIAS_HISTORIAL = 30;
/** El día del historial se cuenta en la hora del país */
const DESFASE: Record<string, string> = { PE: '-05:00', CL: '-03:00' };
const SQL = 'Faltan las tablas del Reporte de CDs en Supabase: ejecuta docs/sql/supabase/11-reporte-cds.sql.';
/**
 * Los pasos de un cambio de días del picking (clic derecho en el reporte)
 * llevan esta marca en la clave: `cambio:<código del CD>`. Así el cambio usa la
 * misma fila (el mismo turno por país y el mismo progreso) sin columnas
 * nuevas, como en el ST.
 */
export const MARCA_CAMBIO_CDS = 'cambio:';
/** Cuántas filas se miran para encontrar la última actualización y el último cambio */
const ULTIMAS = 20;

export type EstadoActualizacionCds = 'en_curso' | 'terminada' | 'cancelada' | 'abandonada' | 'fallida';

/** Un CD de una actualización: cuántas agendas lleva de cuántas */
export interface PasoCds {
  clave: string;
  titulo: string;
  total: number;
  hechas: number;
  errores: number;
}

export interface ActualizacionCds {
  id: string;
  pais: string;
  /** Una actualización del reporte, o un cambio de días del picking desde el reporte */
  tipo: 'actualizacion' | 'cambio';
  estado: EstadoActualizacionCds;
  usuarioEmail: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  /** Agendas consultadas de cuántas (0 de 0 mientras se buscan las agendas) */
  hechas: number;
  total: number;
  /** El último CD que avanzó, o qué está haciendo */
  actual: string | null;
  error: string | null;
  pasos: PasoCds[];
  /** Los días y desde cuándo se pidió */
  parametros: { dias: number; desde: string } | null;
  /** Al terminar: cuántas peticiones a Ripley hubo y cómo salieron */
  resumen: ResumenPeticionesCds | null;
}

export interface ResumenPeticionesCds {
  total: number;
  error: number;
  sinDatos: number;
  omitidas: number;
  /** Las que tuvieron que buscar sus ids en Ripley */
  consultados: number;
}

/** El reporte guardado: el de siempre, con quién y cuándo lo generó */
export interface ReporteCdsGuardado extends ReporteCds {
  generado: string;
  usuarioEmail: string | null;
  actualizacionId: string | null;
  /** El último cambio de días hecho desde el reporte: también cambia la versión */
  editado?: { en: string; por: string | null; dias: number } | null;
}

interface FilaActualizacion {
  id: string;
  pais: string;
  estado: EstadoActualizacionCds;
  usuario_email: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number;
  total: number;
  actual: string | null;
  error: string | null;
  pasos?: PasoCds[] | null;
  parametros?: { dias: number; desde: string } | null;
  resumen?: ResumenPeticionesCds | null;
}

interface FilaPeticion {
  orden: number;
  cd: string;
  cd_nombre: string;
  tipo: PeticionCds['tipo'];
  jornada: string | null;
  agenda: string | null;
  estado: PeticionCds['estado'];
  pedido: PeticionCds['pedido'] | null;
  mensaje: string | null;
  inicio: string | null;
  ms: number | null;
  ids: 'guardados' | 'consultados' | null;
}

const esCambio = (pasos: PasoCds[] | null | undefined) =>
  (pasos ?? []).some((p) => p.clave.startsWith(MARCA_CAMBIO_CDS));
const aActualizacion = (f: FilaActualizacion): ActualizacionCds => ({
  id: f.id,
  pais: f.pais,
  tipo: esCambio(f.pasos) ? 'cambio' : 'actualizacion',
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
  resumen: f.resumen ?? null,
});

/**
 * Lo que el Reporte de CDs guarda en Supabase, como el ST:
 * - `cds_actualizaciones`: quién actualiza, cuánto lleva y cómo terminó. Una a
 *   la vez por país (índice único), y ninguna mientras otro reporte del mismo
 *   país se actualiza;
 * - `cds_reportes`: el último reporte de cada país, el que ve todo el equipo.
 *
 * Perú y Chile van cada uno por su lado: su configuración, su turno y su reporte.
 */
@Injectable()
export class DatosCdsService {
  private readonly logger = new Logger(DatosCdsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /** La que está en curso en el país; una sin latido hace rato se da por abandonada */
  async enCurso(pais: string): Promise<ActualizacionCds | null> {
    const { data, error } = await this.supabase.admin
      .from('cds_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .eq('estado', 'en_curso')
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer la actualización en curso del Reporte de CDs');
    }
    if (!data) return null;
    const a = aActualizacion(data as FilaActualizacion);
    if (Date.now() - new Date(a.latido ?? a.inicio).getTime() > ABANDONADA_MS) {
      await this.terminar(a.id, 'abandonada', 'El backend dejó de dar señal de vida (se reinició a mitad).');
      return null;
    }
    return a;
  }

  /**
   * La última actualización que terminó (bien o no) y el último cambio de días
   * del picking, cada uno por su lado: la barra del reporte enseña la
   * actualización; el cambio solo sirve para avisar cómo salió.
   */
  async ultimas(pais: string): Promise<{ ultima: ActualizacionCds | null; cambio: ActualizacionCds | null }> {
    const { data, error } = await this.supabase.admin
      .from('cds_actualizaciones')
      .select('*')
      .eq('pais', pais)
      .neq('estado', 'en_curso')
      .order('inicio', { ascending: false })
      .limit(ULTIMAS);
    if (error) return { ultima: null, cambio: null };
    const filas = ((data ?? []) as FilaActualizacion[]).map(aActualizacion);
    return {
      ultima: filas.find((a) => a.tipo === 'actualizacion') ?? null,
      cambio: filas.find((a) => a.tipo === 'cambio') ?? null,
    };
  }

  /**
   * Toma el turno del país. 409 si alguien actualiza este reporte (o cambia
   * sus días), o si esta persona ya actualiza otro del mismo país. Un cambio
   * de días llega sin parámetros y con sus pasos ya armados.
   */
  async crear(
    pais: string,
    usuario: UsuarioAutenticado,
    parametros: { dias: number; desde: string } | null,
    cambio?: { total: number; pasos: PasoCds[] },
  ): Promise<ActualizacionCds> {
    const otra = await this.enCurso(pais);
    if (otra) throw this.ocupado(otra);
    await asegurarTurnoDelPais(this.supabase.admin, pais, 'cds', usuario.id);
    const ahora = new Date().toISOString();
    const { data, error } = await this.supabase.admin
      .from('cds_actualizaciones')
      .insert({
        pais,
        estado: 'en_curso',
        usuario_id: usuario.id,
        usuario_email: usuario.email ?? null,
        inicio: ahora,
        latido: ahora,
        hechas: 0,
        total: cambio?.total ?? 0,
        actual: cambio ? null : 'Buscando las agendas de los CDs',
        pasos: cambio?.pasos ?? [],
        parametros,
      })
      .select('*')
      .single();
    if (esDuplicado(error)) {
      const enMarcha = await this.enCurso(pais);
      throw enMarcha
        ? this.ocupado(enMarcha)
        : new ConflictException('Alguien acaba de empezar a actualizar el Reporte de CDs. Espera a que termine.');
    }
    if (error || !data) falloSupabase(this.logger, error, 'empezar la actualización del Reporte de CDs', SQL);
    const limite = new Date(Date.now() - DIAS_HISTORIAL * 86_400_000).toISOString();
    void Promise.resolve(this.supabase.admin.from('cds_actualizaciones').delete().lt('inicio', limite)).catch(
      () => undefined,
    );
    return aActualizacion(data as FilaActualizacion);
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo cancelarla o darla por abandonada) */
  async latir(
    id: string,
    avance: { hechas?: number; total?: number; actual?: string | null; pasos?: PasoCds[] } = {},
  ): Promise<boolean> {
    const { data, error } = await this.supabase.admin
      .from('cds_actualizaciones')
      .update({ latido: new Date().toISOString(), ...avance })
      .eq('id', id)
      .eq('estado', 'en_curso')
      .select('id');
    if (error) return true;
    return (data ?? []).length > 0;
  }

  async terminar(
    id: string,
    estado: Exclude<EstadoActualizacionCds, 'en_curso'>,
    error?: string | null,
    resumen?: ResumenPeticionesCds,
  ) {
    const cambio = { estado, fin: new Date().toISOString(), error: error ?? null, actual: null };
    const r = await this.supabase.admin
      .from('cds_actualizaciones')
      .update(resumen ? { ...cambio, resumen } : cambio)
      .eq('id', id)
      .eq('estado', 'en_curso');
    // Sin la columna (SQL sin poner al día) termina igual, sin el resumen
    if (r?.error && resumen && faltaColumna(r.error))
      await this.supabase.admin.from('cds_actualizaciones').update(cambio).eq('id', id).eq('estado', 'en_curso');
  }

  // ───────── El historial: las actualizaciones y sus peticiones ─────────

  /** Las peticiones según terminan. Sin la tabla, la actualización sigue sin ellas */
  async guardarPeticiones(actualizacionId: string, peticiones: PeticionCds[]): Promise<void> {
    if (!peticiones.length) return;
    const { error } = await this.supabase.admin.from('cds_peticiones').insert(
      peticiones.map((p) => ({
        actualizacion_id: actualizacionId,
        orden: p.orden,
        cd: p.cd,
        cd_nombre: p.cdNombre,
        tipo: p.tipo,
        jornada: p.jornada,
        agenda: p.agenda,
        estado: p.estado,
        pedido: p.pedido,
        mensaje: p.mensaje,
        inicio: p.meta?.inicio ?? null,
        ms: p.meta?.ms ?? null,
        ids: p.meta?.ids ?? null,
      })),
    );
    if (error)
      this.logger.warn(
        faltaTabla(error)
          ? `Falta la tabla cds_peticiones: ${SQL}`
          : `No se pudieron guardar las peticiones del Reporte de CDs: ${error.message}`,
      );
  }

  /** Las actualizaciones del país, las últimas primero; con `dia`, solo las de ese día (hora del país) */
  async historial(pais: string, filtro: { dia?: string; limite?: number } = {}): Promise<ActualizacionCds[]> {
    let consulta = this.supabase.admin.from('cds_actualizaciones').select('*').eq('pais', pais);
    if (filtro.dia) {
      const desfase = DESFASE[pais] ?? DESFASE.PE;
      consulta = consulta
        .gte('inicio', `${filtro.dia}T00:00:00${desfase}`)
        .lt('inicio', `${sumarDias(filtro.dia, 1)}T00:00:00${desfase}`);
    }
    const { data, error } = await consulta.order('inicio', { ascending: false }).limit(filtro.limite ?? 60);
    if (error) {
      if (faltaTabla(error)) return [];
      falloSupabase(this.logger, error, 'leer el historial del Reporte de CDs');
    }
    // Los cambios de días no tienen peticiones que ver: no van al historial
    return ((data ?? []) as FilaActualizacion[]).map(aActualizacion).filter((a) => a.tipo === 'actualizacion');
  }

  /** Una actualización con todas sus peticiones, en orden */
  async actualizacion(pais: string, id: string): Promise<{ actualizacion: ActualizacionCds; peticiones: PeticionCds[] }> {
    const { data, error } = await this.supabase.admin
      .from('cds_actualizaciones')
      .select('*')
      .eq('id', id)
      .eq('pais', pais)
      .maybeSingle();
    if (error) falloSupabase(this.logger, error, 'leer la actualización del Reporte de CDs');
    if (!data) throw new NotFoundException(`Esa actualización no existe (se guardan ${DIAS_HISTORIAL} días).`);
    const { data: filas, error: e2 } = await leerTodo((desde, hasta) =>
      this.supabase.admin
        .from('cds_peticiones')
        .select('*')
        .eq('actualizacion_id', id)
        .order('orden')
        .range(desde, hasta),
    );
    if (e2 && !faltaTabla(e2)) falloSupabase(this.logger, e2, 'leer las peticiones del Reporte de CDs');
    return {
      actualizacion: aActualizacion(data as FilaActualizacion),
      peticiones: ((filas ?? []) as FilaPeticion[]).map((f) => ({
        orden: f.orden,
        cd: f.cd,
        cdNombre: f.cd_nombre,
        tipo: f.tipo,
        jornada: f.jornada,
        agenda: f.agenda,
        estado: f.estado,
        pedido: f.pedido ?? {},
        mensaje: f.mensaje,
        meta: f.inicio ? { inicio: f.inicio, ms: f.ms ?? 0, ids: f.ids } : null,
      })),
    };
  }

  // ───────── El reporte de cada país ─────────

  async guardarReporte(pais: string, r: ReporteCdsGuardado): Promise<void> {
    const { error } = await this.supabase.admin.from('cds_reportes').upsert(
      {
        pais,
        // La versión que ven los paneles: también cambia al cambiar días desde el reporte
        generado: r.editado && r.editado.en > r.generado ? r.editado.en : r.generado,
        usuario_email: r.usuarioEmail,
        actualizacion_id: r.actualizacionId,
        reporte: r,
      },
      { onConflict: 'pais' },
    );
    if (error) falloSupabase(this.logger, error, 'guardar el Reporte de CDs', SQL);
  }

  async leerReporte(pais: string): Promise<ReporteCdsGuardado | null> {
    const { data, error } = await this.supabase.admin
      .from('cds_reportes')
      .select('reporte')
      .eq('pais', pais)
      .maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, 'leer el Reporte de CDs');
    }
    return ((data as { reporte?: ReporteCdsGuardado } | null)?.reporte ?? null) as ReporteCdsGuardado | null;
  }

  /** Cuándo se generó el reporte guardado: la versión que miran los paneles */
  async versionReporte(pais: string): Promise<string | null> {
    const { data, error } = await this.supabase.admin
      .from('cds_reportes')
      .select('generado')
      .eq('pais', pais)
      .maybeSingle();
    if (error) return null;
    return (data as { generado?: string } | null)?.generado ?? null;
  }

  private ocupado(a: ActualizacionCds) {
    if (a.tipo === 'cambio')
      return new ConflictException(
        `${a.usuarioEmail ?? 'Otra persona'} está cambiando días del picking de los CDs de ${a.pais} (${a.hechas} de ${a.total}). Cuando termine, podrás actualizar.`,
      );
    return new ConflictException(
      `${a.usuarioEmail ?? 'Otra persona'} está actualizando el Reporte de CDs de ${a.pais} (${a.hechas} de ${a.total} agendas). Cuando termine, lo verás aquí.`,
    );
  }
}
