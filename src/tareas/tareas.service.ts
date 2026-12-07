import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { hoyEnPais } from '../nucleo/fechas.js';
import { falloSupabase } from '../nucleo/supabase/errores.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import {
  ESTADOS,
  type EditarTareaDto,
  type EstadoTarea,
  type FiltroTareasDto,
  type PrioridadTarea,
  type TareaDto,
} from './dto/tareas.dto.js';

const TABLA = 'tareas';
const FALTA_SQL =
  'Falta crear la tabla del tablero de tareas: ejecuta docs/sql/supabase/12-tareas.sql en Supabase.';

/** El título de cada columna del tablero */
export const TITULO_ESTADO: Record<EstadoTarea, string> = {
  pendiente: 'Pendiente',
  en_curso: 'En curso',
  en_revision: 'En revisión',
  hecha: 'Hecha',
};

/** Dentro de una columna, primero lo urgente */
const PESO_PRIORIDAD: Record<PrioridadTarea, number> = { alta: 0, media: 1, baja: 2 };

/** Un integrante del equipo: lo que hace falta para elegirlo como responsable */
export interface Integrante {
  id: string;
  nombre: string;
}

export interface Tarea {
  id: string;
  titulo: string;
  descripcion: string | null;
  estado: EstadoTarea;
  prioridad: PrioridadTarea;
  responsable: Integrante | null;
  fechaLimite: string | null;
  /** Tiene fecha límite, ya pasó y no está hecha */
  vencida: boolean;
  completadaEn: string | null;
  creadoPor: string;
  creadoEn: string;
  actualizadoEn: string;
}

interface FilaTarea {
  id: string;
  titulo: string;
  descripcion: string | null;
  estado: EstadoTarea;
  prioridad: PrioridadTarea;
  responsable_id: string | null;
  fecha_limite: string | null;
  completada_en: string | null;
  creado_por: string;
  creado_en: string;
  actualizado_en: string;
}

interface FilaPerfil {
  id: string;
  nombre: string | null;
  apellido: string | null;
}

/**
 * El tablero de tareas del equipo de Agenda: cada tarea tiene un responsable,
 * una prioridad, una fecha límite y un estado, que es la columna donde está.
 *
 * No toca Ripley: todo vive en la tabla `tareas` de Supabase, y cada cambio
 * queda en el registro de uso con el antes y el después.
 */
@Injectable()
export class TareasService {
  private readonly logger = new Logger(TareasService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly auditoria: ContextoPeticion,
  ) {}

  /** El tablero: una columna por estado, con sus tareas, y el equipo para asignar */
  async tablero(filtro: FiltroTareasDto = {}) {
    const [filas, equipo] = await Promise.all([this.leer(filtro), this.equipo()]);
    const hoy = hoyEnPais('PE');
    const porId = new Map(equipo.map((i) => [i.id, i]));
    const tareas = filas.map((f) => this.aTarea(f, porId, hoy));
    const columnas = ESTADOS.map((estado) => ({
      estado,
      titulo: TITULO_ESTADO[estado],
      tareas: tareas.filter((t) => t.estado === estado).sort(ordenColumna),
    }));
    return {
      columnas,
      equipo,
      resumen: {
        total: tareas.length,
        vencidas: tareas.filter((t) => t.vencida).length,
        porEstado: Object.fromEntries(columnas.map((c) => [c.estado, c.tareas.length])),
      },
    };
  }

