import type { ReferenciasConsulta } from '../../configuracion/tipo-servicio/opl-masivo/interfaces/opl-masivo.interface.js';
import type { ZonaMapa } from './mapa-rutas.interface.js';

export interface ZonaIds extends ZonaMapa {
  /** Lo trae Ripley con cada zona; su significado no está confirmado */
  mainWizard: string | null;
}

/** Los ids de un OPL: el suyo (el `courier` de las demás consultas) y los de sus zonas */
export interface OplIds {
  id: string;
  nombre: string;
  zonas: ZonaIds[];
  /** Cuándo se leyeron de Ripley */
  leidoEn: string;
}

/** Los ids de dónde cae un distrito; los nombres y el ubigeo están en la foto */
export interface LugarIds {
  region: string;
  /** null en Chile */
  provincia: string | null;
  /** El código del distrito sin el cero de delante */
  codigo: string;
}

/** mainZone, mainRoute, distrito, formato de última milla, volumen mínimo y máximo */
export type RutaIds = [
  zona: string,
  ruta: string,
  distrito: string,
  formato: number | null,
  volumenMin: string | null,
  volumenMax: string | null,
];

/** Tipo de servicio (SE, ST…), mainSchedule e idService */
export type ServicioRutaIds = [servicio: string, agenda: string, id: string];

export interface RutasIds {
  /** Por código de OPL */
  porOpl: Record<string, RutaIds[]>;
  /** Por id de ruta (`mainRoute`) */
  servicios: Record<string, ServicioRutaIds[]>;
  volumenes: Record<string, { nombre: string; code: string }>;
}

export interface ResumenIds {
  rutas: number;
  distritos: number;
  /** Servicios de las rutas con su agenda */
  servicios: number;
  porOpl: Record<string, number>;
}

/** Lo que se guarda de un país */
export interface IdsMapaRutas {
  /** Por código de OPL */
  opls: Record<string, OplIds>;
  consulta: ReferenciasConsulta | null;
  /** Por id de distrito */
  lugares: Record<string, LugarIds>;
  rutas: RutasIds;
  resumen: ResumenIds;
}

/** Lo que va contando «Actualizar ids», una línea NDJSON por evento */
export type EventoIdsMapa =
  | { tipo: 'avance'; hechas: number; total: number; actual: string }
  | { tipo: 'resultado'; opls: number; cambios: string[]; errores: string[] }
  | { tipo: 'error'; mensaje: string };
