/** Un tamaño de bulto — GET /sizes?isStandardSize=true */
export interface SizeRow {
  id: string;
  name: string;
  code: string;
  country?: string;
  cargoDefaultCode?: string;
  cubicCapacityFrom?: number;
  cubicCapacityTo?: number;
  /** Del más chico al más grande; "Free Shipping" no lo trae */
  order?: number;
  quantityFactor?: number;
  higherEquivalenceFactor?: number;
}

/** Un distrito (o comuna) de una zona — GET /mainroutes/mainZone/{mainZoneId} */
export interface MainRouteRow {
  mainRoute: { id: string };
  communeOrDistrict: { id: string; label: string };
  /** id 1 = días, 2 = horas (catálogo last_mile_format) */
  lastMileFormat?: { id: number; label: string } | null;
  lastMile?: number | string | null;
  /** Días que se reparte: 1 = lunes … 7 = domingo */
  frecuency?: number[] | null;
  volumeMin?: { id: string; label: string; code: string } | null;
  volumeMax?: { id: string; label: string; code: string } | null;
  isActive?: boolean;
}

export interface Tamano {
  id: string;
  nombre: string;
  code: string;
  orden: number | null;
}

export interface RutaDistrito {
  mainZone: string;
  mainRoute: string;
  distrito: { id: string; nombre: string };
  formato: { id: number; nombre: string } | null;
  ultimaMilla: number;
  frecuencia: number[];
  volumenMin: { id: string; nombre: string; code: string } | null;
  volumenMax: { id: string; nombre: string; code: string } | null;
  activa: boolean;
}

/** Un tamaño dentro del PUT: el del catálogo entero, con `label` en vez de `name` */
export interface TamanoParaGuardar {
  id: string;
  label: string;
  code: string;
  country?: string;
  cubicCapacityFrom?: number;
  cubicCapacityTo?: number;
  higherEquivalenceFactor?: number;
  isDisabledEdit?: boolean;
  order?: number;
  quantityFactor?: number;
}

/** Una fila de `allRoutes` en PUT /mainroutes/routes */
export interface RutaParaGuardar {
  /** La posición en la lista (0, 1, 2…) */
  id: number;
  mainRoute: { id: string };
  communeOrDistrict: { id: string; label: string };
  frecuency: number[];
  isActive: boolean;
  lastMile: number;
  lastMileFormat: { id: number; label: string } | null;
  volumeMax: TamanoParaGuardar | null;
  volumeMin: TamanoParaGuardar | null;
}
