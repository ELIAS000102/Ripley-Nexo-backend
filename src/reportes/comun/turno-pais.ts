import { ConflictException } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';

/*
 * El turno de cada persona entre reportes: **una misma persona** no actualiza
 * dos reportes distintos del mismo país a la vez (el G12, el ST y el de los
 * CDs). Dos personas sí: si Ana actualiza el G12 de Perú, Beto puede
 * actualizar el ST de Perú al mismo tiempo (2026-12-03).
 *
 * Cada reporte ya tiene su turno propio (uno en curso por país, con un índice
 * único), que vale para todos; esto mira además lo que la misma persona tiene
 * en curso en los otros dos. Perú y Chile van cada uno por su lado.
 *
 * Se mira justo antes de crear la fila en curso. Si alguna tabla falta (SQL
 * sin correr) o Supabase no responde, no frena a nadie: el turno propio de
 * cada reporte sigue valiendo.
 */

export type ReporteConTurno = 'g12' | 'st' | 'cds' | 'rutas';

/** Lo que otro reporte tiene en curso en el país */
export interface OtroReporteEnCurso {
  reporte: ReporteConTurno;
  /** «el G12», «el Reporte ST», «el Reporte de CDs» */
  nombre: string;
  /** Qué está haciendo, en una frase: «actualizando el G12» */
  que: string;
  usuarioId: string | null;
  usuarioEmail: string | null;
  inicio: string;
}

const TABLAS: Record<ReporteConTurno, { tabla: string; nombre: string }> = {
  g12: { tabla: 'g12_actualizaciones', nombre: 'el G12' },
  st: { tabla: 'st_actualizaciones', nombre: 'el Reporte ST' },
  cds: { tabla: 'cds_actualizaciones', nombre: 'el Reporte de CDs' },
  rutas: { tabla: 'mapa_rutas_actualizaciones', nombre: 'las rutas del mapa' },
};

/** Sin señal de vida en este tiempo, la de otro reporte quedó abandonada: no frena (su servicio la cierra) */
const SIN_LATIDO_MS = 3 * 60_000;

interface Fila {
  usuario_id: string | null;
  usuario_email: string | null;
  inicio: string;
  latido: string | null;
  pasos?: { clave?: string }[] | null;
}

/** Lo que los otros reportes (no `propio`) tienen en curso en el país, de quien sea */
export async function otrosReportesEnCurso(
  supabase: SupabaseClient,
  pais: string,
  propio: ReporteConTurno,
): Promise<OtroReporteEnCurso[]> {
  const otros = (Object.keys(TABLAS) as ReporteConTurno[]).filter((r) => r !== propio);
  const filas = await Promise.all(
    otros.map(async (reporte) => {
      try {
        const { data, error } = await supabase
          .from(TABLAS[reporte].tabla)
          .select(
            reporte !== 'g12'
              ? 'usuario_id, usuario_email, inicio, latido, pasos'
              : 'usuario_id, usuario_email, inicio, latido',
          )
          .eq('pais', pais)
          .eq('estado', 'en_curso');
        if (error || !Array.isArray(data)) return [];
        return (data as unknown as Fila[])
          .filter((f) => Date.now() - new Date(f.latido ?? f.inicio).getTime() <= SIN_LATIDO_MS)
          .map((viva) => {
            // En el ST y en el de CDs, un cambio de días del picking desde el reporte usa el mismo turno
            const cambio = (viva.pasos ?? []).some((p) => p?.clave?.startsWith('cambio:'));
            return {
              reporte,
              nombre: TABLAS[reporte].nombre,
              que: cambio
                ? `cambiando días del picking en ${TABLAS[reporte].nombre}`
                : `actualizando ${TABLAS[reporte].nombre}`,
              usuarioId: viva.usuario_id ?? null,
              usuarioEmail: viva.usuario_email,
              inicio: viva.inicio,
            } satisfies OtroReporteEnCurso;
          });
      } catch {
        return [];
      }
    }),
  );
  return filas.flat();
}

/** De la lista, el que tiene en curso esa persona, o null */
export function delUsuario(lista: OtroReporteEnCurso[], usuarioId: string): OtroReporteEnCurso | null {
  return lista.find((o) => o.usuarioId === usuarioId) ?? null;
}

/** Lo que esa persona tiene en curso en otro reporte (no `propio`) del país, o null */
export async function otroReporteEnCurso(
  supabase: SupabaseClient,
  pais: string,
  propio: ReporteConTurno,
  usuarioId: string,
): Promise<OtroReporteEnCurso | null> {
  return delUsuario(await otrosReportesEnCurso(supabase, pais, propio), usuarioId);
}

/** 409 si esa persona ya actualiza otro reporte del país */
export async function asegurarTurnoDelPais(
  supabase: SupabaseClient,
  pais: string,
  propio: ReporteConTurno,
  usuarioId: string,
): Promise<void> {
  const otro = await otroReporteEnCurso(supabase, pais, propio, usuarioId);
  if (otro) throw new ConflictException(mensajeOtroReporte(otro, pais));
}

export function mensajeOtroReporte(o: OtroReporteEnCurso, pais: string): string {
  return `Ya estás ${o.que} de ${pais}. Una misma persona no puede actualizar dos reportes del mismo país a la vez: espera a que termine.`;
}
