/** Un tamaño de bulto — GET /sizes?isStandardSize=true */
export interface SizeRow {
  id: string;
  name: string;
  code: string;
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
