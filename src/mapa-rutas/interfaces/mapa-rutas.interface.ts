/** Una zona de un OPL */
export interface ZonaMapa {
  mainZone: string;
  nombre: string;
}

/** Un OPL de la configuración del mapa, con sus ids de Ripley ya resueltos */
export interface OplMapa {
  /** Código visible ("1130") */
  code: string;
  nombre: string;
  /** Id interno de la oficina en Ripley; null si no se pudo resolver */
  id: string | null;
  /** Todas sus zonas, como estaban al guardar */
  zonas: ZonaMapa[];
  /** Las zonas que se ven; null = todas */
  elegidas: string[] | null;
  /** Color en el mapa (#rrggbb); null = el que toque */
  color: string | null;
  /** El grupo en que está (lo pone la lectura; no se guarda dentro del OPL) */
  grupo?: string;
  /** Cuándo se leyeron sus ids guardados (lo pone la lectura); sin él, la próxima actualización los busca */
  idsEn?: string;
}

/** Un grupo de OPL de la configuración: se agregan poco a poco y cada persona elige cuáles ve */
export interface GrupoMapa {
  id: string;
  nombre: string;
  opls: OplMapa[];
}

/**
 * Lo que se guarda en la tabla `reportes` (tipo `mapa_rutas`). Antes de los grupos
 * se guardaba `opls` suelto: se lee como un solo grupo.
 */
export interface ConfiguracionMapaRutas {
  grupos?: GrupoMapa[];
  opls?: OplMapa[];
}

/** Dónde está un distrito (o comuna) según el árbol de regiones de Ripley */
export interface LugarRipley {
  region: string;
  /** null en Chile: sus comunas no van dentro de una provincia */
  provincia: string | null;
  distrito: string;
  /** El ubigeo en Perú, con el cero de delante */
  identifier: string;
}

/** Un distrito de una ruta de un OPL, tal como queda en la foto */
export interface RutaFoto {
  /** Código del OPL */
  opl: string;
  mainZone: string;
  mainRoute: string;
  /** Id de Ripley del distrito: la clave de `lugares` */
  distrito: string;
  /** El nombre que trae la ruta */
  nombre: string;
  activa: boolean;
  /** 1 = lunes … 7 = domingo */
  frecuencia: number[];
  ultimaMilla: number;
  /** «Días» u «Horas» */
  formato: string | null;
  volumenMin: string | null;
  volumenMax: string | null;
  /** Tipos de servicio de la ruta (SE, ST…), si la activación masiva los da con el mismo id */
  servicios: string[];
}

/** Un OPL en la foto: cuándo se leyó y si falló */
export interface OplFoto {
  code: string;
  nombre: string;
  color: string | null;
  zonas: ZonaMapa[];
  leidoEn: string | null;
  error: string | null;
  /**
   * Solo en la lectura de una persona (`POST /mapa-rutas/consultas`): el OPL no está
   * en la configuración. La foto compartida ya no guarda OPL buscados.
   */
  buscado: boolean;
}

/** Lo que una persona lee de un OPL en «Rutas por OPL»: solo para ella, no toca la foto */
export interface ConsultaOplMapa {
  opl: OplFoto;
  lugares: Record<string, LugarRipley>;
  rutas: RutaFoto[];
  avisos: string[];
}

/** Lo que va contando esa lectura, una línea NDJSON por evento */
export type EventoConsultaMapa =
  | { tipo: 'avance'; hechas: number; total: number; actual: string }
  | ({ tipo: 'resultado' } & ConsultaOplMapa)
  | { tipo: 'error'; mensaje: string };

/** La foto de las rutas de un país: lo que ven las dos vistas del mapa */
export interface FotoMapaRutas {
  pais: string;
  generado: string;
  usuarioEmail: string | null;
  actualizacionId: string | null;
  opls: OplFoto[];
  /** Los distritos que aparecen en las rutas, por id de Ripley */
  lugares: Record<string, LugarRipley>;
  rutas: RutaFoto[];
  /** Lo que no salió del todo bien (un OPL que falló, servicios que no se pudieron leer…) */
  avisos: string[];
}
