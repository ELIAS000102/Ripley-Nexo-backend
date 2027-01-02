import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import { enParalelo } from '../../nucleo/lotes.util.js';
import { CacheCatalogosService } from '../../ripley/cache-catalogos.service.js';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import type { CatalogoResponse, MainZoneRow, RipleyListResponse } from '../../ripley/interfaces/ripley.interface.js';
import { RipleyHttpService } from '../../ripley/ripley-http.service.js';
import type { CambioRutaDto, GuardarRutasDto } from './dto/rutas.dto.js';
import type { MainRouteRow, RutaDistrito, RutaParaGuardar, SizeRow, Tamano, TamanoParaGuardar } from './interfaces/rutas.interface.js';

/** Las dos unidades de la última milla, con el nombre que Ripley pone en las rutas */
const FORMATOS: Record<number, string> = { 1: 'Días', 2: 'Horas' };

/**
 * Rutas de despacho: qué distritos reparte cada zona de un OPL (o sucursal de
 * despacho), qué días, con cuánta última milla y para qué tamaños de bulto.
 *
 * Es el mismo recorrido que la pantalla de rutas de Ripley: los catálogos al
 * entrar (tamaños y formato de última milla), el OPL, sus zonas y, al
 * consultar, las rutas de cada zona elegida.
 *
 * Al guardar, Ripley pide **la zona entera** (`allRoutes`), no solo lo que
 * cambió. Por eso se relee la zona justo antes y solo se reemplazan los campos
 * que el usuario tocó: lo demás sale de Ripley, no de lo que tenía la pantalla.
 */
@Injectable()
export class RutasService {
  private readonly logger = new Logger(RutasService.name);

  /** El catálogo con las unidades de la última milla (días / horas) */
  private readonly CATALOGO_FORMATO = 'last_mile_format';

  constructor(
    private readonly ripley: RipleyHttpService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly cache: CacheCatalogosService,
    private readonly contexto: ContextoPeticion,
  ) {}

