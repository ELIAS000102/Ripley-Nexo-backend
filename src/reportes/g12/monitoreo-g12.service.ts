import { Injectable, Logger } from '@nestjs/common';
import { diaEnPais, hoyEnPais } from '../../nucleo/fechas.js';
import { faltaEsquema } from '../../nucleo/supabase/errores.js';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { CuadrosG12Service } from './cuadros-g12.service.js';
import { subFlujosDeFila } from './g12.calculo.js';
import { COMPONENTE_ORACLE } from './g12.componentes.js';
import type {
  ComponenteReporteG12,
  FilaG12,
  FilaMonitorG12,
  MonitoreoG12,
  NivelMonitorG12,
} from './interfaces/g12.interface.js';

const FALTA_SQL = 'Falta el monitoreo de capacidad en Supabase: ejecuta docs/sql/supabase/07-g12.sql.';

/** Lo que se publica de cada módulo de DD Lima para que Supabase lo mida */
interface FilaPublicada {
  pais: string;
  orden: number;
  fila: string;
  fecha: string | null;
  capacidad: number | null;
  fuente: 'oracle' | 'total' | 'fija';
  sub_flujos: string[];
  partes: string[];
  unidades: number | null;
}

/**
 * Los módulos del cuadro DD Lima tal como se guardó (sin las unidades del
 * Oracle, que se aplican al leer): de dónde sale cada uno. Las que esperan al
 * Oracle suman sus SUB_FLUJO en su fecha; las de total, sus partes; las demás
 * ya traen sus unidades del G12 y no cambian.
 */
export function filasParaMonitor(comp: ComponenteReporteG12, filasConfig: FilaG12[], pais: string): FilaPublicada[] {
  const vistas = new Set<string>();
  return comp.filas.flatMap((f, orden) => {
    // La clave es (país, fila): un nombre repetido se queda con el primero
    if (vistas.has(f.nombre)) return [];
    vistas.add(f.nombre);
    const config = filasConfig.find((c) => c.nombre === f.nombre);
    const partes = (config?.suma ?? []).filter(Boolean);
    const fuente = f.esTotal ? (partes.length ? 'total' : 'fija') : f.unidades === null ? 'oracle' : 'fija';
    return [
      {
        pais,
        orden,
        fila: f.nombre,
        fecha: f.fecha,
        capacidad: f.capacidad,
        fuente,
        sub_flujos: fuente === 'oracle' ? subFlujosDeFila(f.nombre, config) : [],
        partes: fuente === 'total' ? partes : [],
        unidades: fuente === 'fija' ? f.unidades : null,
      },
    ];
  });
}

interface FilaMonitor {
  hoy: string | null;
  capacidades_en: string | null;
  vigilando: boolean;
  vigilando_desde: string | null;
  nivel: NivelMonitorG12;
  medido_en: string | null;
  umbral_vigilancia: number;
  umbral_critico: number;
  umbral_lleno: number;
  umbral_salida: number;
  cada_vigilando: string;
  cada_base: string;
  horario_desde: string;
  horario_hasta: string;
}

interface FilaAlerta {
  id: string;
  fila: string;
  fecha: string;
  nivel: Exclude<NivelMonitorG12, 'normal'>;
  nivel_maximo: Exclude<NivelMonitorG12, 'normal'>;
  porcentaje: number;
  porcentaje_maximo: number;
  unidades: number | null;
  capacidad: number | null;
  abierta_en: string;
  actualizada_en: string;
  cerrada_en: string | null;
  motivo_cierre: string | null;
}

