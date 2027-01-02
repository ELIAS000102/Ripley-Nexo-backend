import { Injectable } from '@nestjs/common';
import type { AgendaState, ReferenciasConsulta } from '../configuracion/tipo-servicio/opl-masivo/interfaces/opl-masivo.interface.js';
import { OplMasivoService } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.service.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import type { RipleyListResponse } from '../ripley/interfaces/ripley.interface.js';
import { RipleyHttpService } from '../ripley/ripley-http.service.js';
import type { RegionDetalle, RegionRow } from '../simulacion/interfaces/simulacion.interface.js';
import { comunasDeRegion } from '../simulacion/utils/comunas.util.js';

/** Un distrito (o comuna) de Ripley con el lugar donde está */
export interface DistritoRipley {
  /** El id de Ripley: el mismo `communeOrDistrict.id` de las rutas */
  id: string;
  region: string;
  /** null en Chile: sus comunas no van dentro de una provincia */
  provincia: string | null;
  distrito: string;
  /** El ubigeo en Perú, con el cero de delante */
  identifier: string;
  regionId: string;
  /** null en Chile */
  provinciaId: string | null;
  /** El código sin el cero de delante */
  codigo: string;
}

/** El método de entrega cuyos servicios se cruzan con las rutas */
const METODO_SERVICIOS = 'DP';

/** Cuánto se guarda la geografía de un país para el mapa */
const GEOGRAFIA_MS = 6 * 60 * 60_000;

/**
 * Lo que la actualización del mapa lee de Ripley además de las zonas de los OPL:
 *
 * 1. **La geografía**: el árbol de cada región, aplanado. El mapa se une a las
 *    rutas por nombre de departamento, provincia y distrito.
 * 2. **El servicio de cada ruta**: la consulta de la activación masiva trae un
 *    `id` por ruta con su servicio, el mismo `mainRoute` de las zonas.
 */
@Injectable()
export class LecturasMapaRutasService {
  private readonly geografias = new Map<string, { hasta: number; promesa: Promise<DistritoRipley[]> }>();

  constructor(
    private readonly ripley: RipleyHttpService,
    private readonly masivo: OplMasivoService,
  ) {}

  /**
   * La geografía de unas horas atrás, para el mapa (leerla entera tarda). `fresca`
   * la vuelve a leer: un distrito que no está puede ser nuevo en Ripley.
   */
  geografiaGuardada(pais: string, fresca = false): Promise<DistritoRipley[]> {
    const guardada = this.geografias.get(pais);
    if (!fresca && guardada && guardada.hasta > Date.now()) return guardada.promesa;
    const promesa = this.geografia(pais);
    this.geografias.set(pais, { hasta: Date.now() + GEOGRAFIA_MS, promesa });
    promesa.catch(() => this.geografias.delete(pais));
    return promesa;
  }

  /** Todos los distritos del país, región por región, con su provincia */
  async geografia(pais: string): Promise<DistritoRipley[]> {
    const lista = await this.ripley.get<RipleyListResponse<RegionRow>>(this.ripley.endpoint('regions'), pais);
    const regiones = lista?.rows ?? [];

    const arboles = await enParalelo(regiones, 3, (r) =>
      this.ripley.get<RegionDetalle>(`${this.ripley.endpoint('regions')}/${encodeURIComponent(r.id)}`, pais),
    );

    return arboles.flatMap((arbol, i) => {
      const region = arbol?.name ?? regiones[i].name;
      return arbol
        ? comunasDeRegion(arbol).map(({ comuna, provincia }) => ({
            id: comuna.id,
            region,
            provincia,
            distrito: comuna.name,
            identifier: comuna.identifier ?? '',
            regionId: arbol.id ?? regiones[i].id,
            provinciaId: provincia === null ? null : (comuna.province ?? null),
            codigo: comuna.code ?? '',
          }))
        : [];
    });
  }

  /** Los ids con que se piden los servicios de las rutas: el método DP con sus tipos y los orígenes de stock */
  referenciasServicios(pais: string): Promise<ReferenciasConsulta> {
    return this.masivo.referencias(METODO_SERVICIOS, pais);
  }

  /**
   * Las rutas de unos OPL según la activación masiva: una consulta por tipo de
   * servicio, con todos los orígenes de stock. Ripley devuelve las de todos los
   * OPL; se quedan las suyas. Una consulta que falla se anota y se sigue.
   */
  async servicios(couriers: string[], pais: string, referencias: ReferenciasConsulta) {
    const suyos = new Set(couriers);
    const resultados = await enParalelo(referencias.metodo.typeOfServices, 2, async (s) => {
      try {
        const filas: AgendaState[] = await this.masivo.consultarConReferencias(referencias, s.code, pais);
        return { filas: filas.filter((f) => suyos.has(f.courier)), total: filas.length, error: null as string | null };
      } catch (e) {
        return { filas: [] as AgendaState[], total: 0, error: e instanceof Error ? e.message : String(e) };
      }
    });
    return {
      filas: resultados.flatMap((r) => r.filas),
      consultas: resultados.map(({ total, error }) => ({ total, error })),
    };
  }
}
