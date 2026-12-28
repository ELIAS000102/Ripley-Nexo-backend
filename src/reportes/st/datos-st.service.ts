import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { enTrozos, leerTodo } from '../../nucleo/supabase/leer-todo.js';
import { falloSupabase, faltaTabla } from '../../nucleo/supabase/errores.js';
import { DIAS_HISTORIAL, TablaActualizaciones } from '../comun/actualizaciones.js';
import type { PasoSt, PeticionSt, ReporteSt, TipoIdsSt } from './interfaces/reporte-st.interface.js';

/**
 * Los pasos de un cambio de días de RT o DT (clic derecho en el reporte) llevan
 * esta marca en la clave: `cambio:pickingRt:0`. Así el cambio usa la misma fila
 * (el mismo turno por país y el mismo progreso) sin columnas nuevas.
 */
export const MARCA_CAMBIO = 'cambio:';
const SQL =
  'Faltan tablas o columnas del Reporte ST en Supabase: ejecuta otra vez docs/sql/supabase/10-reporte-st.sql.';
/** Cuántas filas se miran para encontrar la última actualización y el último cambio */
const ULTIMAS = 20;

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
  /** Una actualización del reporte, o un cambio de días de RT o DT desde el reporte */
  tipo: 'actualizacion' | 'cambio';
  /** En un cambio, la tabla: pickingRt o pickingDt */
  tabla: 'pickingRt' | 'pickingDt' | null;
  estado: EstadoActualizacionSt;
  usuarioEmail: string | null;
  inicio: string;
  fin: string | null;
  latido: string | null;
  hechas: number;
  total: number;
  actual: string | null;
  error: string | null;
  /** Un paso por grupo de tiendas, con cuántas lleva */
  pasos: PasoSt[];
  /** Al terminar: cuántas peticiones a Ripley hubo y cómo salieron */
  resumen: ResumenPeticionesSt | null;
}
export interface ResumenPeticionesSt {
  total: number;
  error: number;
  sinDatos: number;
  omitidas: number;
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
  pasos?: PasoSt[] | null;
  resumen?: ResumenPeticionesSt | null;
}
interface FilaPeticion {
  orden: number;
  grupo: string;
  codigo: string;
  tienda: string;
  tipo: PeticionSt['tipo'];
  estado: PeticionSt['estado'];
  pedido: PeticionSt['pedido'] | null;
  mensaje: string | null;
  inicio: string | null;
  ms: number | null;
  ids: 'guardados' | 'consultados' | null;
}
const tablaDelCambio = (pasos: PasoSt[] | null | undefined) => {
  const clave = (pasos ?? []).find((p) => p.clave.startsWith(MARCA_CAMBIO))?.clave;
  const tabla = clave?.split(':')[1];
  return tabla === 'pickingRt' || tabla === 'pickingDt' ? tabla : null;
};
const aActualizacion = (f: FilaActualizacion): ActualizacionSt => ({
  id: f.id,
  pais: f.pais,
  tipo: tablaDelCambio(f.pasos) ? 'cambio' : 'actualizacion',
  tabla: tablaDelCambio(f.pasos),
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
  resumen: f.resumen ?? null,
});