/** "00:02:00" → 120 (los interval de Postgres llegan así por PostgREST) */
function segundos(intervalo: string): number {
  const m = /^(\d+):(\d{2}):(\d{2})/.exec(intervalo ?? '');
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

/**
 * El monitoreo de capacidad de DD Lima (2026-11-29). El G12 publica la
 * capacidad de cada módulo para su fecha; Supabase mide cada vez que un Excel
 * sube unidades del Oracle y, cuando alguno llega al 90 %, pide unidades cada
 * 2 min sin que nadie actualice el G12 (todo eso vive en docs/sql/supabase/07-g12.sql).
 * Aquí: publicar las capacidades y leer el estado y las alertas para el panel.
 *
 * Nada de esto puede romper una actualización ni el reporte: si falla, se anota
 * en el log y el G12 sigue como siempre.
 */
@Injectable()
export class MonitoreoG12Service {
  private readonly logger = new Logger(MonitoreoG12Service.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly cuadros: CuadrosG12Service,
  ) {}

  /**
   * Publica las capacidades del cuadro DD Lima guardado (o el que se pasa, recién
   * generado) y vuelve a medir. Sin cuadro (se olvidó porque cambió su
   * configuración), deja el monitoreo sin módulos: no pide nada y cierra sus alertas.
   */
  async publicar(
    pais: string,
    filasConfig: FilaG12[],
    cuadro?: { hoy: string; componente: ComponenteReporteG12 },
  ): Promise<void> {
    try {
      const guardado = cuadro ?? (await this.cuadros.uno(pais, COMPONENTE_ORACLE));
      const filas = guardado ? filasParaMonitor(guardado.componente, filasConfig, pais) : [];
      const db = this.supabase.admin;

      const borrar = await db.from('g12_monitor_filas').delete().eq('pais', pais);
      if (borrar.error) throw borrar.error;
      if (filas.length) {
        const poner = await db.from('g12_monitor_filas').insert(filas);
        if (poner.error) throw poner.error;
      }
      const estado = await db
        .from('g12_monitor')
        .upsert(
          { pais, hoy: guardado?.hoy ?? null, capacidades_en: guardado ? new Date().toISOString() : null },
          { onConflict: 'pais' },
        );
      if (estado.error) throw estado.error;
      const medir = await db.rpc('g12_medir_monitor', { p_pais: pais });
      if (medir.error) throw medir.error;
    } catch (e) {
      const error = e as { code?: string; message?: string };
      this.logger.warn(
        faltaEsquema(error) ? FALTA_SQL : `No se pudo publicar el monitoreo de ${pais}: ${error.message ?? e}`,
      );
    }
  }

  /** El estado del país con sus módulos y las alertas de hoy (abiertas o cerradas hoy); null si no se pudo leer */
  async leer(pais: string): Promise<MonitoreoG12 | null> {
    const db = this.supabase.admin;
    // Las cerradas hoy se buscan entre las tocadas en las últimas 36 h y se filtran por el día del país
    const desde = new Date(Date.now() - 36 * 3600_000).toISOString();
    const [monitor, filas, alertas] = await Promise.all([
      db.from('g12_monitor').select('*').eq('pais', pais).maybeSingle(),
      db.from('g12_monitor_filas').select('*').eq('pais', pais).order('orden'),
      db
        .from('g12_alertas')
        .select('*')
        .eq('pais', pais)
        .or(`cerrada_en.is.null,actualizada_en.gte.${desde}`)
        .order('abierta_en', { ascending: false })
        .limit(200),
    ]);
    const error = monitor.error ?? filas.error ?? alertas.error;
    if (error) {
      this.logger.warn(faltaEsquema(error) ? FALTA_SQL : `No se pudo leer el monitoreo de ${pais}: ${error.message}`);
      return null;
    }
    const m = monitor.data as FilaMonitor | null;
    if (!m) return null;

    const hoy = hoyEnPais(pais);
    const deHoy = ((alertas.data ?? []) as FilaAlerta[]).filter(
      (a) => !a.cerrada_en || diaEnPais(a.cerrada_en, pais) === hoy,
    );
    return {
      vigilando: m.vigilando,
      vigilandoDesde: m.vigilando_desde,
      nivel: m.nivel,
      medidoEn: m.medido_en,
      hoy: m.hoy,
      capacidadesEn: m.capacidades_en,
      ajustes: {
        umbralVigilancia: Number(m.umbral_vigilancia),
        umbralCritico: Number(m.umbral_critico),
        umbralLleno: Number(m.umbral_lleno),
        umbralSalida: Number(m.umbral_salida),
        cadaVigilandoS: segundos(m.cada_vigilando),
        cadaBaseS: segundos(m.cada_base),
        horarioDesde: m.horario_desde.slice(0, 5),
        horarioHasta: m.horario_hasta.slice(0, 5),
      },
      filas: ((filas.data ?? []) as Array<FilaMonitorG12 & { unidades: number | string | null }>).map((f) => ({
        fila: f.fila,
        fecha: f.fecha,
        capacidad: f.capacidad === null ? null : Number(f.capacidad),
        unidades: f.unidades === null ? null : Number(f.unidades),
        porcentaje: f.porcentaje,
        nivel: f.nivel,
      })),
      alertas: deHoy.map((a) => ({
        id: a.id,
        fila: a.fila,
        fecha: a.fecha,
        nivel: a.nivel,
        nivelMaximo: a.nivel_maximo,
        porcentaje: a.porcentaje,
        porcentajeMaximo: a.porcentaje_maximo,
        unidades: a.unidades === null ? null : Number(a.unidades),
        capacidad: a.capacidad === null ? null : Number(a.capacidad),
        abiertaEn: a.abierta_en,
        actualizadaEn: a.actualizada_en,
        cerradaEn: a.cerrada_en,
        motivoCierre: a.motivo_cierre,
      })),
    };
  }
}
