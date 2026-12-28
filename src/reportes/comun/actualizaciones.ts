import { BadRequestException, ConflictException, ForbiddenException, type Logger } from '@nestjs/common';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { sumarDias } from '../../nucleo/fechas.js';
import { esDuplicado, falloSupabase, faltaColumna, faltaTabla } from '../../nucleo/supabase/errores.js';
import type { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { asegurarTurnoDelPais, type ReporteConTurno } from './turno-pais.js';

/*
 * Lo que comparten las actualizaciones en segundo plano del ST, el de CDs y el
 * mapa de rutas: una fila por actualización, una en curso por país, un latido
 * mientras corre y cómo terminó. (El G12 tiene las suyas, por cuadros.)
 */

/** Cada cuánto da señal de vida, también mientras espera a Ripley */
export const LATIDO_MS = 30_000;
/** Sin latido en este tiempo, una actualización quedó abandonada (el backend se reinició a mitad) */
const ABANDONADA_MS = 3 * 60_000;
export const DIAS_HISTORIAL = 30;
/** El día del historial se cuenta en la hora del país */
const DESFASE: Record<string, string> = { PE: '-05:00', CL: '-03:00' };

type EstadoFinal = 'terminada' | 'cancelada' | 'abandonada' | 'fallida';

interface ActualizacionBase {
  id: string;
  usuarioEmail: string | null;
  inicio: string;
  latido: string | null;
}

/** La tabla de actualizaciones de un reporte: `A` es la actualización y `F` su fila */
export class TablaActualizaciones<A extends ActualizacionBase, F> {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly logger: Logger,
    private readonly o: {
      tabla: string;
      reporte: ReporteConTurno;
      /** «el Reporte ST», y con su preposición, «del Reporte ST» */
      nombre: string;
      del: string;
      /** Qué SQL ejecutar si falta la tabla */
      sql: string;
      convertir: (fila: F) => A;
      /** El 409 de quien llega con otra en curso */
      ocupado: (a: A) => ConflictException;
    },
  ) {}

  private get tabla() {
    return this.supabase.admin.from(this.o.tabla);
  }

  /** La que está en curso en el país; una sin latido hace rato se da por abandonada */
  async enCurso(pais: string): Promise<A | null> {
    const { data, error } = await this.tabla.select('*').eq('pais', pais).eq('estado', 'en_curso').maybeSingle();
    if (error) {
      if (faltaTabla(error)) return null;
      falloSupabase(this.logger, error, `leer la actualización en curso ${this.o.del}`);
    }
    if (!data) return null;
    const a = this.o.convertir(data as F);
    if (Date.now() - new Date(a.latido ?? a.inicio).getTime() > ABANDONADA_MS) {
      await this.terminar(a.id, 'abandonada', 'El backend dejó de dar señal de vida (se reinició a mitad).');
      return null;
    }
    return a;
  }

  /** Las últimas que terminaron, bien o no, la más reciente primero */
  async terminadas(pais: string, limite: number): Promise<A[]> {
    const { data, error } = await this.tabla
      .select('*')
      .eq('pais', pais)
      .neq('estado', 'en_curso')
      .order('inicio', { ascending: false })
      .limit(limite);
    return error ? [] : ((data ?? []) as F[]).map(this.o.convertir);
  }

  /**
   * Toma el turno del país: 409 si ya hay una en curso, o si esta persona
   * actualiza otro reporte del mismo país. De paso borra las del historial viejo.
   */
  async crear(pais: string, usuario: UsuarioAutenticado, fila: Record<string, unknown>): Promise<A> {
    const otra = await this.enCurso(pais);
    if (otra) throw this.o.ocupado(otra);
    await asegurarTurnoDelPais(this.supabase.admin, pais, this.o.reporte, usuario.id);
    const ahora = new Date().toISOString();
    const { data, error } = await this.tabla
      .insert({
        pais,
        estado: 'en_curso',
        usuario_id: usuario.id,
        usuario_email: usuario.email ?? null,
        inicio: ahora,
        latido: ahora,
        hechas: 0,
        ...fila,
      })
      .select('*')
      .single();
    if (esDuplicado(error)) {
      const enMarcha = await this.enCurso(pais);
      throw enMarcha
        ? this.o.ocupado(enMarcha)
        : new ConflictException(`Alguien acaba de empezar a actualizar ${this.o.nombre}. Espera a que termine.`);
    }
    if (error || !data) falloSupabase(this.logger, error, `empezar la actualización ${this.o.del}`, this.o.sql);
    const limite = new Date(Date.now() - DIAS_HISTORIAL * 86_400_000).toISOString();
    void Promise.resolve(this.tabla.delete().lt('inicio', limite)).catch(() => undefined);
    return this.o.convertir(data as F);
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo cancelarla o darla por abandonada) */
  async latir(id: string, avance: Record<string, unknown> = {}): Promise<boolean> {
    const { data, error } = await this.tabla
      .update({ latido: new Date().toISOString(), ...avance })
      .eq('id', id)
      .eq('estado', 'en_curso')
      .select('id');
    return error ? true : (data ?? []).length > 0;
  }

  async terminar(id: string, estado: EstadoFinal, error?: string | null, resumen?: object): Promise<void> {
    const cambio = { estado, fin: new Date().toISOString(), error: error ?? null, actual: null };
    const r = await this.tabla
      .update(resumen ? { ...cambio, resumen } : cambio)
      .eq('id', id)
      .eq('estado', 'en_curso');
    // Sin la columna (SQL sin poner al día) termina igual, sin el resumen
    if (r?.error && resumen && faltaColumna(r.error))
      await this.tabla.update(cambio).eq('id', id).eq('estado', 'en_curso');
  }

  /** Las del país, las últimas primero; con `dia`, solo las de ese día (hora del país) */
  async historial(pais: string, filtro: { dia?: string; limite?: number } = {}): Promise<A[]> {
    let consulta = this.tabla.select('*').eq('pais', pais);
    if (filtro.dia) {
      const desfase = DESFASE[pais] ?? DESFASE.PE;
      consulta = consulta
        .gte('inicio', `${filtro.dia}T00:00:00${desfase}`)
        .lt('inicio', `${sumarDias(filtro.dia, 1)}T00:00:00${desfase}`);
    }
    const { data, error } = await consulta.order('inicio', { ascending: false }).limit(filtro.limite ?? 60);
    if (error) {
      if (faltaTabla(error)) return [];
      falloSupabase(this.logger, error, `leer el historial ${this.o.del}`);
    }
    return ((data ?? []) as F[]).map(this.o.convertir);
  }
}

