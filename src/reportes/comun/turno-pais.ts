import { ConflictException } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';

/*
 * El turno del país entre reportes: no se actualizan dos reportes distintos
 * del mismo país a la vez (el G12, el ST y el de los CDs). Cada reporte ya
 * tiene su turno propio (uno en curso por país, con un índice único); esto
 * mira además los de los otros dos antes de empezar. Perú y Chile van cada
 * uno por su lado: actualizar el de Perú no frena al de Chile.
 *
 * Se mira justo antes de crear la fila en curso. Si alguna tabla falta (SQL
 * sin correr) o Supabase no responde, no frena a nadie: el turno propio de
 * cada reporte sigue valiendo.
 */

export type ReporteConTurno = 'g12' | 'st' | 'cds';

/** Lo que otro reporte tiene en curso en el país */
export interface OtroReporteEnCurso {
  reporte: ReporteConTurno;
  /** «el G12», «el Reporte ST», «el Reporte de CDs» */
  nombre: string;
  /** Qué está haciendo, en una frase: «actualizando el G12» */
  que: string;
  usuarioEmail: string | null;
  inicio: string;
}

const TABLAS: Record<ReporteConTurno, { tabla: string; nombre: string }> = {
  g12: { tabla: 'g12_actualizaciones', nombre: 'el G12' },
  st: { tabla: 'st_actualizaciones', nombre: 'el Reporte ST' },
  cds: { tabla: 'cds_actualizaciones', nombre: 'el Reporte de CDs' },
};

/** Sin señal de vida en este tiempo, la de otro reporte quedó abandonada: no frena (su servicio la cierra) */
const SIN_LATIDO_MS = 3 * 60_000;

interface Fila {
  usuario_email: string | null;
  inicio: string;
  latido: string | null;
  pasos?: { clave?: string }[] | null;
}

/** Lo que otro reporte (no `propio`) tiene en curso en el país, o null */
export async function otroReporteEnCurso(
  supabase: SupabaseClient,
  pais: string,
  propio: ReporteConTurno,
): Promise<OtroReporteEnCurso | null> {
  const otros = (Object.keys(TABLAS) as ReporteConTurno[]).filter((r) => r !== propio);
  const filas = await Promise.all(
    otros.map(async (reporte) => {
      try {
        const { data, error } = await supabase
          .from(TABLAS[reporte].tabla)
          .select(reporte === 'st' ? 'usuario_email, inicio, latido, pasos' : 'usuario_email, inicio, latido')
          .eq('pais', pais)
          .eq('estado', 'en_curso');
        if (error || !Array.isArray(data)) return null;
        const viva = (data as unknown as Fila[]).find(
          (f) => Date.now() - new Date(f.latido ?? f.inicio).getTime() <= SIN_LATIDO_MS,
        );
        if (!viva) return null;
        // En el ST, un cambio de días de RT o DT desde el reporte usa el mismo turno
        const cambio = (viva.pasos ?? []).some((p) => p?.clave?.startsWith('cambio:'));
        return {
          reporte,
          nombre: TABLAS[reporte].nombre,
          que: cambio
            ? `cambiando días del picking en ${TABLAS[reporte].nombre}`
            : `actualizando ${TABLAS[reporte].nombre}`,
          usuarioEmail: viva.usuario_email,
          inicio: viva.inicio,
        } satisfies OtroReporteEnCurso;
      } catch {
        return null;
      }
    }),
  );
  return filas.find((f) => f !== null) ?? null;
}

/** 409 si otro reporte del país está en curso */
export async function asegurarTurnoDelPais(
  supabase: SupabaseClient,
  pais: string,
  propio: ReporteConTurno,
): Promise<void> {
  const otro = await otroReporteEnCurso(supabase, pais, propio);
  if (otro) throw new ConflictException(mensajeOtroReporte(otro, pais));
}

export function mensajeOtroReporte(o: OtroReporteEnCurso, pais: string): string {
  return `${o.usuarioEmail ?? 'Otra persona'} está ${o.que} de ${pais}. No se pueden actualizar dos reportes del mismo país a la vez: espera a que termine.`;
}
