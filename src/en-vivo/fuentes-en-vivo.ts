import type { ModuleRef } from '@nestjs/core';
import { ActualizadorG12Service } from '../reportes/g12/actualizador-g12.service.js';
import { MonitoreoG12Service } from '../reportes/g12/monitoreo-g12.service.js';
import { ActualizadorCdsService, type EstadoPais as EstadoPaisCds } from '../reportes/cds/actualizador-cds.service.js';
import { ActualizadorStService } from '../reportes/st/actualizador-st.service.js';
import { delUsuario } from '../reportes/comun/turno-pais.js';
import {
  ActualizadorMapaRutasService,
  type EstadoPaisMapa,
} from '../mapa-rutas/actualizador-mapa-rutas.service.js';

export type ReporteEnVivo = 'g12' | 'cds' | 'st' | 'g12-monitoreo' | 'mapa-rutas';

/**
 * Algo que los paneles muestran a todos por igual y que el canal empuja cuando
 * cambia: cómo leerlo, de qué países y qué tablas de Supabase lo cambian.
 */
export interface FuenteEnVivo {
  reporte: ReporteEnVivo;
  paises: string[];
  /** Las tablas cuyo aviso (13-en-vivo.sql) obliga a volver a leerlo */
  tablas: string[];
  leer(pais: string): Promise<unknown>;
  /** Si hay una actualización en marcha: mientras tanto se relee más seguido (el progreso) */
  enCurso?(dato: unknown): boolean;
  /** Lo que ve cada persona, si una parte es solo suya */
  paraUsuario?(dato: unknown, usuarioId: string): unknown;
}

export const PAISES = ['PE', 'CL'];

const conEnCurso = (dato: unknown) => !!(dato as { enCurso?: unknown } | null)?.enCurso;

/**
 * Las fuentes, con los services de cada reporte. Se buscan en toda la
 * aplicación (strict: false) para no importar sus módulos: un reporte que no
 * esté (p. ej. en una prueba) simplemente no se empuja.
 */
export function armarFuentes(modulos: ModuleRef): FuenteEnVivo[] {
  const buscar = <T>(tipo: new (...args: never[]) => T): T | null => {
    try {
      return modulos.get(tipo, { strict: false });
    } catch {
      return null;
    }
  };
  const fuentes: FuenteEnVivo[] = [];

  const g12 = buscar(ActualizadorG12Service);
  if (g12) {
    fuentes.push({
      reporte: 'g12',
      paises: PAISES,
      tablas: [
        'g12_actualizaciones',
        'g12_cuadros',
        'g12_solicitudes',
        'g12_cargas_oracle',
        'g12_pedidos_oracle',
        'g12_claves_carga',
      ],
      // Sin «miExcel», que es de cada persona: el panel conserva el que ya leyó
      leer: (pais) => g12.compartidoAhora(pais),
      enCurso: conEnCurso,
    });
  }

  const cds = buscar(ActualizadorCdsService);
  if (cds) {
    fuentes.push({
      reporte: 'cds',
      paises: PAISES,
      // Las de los otros reportes dicen si alguien actualiza otro reporte del país
      tablas: [
        'cds_actualizaciones',
        'cds_reportes',
        'g12_actualizaciones',
        'st_actualizaciones',
        'mapa_rutas_actualizaciones',
      ],
      leer: (pais) => cds.delPaisAhora(pais),
      enCurso: conEnCurso,
      paraUsuario: (dato, usuarioId) => {
        const { otros, ...resto } = dato as EstadoPaisCds;
        return { ...resto, otroReporte: delUsuario(otros, usuarioId) };
      },
    });
  }

  const st = buscar(ActualizadorStService);
  if (st) {
    fuentes.push({
      reporte: 'st',
      paises: PAISES,
      tablas: ['st_actualizaciones', 'st_reportes'],
      leer: (pais) => st.estadoAhora(pais),
      enCurso: conEnCurso,
    });
  }

  const rutas = buscar(ActualizadorMapaRutasService);
  if (rutas) {
    fuentes.push({
      reporte: 'mapa-rutas',
      paises: PAISES,
      // Las de los reportes dicen si quien mira actualiza uno del país (no puede actualizar las rutas a la vez)
      tablas: [
        'mapa_rutas_actualizaciones',
        'mapa_rutas_fotos',
        'g12_actualizaciones',
        'st_actualizaciones',
        'cds_actualizaciones',
      ],
      leer: (pais) => rutas.delPaisAhora(pais),
      enCurso: conEnCurso,
      paraUsuario: (dato, usuarioId) => {
        const { otros, ...resto } = dato as EstadoPaisMapa;
        return { ...resto, otroReporte: delUsuario(otros, usuarioId) };
      },
    });
  }

  const monitoreo = buscar(MonitoreoG12Service);
  if (monitoreo) {
    fuentes.push({
      reporte: 'g12-monitoreo',
      // El monitoreo de capacidad es de DD Lima
      paises: ['PE'],
      tablas: ['g12_monitor', 'g12_alertas'],
      leer: async (pais) => (await monitoreo.leer(pais)) ?? null,
    });
  }

  return fuentes;
}