/**
 * Cancela la actualización en curso del país. Si corre en este proceso, se le
 * pide que pare; si corre en otro (o se perdió), se da por cancelada: si sigue
 * viva, su latido lo verá. A otra persona no se le cancela una que otro
 * servidor tiene viva.
 */
export async function cancelarActualizacion(
  datos: {
    enCurso(pais: string): Promise<ActualizacionBase | null>;
    terminar(id: string, estado: 'cancelada', error: string): Promise<void>;
  },
  enMarcha: Map<string, { cancelar: string | null }>,
  pais: string,
  id: string,
  usuario: UsuarioAutenticado,
): Promise<{ cancelada: true }> {
  const a = await datos.enCurso(pais);
  if (!a || a.id !== id) throw new BadRequestException('Esa actualización ya no está en curso.');
  const propia = enMarcha.get(id);
  if (propia) propia.cancelar = usuario.email ?? 'alguien';
  else {
    const viva = Date.now() - new Date(a.latido ?? a.inicio).getTime() < LATIDO_MS * 2;
    if (a.usuarioEmail && a.usuarioEmail !== usuario.email && viva)
      throw new ForbiddenException('La está corriendo otro servidor: espera a que termine.');
    await datos.terminar(id, 'cancelada', `Cancelada por ${usuario.email ?? 'alguien'}.`);
  }
  return { cancelada: true };
}

/** Cuánto vale el estado de un país antes de volver a leerlo */
const ESTADO_MS = 1000;

/** El estado de cada país, guardado un momento: muchos paneles que preguntan a la vez son una sola lectura */
export class EstadoPorPais<T> {
  private readonly estados = new Map<string, { hasta: number; promesa: Promise<T> }>();

  constructor(private readonly leerDelPais: (pais: string) => Promise<T>) {}

  leer(pais: string): Promise<T> {
    const guardado = this.estados.get(pais);
    if (guardado && guardado.hasta > Date.now()) return guardado.promesa;
    const promesa = this.leerDelPais(pais);
    this.estados.set(pais, { hasta: Date.now() + ESTADO_MS, promesa });
    promesa.catch(() => this.estados.delete(pais));
    return promesa;
  }

  /** Leído ahora, sin lo guardado: lo que empuja «en vivo» */
  leerAhora(pais: string): Promise<T> {
    this.olvidar(pais);
    return this.leer(pais);
  }

  olvidar(pais: string): void {
    this.estados.delete(pais);
  }
}