  /** Los usuarios del panel, por nombre */
  async equipo(): Promise<Integrante[]> {
    const { data, error } = await this.supabase.admin.from('profiles').select('id, nombre, apellido');
    if (error) falloSupabase(this.logger, error, 'leer el equipo');
    return ((data ?? []) as FilaPerfil[])
      .map((p) => ({ id: p.id, nombre: nombreDe(p) }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  async detalle(id: string): Promise<Tarea> {
    const fila = await this.obtener(id);
    const equipo = await this.equipo();
    return this.aTarea(fila, new Map(equipo.map((i) => [i.id, i])), hoyEnPais('PE'));
  }

  async crear(dto: TareaDto, usuario: UsuarioAutenticado) {
    if (dto.responsableId) await this.comprobarResponsable(dto.responsableId);
    const estado = dto.estado ?? 'pendiente';
    const nueva = {
      titulo: dto.titulo,
      descripcion: dto.descripcion ?? null,
      estado,
      prioridad: dto.prioridad ?? 'media',
      responsable_id: dto.responsableId ?? null,
      fecha_limite: dto.fechaLimite ?? null,
      completada_en: estado === 'hecha' ? new Date().toISOString() : null,
      creado_por: usuario.email ?? 'desconocido',
    };
    const { data, error } = await this.supabase.admin.from(TABLA).insert(nueva).select('*').single();
    if (error) falloSupabase(this.logger, error, 'crear la tarea', FALTA_SQL);
    this.auditoria.registrarCambio(null, nueva);
    return this.detalleDe(data as FilaTarea);
  }

  /** Edita lo que llegue; lo que no se manda se queda como estaba */
  async actualizar(id: string, dto: EditarTareaDto, usuario: UsuarioAutenticado) {
    const anterior = await this.obtener(id);
    if (dto.responsableId) await this.comprobarResponsable(dto.responsableId);
    const cambios: Partial<FilaTarea> = {};
    if (dto.titulo !== undefined) cambios.titulo = dto.titulo;
    if (dto.descripcion !== undefined) cambios.descripcion = dto.descripcion;
    if (dto.prioridad !== undefined) cambios.prioridad = dto.prioridad;
    if (dto.responsableId !== undefined) cambios.responsable_id = dto.responsableId;
    if (dto.fechaLimite !== undefined) cambios.fecha_limite = dto.fechaLimite;
    if (!Object.keys(cambios).length) throw new BadRequestException('No llegó nada que cambiar en la tarea.');
    return this.guardar(anterior, cambios, usuario, 'guardar la tarea');
  }

  /** Mueve la tarea de columna; al llegar a «hecha» anota cuándo, y al reabrirla lo borra */
  async mover(id: string, estado: EstadoTarea, usuario: UsuarioAutenticado) {
    const anterior = await this.obtener(id);
    if (anterior.estado === estado) return this.detalleDe(anterior);
    const completada_en = estado === 'hecha' ? new Date().toISOString() : null;
    return this.guardar(anterior, { estado, completada_en }, usuario, 'mover la tarea');
  }

  async borrar(id: string) {
    const anterior = await this.obtener(id);
    const { error } = await this.supabase.admin.from(TABLA).delete().eq('id', id);
    if (error) falloSupabase(this.logger, error, 'borrar la tarea', FALTA_SQL);
    this.auditoria.registrarCambio(anterior, null);
    return { borrada: true, id, titulo: anterior.titulo };
  }

  // ---------- Internos ----------

  private async guardar(anterior: FilaTarea, cambios: Partial<FilaTarea>, usuario: UsuarioAutenticado, accion: string) {
    const { data, error } = await this.supabase.admin
      .from(TABLA)
      .update({ ...cambios, actualizado_por: usuario.email ?? 'desconocido', actualizado_en: new Date().toISOString() })
      .eq('id', anterior.id)
      .select('*')
      .single();
    if (error) falloSupabase(this.logger, error, accion, FALTA_SQL);
    const antes = Object.fromEntries(Object.keys(cambios).map((k) => [k, anterior[k as keyof FilaTarea]]));
    this.auditoria.registrarCambio(antes, cambios);
    return this.detalleDe(data as FilaTarea);
  }

  private async leer(filtro: FiltroTareasDto): Promise<FilaTarea[]> {
    let consulta = this.supabase.admin.from(TABLA).select('*');
    if (filtro.responsable === 'sin') consulta = consulta.is('responsable_id', null);
    else if (filtro.responsable) consulta = consulta.eq('responsable_id', filtro.responsable);
    const { data, error } = await consulta.order('creado_en', { ascending: true });
    if (error) falloSupabase(this.logger, error, 'leer el tablero', FALTA_SQL);
    return (data ?? []) as FilaTarea[];
  }

  private async obtener(id: string): Promise<FilaTarea> {
    const { data, error } = await this.supabase.admin.from(TABLA).select('*').eq('id', id).maybeSingle();
    if (error) falloSupabase(this.logger, error, 'leer la tarea', FALTA_SQL);
    if (!data) throw new NotFoundException(`No hay ninguna tarea con id ${id}.`);
    return data as FilaTarea;
  }

  private async comprobarResponsable(id: string) {
    const { data, error } = await this.supabase.admin.from('profiles').select('id').eq('id', id).maybeSingle();
    if (error) falloSupabase(this.logger, error, 'comprobar el responsable');
    if (!data) throw new BadRequestException('El responsable no es un usuario del panel.');
  }

  private async detalleDe(fila: FilaTarea): Promise<Tarea> {
    const equipo = fila.responsable_id ? await this.equipo() : [];
    return this.aTarea(fila, new Map(equipo.map((i) => [i.id, i])), hoyEnPais('PE'));
  }

  private aTarea(f: FilaTarea, equipo: Map<string, Integrante>, hoy: string): Tarea {
    return {
      id: f.id,
      titulo: f.titulo,
      descripcion: f.descripcion,
      estado: f.estado,
      prioridad: f.prioridad,
      responsable: f.responsable_id ? (equipo.get(f.responsable_id) ?? { id: f.responsable_id, nombre: '—' }) : null,
      fechaLimite: f.fecha_limite,
      vencida: esVencida(f.fecha_limite, f.estado, hoy),
      completadaEn: f.completada_en,
      creadoPor: f.creado_por,
      creadoEn: f.creado_en,
      actualizadoEn: f.actualizado_en,
    };
  }
}

/** "Ana Pérez"; sin nombre en el perfil, "Usuario sin nombre" */
const nombreDe = (p: FilaPerfil) =>
  [p.nombre, p.apellido]
    .map((x) => x?.trim())
    .filter(Boolean)
    .join(' ') || 'Usuario sin nombre';

/** Vencida: la fecha límite ya pasó (hoy aún no) y la tarea no está hecha */
export const esVencida = (fechaLimite: string | null, estado: EstadoTarea, hoy: string) =>
  Boolean(fechaLimite) && estado !== 'hecha' && fechaLimite! < hoy;

/** Prioridad alta primero; a igual prioridad, la fecha límite más cercana (sin fecha, al final) */
const ordenColumna = (a: Tarea, b: Tarea) =>
  PESO_PRIORIDAD[a.prioridad] - PESO_PRIORIDAD[b.prioridad] ||
  (a.fechaLimite ?? '9999-12-31').localeCompare(b.fechaLimite ?? '9999-12-31') ||
  a.creadoEn.localeCompare(b.creadoEn);