  /** Tamaños de bulto ordenados del más chico al más grande, y los formatos de última milla */
  async listarCatalogos(pais = 'PE') {
    const [tamanos, formato] = await Promise.all([
      this.tamanosDeRipley(pais),
      this.cache.recordar(`catalogs|${this.CATALOGO_FORMATO}`, pais, () =>
        this.ripley.get<CatalogoResponse>(this.ripley.endpoint('catalogs'), pais, {
          q: this.CATALOGO_FORMATO,
          takeFirst: 1,
        }),
      ),
    ]);

    return {
      tamanos: ordenarTamanos(tamanos),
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
    return (await this.zonasDeRipley(courier, pais)).map((z) => ({ mainZone: z.id, nombre: z.name }));
  }

  /** Las zonas de un OPL tal como las da Ripley, con todos sus ids */
  async zonasDeRipley(courier: string, pais = 'PE'): Promise<MainZoneRow[]> {
    const data = await this.ripley.get<RipleyListResponse<MainZoneRow>>(this.ripley.endpoint('mainzones'), pais, {
      courier,
    });

    return data?.rows ?? [];
  }

  /**
   * Las rutas de una o varias zonas, una fila por distrito. Las zonas se piden
   * de dos en dos: el ritmo hacia Ripley lo pone RipleyHttpService, esto solo
   * evita lanzar veinte de golpe.
   */
  async listarRutas(zonas: string[], pais = 'PE') {
    const unicas = [...new Set(zonas)];

    const porZona = await enParalelo(unicas, 2, async (mainZone) =>
      (await this.filasDeZona(mainZone, pais)).map((r) => aRuta(mainZone, r)),
    );

    const rutas = porZona.flat();
    return { total: rutas.length, activas: rutas.filter((r) => r.activa).length, rutas };
  }

  /**
   * Guarda los cambios de una zona: relee la zona, aplica cada cambio sobre su
   * distrito, manda la zona entera y la vuelve a leer para devolver cómo quedó.
   * Si un cambio dice cómo estaba (`antes`) y en Ripley ya no es así, no guarda
   * nada: 409 (motivo 'ruta') con la zona como está ahora.
   */
  async guardarRutas(dto: GuardarRutasDto) {
    const pais = dto.pais ?? 'PE';
    const [filas, tamanos] = await Promise.all([this.filasDeZona(dto.mainZone, pais), this.tamanosDeRipley(pais)]);
    const porId = new Map(tamanos.map((t) => [t.id, t]));

    const antes: RutaDistrito[] = [];
    const despues: RutaDistrito[] = [];
    const nuevas = filas.map((r) => ({ ...r }));
    const distintas: string[] = [];

    for (const c of dto.cambios) {
      const i = nuevas.findIndex(
        (r) => r.communeOrDistrict?.id === c.distrito && (!c.mainRoute || r.mainRoute?.id === c.mainRoute),
      );
      if (i < 0) throw new BadRequestException(`El distrito ${c.distrito} no está en la zona ${dto.mainZone}`);

      const actual = nuevas[i];
      const otro = cambiadoEnRipley(c, aRuta(dto.mainZone, actual));
      if (otro.length) distintas.push(`${actual.communeOrDistrict.label} (${otro.join(', ')})`);
      const volumen = (id: string | undefined, previo: MainRouteRow['volumeMin']) => {
        if (id === undefined) return previo;
        const t = porId.get(id);
        if (!t) throw new BadRequestException(`El tamaño ${id} no existe en el catálogo de tamaños`);
        return { id: t.id, label: t.name, code: t.code };
      };

      const cambiada: MainRouteRow = {
        ...actual,
        isActive: c.activa ?? actual.isActive,
        frecuency: c.frecuencia ? [...new Set(c.frecuencia)].sort((a, b) => a - b) : actual.frecuency,
        lastMile: c.ultimaMilla ?? actual.lastMile,
        lastMileFormat: c.formato ? { id: c.formato, label: FORMATOS[c.formato] } : actual.lastMileFormat,
        volumeMin: volumen(c.volumenMin, actual.volumeMin),
        volumeMax: volumen(c.volumenMax, actual.volumeMax),
      };

      const desde = ordenDe(porId.get(cambiada.volumeMin?.id ?? ''));
      const hasta = ordenDe(porId.get(cambiada.volumeMax?.id ?? ''));
      if (desde !== null && hasta !== null && desde > hasta) {
        throw new BadRequestException(
          `${actual.communeOrDistrict.label}: el volumen mínimo (${cambiada.volumeMin?.label}) es mayor que el máximo (${cambiada.volumeMax?.label})`,
        );
      }

      antes.push(aRuta(dto.mainZone, actual));
      despues.push(aRuta(dto.mainZone, cambiada));
      nuevas[i] = cambiada;
    }

    if (distintas.length)
      throw new ConflictException({
        message: `Alguien cambió en Ripley ${distintas.join('; ')} mientras lo editabas. No se guardó nada de esta zona: revisa cómo está ahora y vuelve a guardar.`,
        motivo: 'ruta',
        rutas: filas.map((r) => aRuta(dto.mainZone, r)),
      });

    const payload = { mainZone: dto.mainZone, allRoutes: nuevas.map((r, i) => aRutaParaGuardar(r, i, porId)) };

    this.contexto.registrarCambio({ mainZone: dto.mainZone, rutas: antes }, { mainZone: dto.mainZone, rutas: despues });
    this.logger.log(`Guardando ${dto.cambios.length} distrito(s) de la zona ${dto.mainZone}`);

    const respuesta = await this.ripley.put<{ success?: boolean }>(
      this.ripley.endpoint('mainroutesSave'),
      pais,
      payload,
      undefined,
      { success: true },
    );
    if (respuesta && respuesta.success === false) {
      throw new BadGatewayException('Ripley no aceptó los cambios de la zona');
    }

    // Como la pantalla de Ripley: se vuelve a consultar para enseñar cómo quedó
    return { guardados: dto.cambios.length, ...(await this.listarRutas([dto.mainZone], pais)) };
  }

  /** Las filas de una zona tal como las da Ripley (una lista, o `{count, rows}` por si acaso) */
  private async filasDeZona(mainZone: string, pais: string): Promise<MainRouteRow[]> {
    const filas = await this.ripley.get<MainRouteRow[] | RipleyListResponse<MainRouteRow>>(
      `${this.ripley.endpoint('mainroutesZone')}/${encodeURIComponent(mainZone)}`,
      pais,
    );
    return Array.isArray(filas) ? filas : (filas?.rows ?? []);
  }

  private async tamanosDeRipley(pais: string): Promise<SizeRow[]> {
    const data = await this.cache.recordar('sizes|standard', pais, () =>
      this.ripley.get<RipleyListResponse<SizeRow>>(this.ripley.endpoint('sizes'), pais, { isStandardSize: true }),
    );
    return data?.rows ?? [];
  }
}

/** Qué de lo que se va a cambiar ya no está en Ripley como lo veía quien edita (sin `antes`, no se mira) */
function cambiadoEnRipley({ antes, ...c }: CambioRutaDto, ahora: RutaDistrito): string[] {
  if (!antes) return [];
  const mira = (toca: unknown, antes: unknown, ahora: unknown, que: string) =>
    toca !== undefined && antes !== undefined && String(antes ?? '') !== String(ahora ?? '') ? [que] : [];
  return [
    ...mira(c.activa, antes.activa, ahora.activa, 'estado'),
    ...mira(c.frecuencia, antes.frecuencia, ahora.frecuencia, 'días'),
    ...mira(c.ultimaMilla, antes.ultimaMilla, ahora.ultimaMilla, 'última milla'),
    ...mira(c.formato, antes.formato, ahora.formato?.nombre, 'unidad de la última milla'),
    ...mira(c.volumenMin, antes.volumenMin, ahora.volumenMin?.nombre, 'volumen mínimo'),
    ...mira(c.volumenMax, antes.volumenMax, ahora.volumenMax?.nombre, 'volumen máximo'),
  ];
}

/**
 * "Free Shipping" no trae orden, pero va primero: su capacidad es de -1 a 0,
 * la más chica, y Ripley deja ponerla como volumen mínimo.
 */
const ordenDe = (s: SizeRow | undefined) => (s ? (typeof s.order === 'number' ? s.order : 0) : null);

export function ordenarTamanos(filas: SizeRow[]): Tamano[] {
  return filas
    .map((s) => ({ id: s.id, nombre: s.name, code: s.code, orden: typeof s.order === 'number' ? s.order : null }))
    .sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0) || a.nombre.localeCompare(b.nombre));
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

