import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { falloSupabase, faltaTabla } from '../nucleo/supabase/errores.js';
import { TablaActualizaciones } from '../reportes/comun/actualizaciones.js';
import type { FotoMapaRutas } from './interfaces/mapa-rutas.interface.js';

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

  /** El turno, el latido y el historial, como los demás reportes */
  private readonly actualizaciones: TablaActualizaciones<ActualizacionMapa, FilaActualizacion>;

  constructor(private readonly supabase: SupabaseService) {
    this.actualizaciones = new TablaActualizaciones(supabase, this.logger, {
      tabla: 'mapa_rutas_actualizaciones',
      reporte: 'rutas',
      nombre: 'las rutas del mapa',
      del: 'de las rutas del mapa',
      sql: SQL_MAPA_RUTAS,
      convertir: aActualizacion,
      ocupado,
    });
  }

  /** La que está en curso en el país; una sin latido hace rato se da por abandonada */
  enCurso(pais: string): Promise<ActualizacionMapa | null> {
    return this.actualizaciones.enCurso(pais);
  }

  /** La última que terminó, bien o no */
  async ultima(pais: string): Promise<ActualizacionMapa | null> {
    return (await this.actualizaciones.terminadas(pais, 1))[0] ?? null;
  }

  /** Toma el turno del país. 409 si alguien ya actualiza, o si esta persona actualiza un reporte del país */
  crear(
    pais: string,
    usuario: UsuarioAutenticado,
    parametros: ParametrosActualizacionMapa,
    pasos: PasoMapa[],
  ): Promise<ActualizacionMapa> {
    return this.actualizaciones.crear(pais, usuario, {
      total: pasos.reduce((n, p) => n + p.total, 0),
      actual: 'Leyendo las zonas de los OPL',
      pasos,
      parametros,
    });
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo cancelarla o darla por abandonada) */
  latir(
    id: string,
    avance: { hechas?: number; total?: number; actual?: string | null; pasos?: PasoMapa[] } = {},
  ): Promise<boolean> {
    return this.actualizaciones.latir(id, avance);
  }

  terminar(id: string, estado: Exclude<EstadoActualizacionMapa, 'en_curso'>, error?: string | null): Promise<void> {
    return this.actualizaciones.terminar(id, estado, error);
  }

  // ───────── La foto de cada país ─────────

  /** `version`: cuándo cambió, si no es cuando se leyó entera (una zona editada desde el mapa) */
  async guardarFoto(foto: FotoMapaRutas, version = foto.generado): Promise<void> {
    const { error } = await this.supabase.admin.from('mapa_rutas_fotos').upsert(
      {
        pais: foto.pais,
        generado: version,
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