/** El 409 de quien llega con otra en curso */
function ocupado(a: ActualizacionSt) {
  if (a.tipo === 'cambio')
    return new ConflictException(
      `${a.usuarioEmail ?? 'Otra persona'} está cambiando días del picking ${a.tabla === 'pickingDt' ? 'DT' : 'RT'} de ${a.pais} (${a.hechas} de ${a.total}). Cuando termine, podrás actualizar.`,
    );
  return new ConflictException(
    `${a.usuarioEmail ?? 'Otra persona'} está actualizando el Reporte ST de ${a.pais} (${a.hechas} de ${a.total} tiendas). Cuando termine, lo verás aquí.`,
  );
}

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

  /** El turno, el latido y el historial, como los demás reportes */
  private readonly actualizaciones: TablaActualizaciones<ActualizacionSt, FilaActualizacion>;

  constructor(private readonly supabase: SupabaseService) {
    this.actualizaciones = new TablaActualizaciones(supabase, this.logger, {
      tabla: 'st_actualizaciones',
      reporte: 'st',
      nombre: 'el Reporte ST',
      del: 'del Reporte ST',
      sql: SQL,
      convertir: aActualizacion,
      ocupado,
    });
  }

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

  /**
   * Guarda los ids. Va todo de una vez; si falla, se reintenta por tipo para
   * que uno que la base no acepte no tumbe a los demás. Devuelve por qué no se
   * guardaron los que no (null si se guardó todo).
   *
   * Pasó con los de picking: una base creada antes de los pickings no tenía
   * `picking` entre los tipos de `st_ids`, y como iban en el mismo lote que
   * los demás no se guardaba ninguno, sin decirlo.
   */
  async guardarIds(pais: string, filas: FilaIdsSt[]): Promise<string | null> {
    if (!filas.length) return null;
    const fila = (f: FilaIdsSt) => ({ pais, firma: f.firma, tipo: f.tipo, ids: f.ids, consultado_en: f.consultadoEn });
    const subir = (lote: FilaIdsSt[]) =>
      this.supabase.admin.from('st_ids').upsert(lote.map(fila), { onConflict: 'pais,firma' });
    const { error } = await subir(filas);
    if (!error) return null;
    if (faltaTabla(error)) {
      this.avisar(error, 'guardar los ids');
      return null;
    }
    const fallidos: string[] = [];
    for (const tipo of [...new Set(filas.map((f) => f.tipo))]) {
      const lote = filas.filter((f) => f.tipo === tipo);
      const r = await subir(lote);
      if (r.error) {
        this.avisar(r.error, `guardar los ids de ${tipo}`);
        fallidos.push(`${tipo} (${lote.length}): ${r.error.message ?? 'sin respuesta'}`);
      }
    }
    if (!fallidos.length) return null;
    const deTipo = /check constraint/i.test(fallidos.join(' '))
      ? ' La base no acepta ese tipo: ejecuta en Supabase el bloque de st_ids de docs/sql/supabase/actualizar-base-existente.sql.'
      : '';
    return `No se guardaron los ids de ${fallidos.join(' · ')}.${deTipo}`;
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
  enCurso(pais: string): Promise<ActualizacionSt | null> {
    return this.actualizaciones.enCurso(pais);
  }

  /**
   * La última actualización terminada (o cancelada, o fallida) y el último
   * cambio de días de RT o DT, cada uno por su lado: la barra del reporte
   * enseña la actualización; el cambio solo sirve para avisar cómo salió.
   */
  async ultimas(pais: string): Promise<{ ultima: ActualizacionSt | null; cambio: ActualizacionSt | null }> {
    const filas = await this.actualizaciones.terminadas(pais, ULTIMAS);
    return {
      ultima: filas.find((a) => a.tipo === 'actualizacion') ?? null,
      cambio: filas.find((a) => a.tipo === 'cambio') ?? null,
    };
  }

  /** Toma el turno del país: 409 si alguien ya actualiza, o si esta persona actualiza otro reporte del país */
  crear(pais: string, usuario: UsuarioAutenticado, total: number, pasos: PasoSt[] = []): Promise<ActualizacionSt> {
    return this.actualizaciones.crear(pais, usuario, { total, pasos });
  }

  /** Señal de vida y avance. Devuelve si sigue en curso (alguien pudo darla por abandonada) */
  latir(id: string, avance: { hechas?: number; actual?: string | null; pasos?: PasoSt[] } = {}): Promise<boolean> {
    return this.actualizaciones.latir(id, avance);
  }

  terminar(
    id: string,
    estado: Exclude<EstadoActualizacionSt, 'en_curso'>,
    error?: string | null,
    resumen?: ResumenPeticionesSt,
  ): Promise<void> {
    return this.actualizaciones.terminar(id, estado, error, resumen);
  }

  // ───────── El historial: las actualizaciones y sus peticiones ─────────

  /** Las peticiones de una tienda, según termina. Sin la tabla, la actualización sigue sin ellas */
  async guardarPeticiones(actualizacionId: string, peticiones: PeticionSt[]): Promise<void> {
    if (!peticiones.length) return;
    const { error } = await this.supabase.admin.from('st_peticiones').insert(
      peticiones.map((p) => ({
        actualizacion_id: actualizacionId,
        orden: p.orden,
        grupo: p.grupo,
        codigo: p.codigo,
        tienda: p.tienda,
        tipo: p.tipo,
        estado: p.estado,
        pedido: p.pedido,
        mensaje: p.mensaje,
        inicio: p.meta?.inicio ?? null,
        ms: p.meta?.ms ?? null,
        ids: p.meta?.ids ?? null,
      })),
    );
    if (error) this.avisar(error, 'guardar las peticiones');
  }

  /** Las actualizaciones del país, las últimas primero; con `dia`, solo las de ese día (hora del país) */
  async historial(pais: string, filtro: { dia?: string; limite?: number } = {}): Promise<ActualizacionSt[]> {
    // Los cambios de RT y DT no tienen peticiones que ver: no van al historial
    return (await this.actualizaciones.historial(pais, filtro)).filter((a) => a.tipo === 'actualizacion');
  }

  /** Una actualización con todas sus peticiones, en orden */
  async actualizacion(id: string): Promise<{ actualizacion: ActualizacionSt; peticiones: PeticionSt[] }> {
    const { data, error } = await this.supabase.admin.from('st_actualizaciones').select('*').eq('id', id).maybeSingle();
    if (error) falloSupabase(this.logger, error, 'leer la actualización del Reporte ST');
    if (!data) throw new NotFoundException(`Esa actualización no existe (se guardan ${DIAS_HISTORIAL} días).`);
    const { data: filas, error: e2 } = await leerTodo((desde, hasta) =>
      this.supabase.admin
        .from('st_peticiones')
        .select('*')
        .eq('actualizacion_id', id)
        .order('orden')
        .range(desde, hasta),
    );
    if (e2 && !faltaTabla(e2)) falloSupabase(this.logger, e2, 'leer las peticiones del Reporte ST');
    return {
      actualizacion: aActualizacion(data as FilaActualizacion),
      peticiones: ((filas ?? []) as FilaPeticion[]).map((f) => ({
        orden: f.orden,
        grupo: f.grupo,
        codigo: f.codigo,
        tienda: f.tienda,
        tipo: f.tipo,
        estado: f.estado,
        pedido: f.pedido ?? {},
        mensaje: f.mensaje,
        meta: f.inicio ? { inicio: f.inicio, ms: f.ms ?? 0, ids: f.ids } : null,
      })),
    };
  }

  // ───────── El reporte de cada país ─────────

  async guardarReporte(pais: string, r: ReporteSt): Promise<void> {
    const { error } = await this.supabase.admin.from('st_reportes').upsert(
      {
        pais,
        // La versión que ven los paneles: también cambia al editar un picking
        generado: r.editado && r.editado.en > r.generado ? r.editado.en : r.generado,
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

  private avisar(error: { code?: string; message?: string }, que: string) {
    this.logger.warn(
      faltaTabla(error)
        ? 'Faltan las tablas del Reporte ST en Supabase: los ids se consultan en cada actualización (ejecuta docs/sql/supabase/10-reporte-st.sql).'
        : `No se pudo ${que} del Reporte ST: ${error.message ?? 'sin respuesta'}`,
    );
  }
}