/**
 * Una fila de `allRoutes` como la manda la pantalla de Ripley: un `id` que es
 * la posición, y los tamaños con todos sus datos del catálogo (más
 * `isDisabledEdit`, un resto de esa pantalla que se replica por si lo valida).
 */
export function aRutaParaGuardar(r: MainRouteRow, indice: number, tamanos: Map<string, SizeRow>): RutaParaGuardar {
  const tamano = (v: MainRouteRow['volumeMin']): TamanoParaGuardar | null => {
    if (!v) return null;
    const t = tamanos.get(v.id);
    if (!t) return { id: v.id, label: v.label, code: v.code };
    return {
      id: t.id,
      label: t.name,
      code: t.code,
      ...(t.country !== undefined ? { country: t.country } : {}),
      ...(t.cubicCapacityFrom !== undefined ? { cubicCapacityFrom: t.cubicCapacityFrom } : {}),
      ...(t.cubicCapacityTo !== undefined ? { cubicCapacityTo: t.cubicCapacityTo } : {}),
      ...(t.higherEquivalenceFactor !== undefined ? { higherEquivalenceFactor: t.higherEquivalenceFactor } : {}),
      isDisabledEdit: true,
      ...(t.order !== undefined ? { order: t.order } : {}),
      ...(t.quantityFactor !== undefined ? { quantityFactor: t.quantityFactor } : {}),
    };
  };

  const ultimaMilla = Number(r.lastMile);
  return {
    id: indice,
    mainRoute: { id: r.mainRoute?.id ?? '' },
    communeOrDistrict: { id: r.communeOrDistrict?.id ?? '', label: r.communeOrDistrict?.label ?? '' },
    frecuency: [...(r.frecuency ?? [])],
    isActive: r.isActive === true,
    lastMile: Number.isFinite(ultimaMilla) ? ultimaMilla : 0,
    lastMileFormat: r.lastMileFormat ?? null,
    volumeMax: tamano(r.volumeMax),
    volumeMin: tamano(r.volumeMin),
  };
}
