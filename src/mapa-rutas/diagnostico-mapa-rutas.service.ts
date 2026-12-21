import { Injectable, Logger } from '@nestjs/common';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import type { AgendaState } from '../configuracion/tipo-servicio/opl-masivo/interfaces/opl-masivo.interface.js';
import { OplMasivoService } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.service.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { CatalogosRipleyService } from '../ripley/catalogos.service.js';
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
}

/** Cuántos ids de ruta se enseñan como muestra cuando no coinciden */
const MUESTRA = 10;
/** Cuánto se guarda la geografía de un país para el mapa */
const GEOGRAFIA_MS = 6 * 60 * 60_000;

/**
 * La fase 0 del mapa de rutas (`docs/plan-mapa-rutas.md`): medir antes de construir.
 *
 * Solo lee. Responde dos preguntas que no se pueden contestar sin Ripley:
 *
 * 1. **Cómo nombra Ripley los lugares.** El árbol de cada región, aplanado: el
 *    mapa se une a las rutas por nombre de departamento, provincia y distrito,
 *    y con esta lista se ven las diferencias (y salen los alias).
 * 2. **Si las rutas de un OPL se pueden cruzar con sus tipos de servicio.** Las
 *    rutas de cada zona (`/mainroutes/mainZone`) traen `mainRoute.id`; la
 *    consulta de la activación masiva (`/mainroutes/schedules/state`) trae un
 *    `id` por ruta con su servicio. Si son el mismo id, el mapa puede filtrar
 *    por servicio.
 */
@Injectable()
export class DiagnosticoMapaRutasService {
  private readonly logger = new Logger(DiagnosticoMapaRutasService.name);
  private readonly geografias = new Map<string, { hasta: number; promesa: Promise<DistritoRipley[]> }>();

  constructor(
    private readonly ripley: RipleyHttpService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly rutas: RutasService,
    private readonly masivo: OplMasivoService,
  ) {}

  async diagnosticar(pais = 'PE', opl?: string, metodos: string[] = ['DP']) {
    const inicio = Date.now();
    const geografia = await this.geografia(pais);
    const delOpl = opl ? await this.delOpl(opl, pais, metodos, geografia) : null;

    return {
      pais,
      segundos: Math.round((Date.now() - inicio) / 100) / 10,
      geografia: { regiones: new Set(geografia.map((d) => d.region)).size, distritos: geografia },
      opl: delOpl,
    };
  }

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
          }))
        : [];
    });
  }

  /** Las zonas y rutas de un OPL, dónde caen y si sus ids cruzan con los de los servicios */
  private async delOpl(code: string, pais: string, metodos: string[], geografia: DistritoRipley[]) {
    const oficina = await this.catalogos.oficinaPorCodigo(code, pais, 'opl', 'el OPL');
    const zonas = await this.rutas.listarZonas(oficina.id, pais);
    const { rutas } = zonas.length
      ? await this.rutas.listarRutas(
          zonas.map((z) => z.mainZone),
          pais,
        )
      : { rutas: [] };

    const lugar = new Map(geografia.map((d) => [d.id, d]));
    const sinLugar = rutas.filter((r) => !lugar.has(r.distrito.id)).map((r) => r.distrito);
    const departamentos = new Map<string, number>();
    for (const r of rutas) {
      const d = lugar.get(r.distrito.id);
      if (d) departamentos.set(d.region, (departamentos.get(d.region) ?? 0) + 1);
    }

    const servicios = await this.servicios([oficina.id], pais, metodos);
    const enZonas = new Set(rutas.map((r) => r.mainRoute).filter(Boolean));
    const enEstado = new Set(servicios.filas.map((f) => f.id));
    const coinciden = [...enZonas].filter((id) => enEstado.has(id));

    this.logger.log(
      `Diagnóstico ${pais}/${code}: ${zonas.length} zonas, ${rutas.length} distritos, ${coinciden.length}/${enZonas.size} rutas cruzan con servicios`,
    );

    return {
      id: oficina.id,
      code: oficina.code,
      nombre: oficina.name ?? '',
      zonas: zonas.map((z) => ({
        ...z,
        distritos: rutas.filter((r) => r.mainZone === z.mainZone).length,
        rutas: new Set(rutas.filter((r) => r.mainZone === z.mainZone).map((r) => r.mainRoute)).size,
      })),
      distritos: rutas.length,
      activos: rutas.filter((r) => r.activa).length,
      departamentos: Object.fromEntries([...departamentos].sort((a, b) => b[1] - a[1])),
      /** Distritos de las rutas que no están en el árbol de regiones: no se podrían ubicar */
      sinLugar,
      cruceServicios: {
        metodos: servicios.consultas,
        rutasEnZonas: enZonas.size,
        rutasEnServicios: enEstado.size,
        coinciden: coinciden.length,
        soloEnZonas: [...enZonas].filter((id) => !enEstado.has(id)).slice(0, MUESTRA),
        soloEnServicios: [...enEstado].filter((id) => !enZonas.has(id)).slice(0, MUESTRA),
        /** Lo que trae la consulta de servicios de cada ruta que coincide, de muestra */
        ejemplos: servicios.filas
          .filter((f) => enZonas.has(f.id))
          .slice(0, MUESTRA)
          .map((f) => ({
            mainRoute: f.id,
            zona: f.zone,
            agenda: f.scheduleName,
            servicio: f.typeOfService,
            activa: f.active,
            checkout: f.enabledForCheckout,
            mainZone: f.mainZone,
          })),
      },
    };
  }

  /**
   * Las rutas de unos OPL según la activación masiva: una consulta por método y
   * servicio, con todos los orígenes de stock. Ripley devuelve las de todos los
   * OPL; se quedan las suyas. Una combinación que falla se anota y se sigue.
   * También lo usa la actualización del mapa, para el servicio de cada ruta.
   */
  async servicios(couriers: string[], pais: string, metodos: string[]) {
    const suyos = new Set(couriers);
    const [todos, origenes] = await Promise.all([
      this.masivo.listarMetodosEntrega(pais),
      this.masivo.listarOrigenes(pais),
    ]);
    const elegidos = metodos.includes('TODOS') ? todos : todos.filter((m) => metodos.includes(m.code));
    const combinaciones = elegidos.flatMap((m) => m.servicios.map((s) => ({ metodo: m.code, servicio: s.code })));

    const resultados = await enParalelo(combinaciones, 2, async (c) => {
      try {
        const filas: AgendaState[] = await this.masivo.consultarEstado({
          pais,
          deliveryCode: c.metodo,
          serviceCode: c.servicio,
          origenes: origenes.map((o) => o.code),
        });
        const suyas = filas.filter((f) => suyos.has(f.courier));
        return { ...c, filas: suyas, total: filas.length, error: null as string | null };
      } catch (e) {
        return { ...c, filas: [] as AgendaState[], total: 0, error: e instanceof Error ? e.message : String(e) };
      }
    });

    return {
      filas: resultados.flatMap((r) => r.filas),
      consultas: resultados.map((r) => ({
        metodo: r.metodo,
        servicio: r.servicio,
        delOpl: r.filas.length,
        total: r.total,
        error: r.error,
      })),
    };
  }
}
