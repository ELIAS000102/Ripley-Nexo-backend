import { Injectable } from '@nestjs/common';
import { enParalelo } from '../../nucleo/lotes.util.js';
import { CacheCatalogosService } from '../../ripley/cache-catalogos.service.js';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import type { CatalogoResponse, MainZoneRow, RipleyListResponse } from '../../ripley/interfaces/ripley.interface.js';
import { RipleyHttpService } from '../../ripley/ripley-http.service.js';
import type { MainRouteRow, RutaDistrito, SizeRow, Tamano } from './interfaces/rutas.interface.js';

/**
 * Rutas de despacho: qué distritos reparte cada zona de un OPL (o sucursal de
 * despacho), qué días, con cuánta última milla y para qué tamaños de bulto.
 *
 * Es el mismo recorrido que la pantalla de rutas de Ripley: los catálogos al
 * entrar (tamaños y formato de última milla), el OPL, sus zonas y, al
 * consultar, las rutas de cada zona elegida. Solo lee.
 */
@Injectable()
export class RutasService {
  /** El catálogo con las unidades de la última milla (días / horas) */
  private readonly CATALOGO_FORMATO = 'last_mile_format';

  constructor(
    private readonly ripley: RipleyHttpService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly cache: CacheCatalogosService,
  ) {}

  /** Tamaños de bulto ordenados del más chico al más grande, y los formatos de última milla */
  async listarCatalogos(pais = 'PE') {
    const [tamanos, formato] = await Promise.all([
      this.cache.recordar('sizes|standard', pais, () =>
        this.ripley.get<RipleyListResponse<SizeRow>>(this.ripley.endpoint('sizes'), pais, { isStandardSize: true }),
      ),
      this.cache.recordar(`catalogs|${this.CATALOGO_FORMATO}`, pais, () =>
        this.ripley.get<CatalogoResponse>(this.ripley.endpoint('catalogs'), pais, {
          q: this.CATALOGO_FORMATO,
          takeFirst: 1,
        }),
      ),
    ]);

    return {
      tamanos: ordenarTamanos(tamanos?.rows ?? []),
      formatos: (formato?.parameters ?? []).map((p) => ({ id: p.id, nombre: p.label })),
    };
  }

  /** Solo operadores logísticos y sucursales de despacho, como en Ripley */
  async buscarOpl(q: string, pais = 'PE') {
    const { total, filas } = await this.catalogos.oficinasConTotal(pais, { q, tipo: 'opl' });

    return {
      total,
      opls: filas.map((o) => ({ id: o.id, code: o.code, nombre: o.name ?? '', activo: o.isActive ?? null })),
    };
  }

  async listarZonas(courier: string, pais = 'PE') {
    const data = await this.ripley.get<RipleyListResponse<MainZoneRow>>(this.ripley.endpoint('mainzones'), pais, {
      courier,
    });

    return (data?.rows ?? []).map((z) => ({ mainZone: z.id, nombre: z.name }));
  }

  /**
   * Las rutas de una o varias zonas, una fila por distrito. Las zonas se piden
   * de dos en dos: el ritmo hacia Ripley lo pone RipleyHttpService, esto solo
   * evita lanzar veinte de golpe.
   */
  async listarRutas(zonas: string[], pais = 'PE') {
    const unicas = [...new Set(zonas)];
    const base = this.ripley.endpoint('mainroutesZone');

    const porZona = await enParalelo(unicas, 2, async (mainZone) => {
      const filas = await this.ripley.get<MainRouteRow[] | RipleyListResponse<MainRouteRow>>(
        `${base}/${encodeURIComponent(mainZone)}`,
        pais,
      );
      const lista = Array.isArray(filas) ? filas : (filas?.rows ?? []);
      return lista.map((r) => aRuta(mainZone, r));
    });

    const rutas = porZona.flat();
    return { total: rutas.length, activas: rutas.filter((r) => r.activa).length, rutas };
  }
}

/** "Free Shipping" no trae orden: va al final, que no es un tamaño de verdad */
export function ordenarTamanos(filas: SizeRow[]): Tamano[] {
  return filas
    .map((s) => ({ id: s.id, nombre: s.name, code: s.code, orden: typeof s.order === 'number' ? s.order : null }))
    .sort((a, b) => (a.orden ?? Infinity) - (b.orden ?? Infinity) || a.nombre.localeCompare(b.nombre));
}

/** La fila de Ripley con nombres en castellano y sin huecos */
export function aRuta(mainZone: string, r: MainRouteRow): RutaDistrito {
  const volumen = (v: MainRouteRow['volumeMin']) => (v ? { id: v.id, nombre: v.label, code: v.code } : null);
  const ultimaMilla = Number(r.lastMile);

  return {
    mainZone,
    mainRoute: r.mainRoute?.id ?? '',
    distrito: { id: r.communeOrDistrict?.id ?? '', nombre: r.communeOrDistrict?.label ?? '' },
    formato: r.lastMileFormat ? { id: r.lastMileFormat.id, nombre: r.lastMileFormat.label } : null,
    ultimaMilla: Number.isFinite(ultimaMilla) ? ultimaMilla : 0,
    frecuencia: [...new Set((r.frecuency ?? []).map(Number).filter((d) => d >= 1 && d <= 7))].sort((a, b) => a - b),
    volumenMin: volumen(r.volumeMin),
    volumenMax: volumen(r.volumeMax),
    activa: r.isActive === true,
  };
}
