import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import { isoToRipleyDate } from '../../ripley/utils/date.util.js';
import { hoyEnPais, soloFecha, ventanaFechas } from '../../nucleo/fechas.js';
import { ConfiguracionCdsService } from './configuracion-cds.service.js';
import { IdsCdsService, firmaCd, idsVigentes } from './ids-cds.service.js';
import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import type {
  Cd,
  FalloReporte,
  IdsCd,
  PeticionCds,
  RegistroReporte,
  ReporteCds,
} from './interfaces/reporte-cds.interface.js';
import { RipleyApiError } from '../../ripley/ripley.errors.js';
import { enLotes } from '../../nucleo/lotes.util.js';

/** Una agenda lista para consultar */
interface Tarea {
  cd: Cd;
  scheduleId: string;
  jornada: string;
  agendaActiva: boolean;
  agendaNombre: string;
  /** Si sus ids estaban guardados o se acaban de buscar */
  ids: 'guardados' | 'consultados';
}

/**
 * Para seguir un reporte que se arma en segundo plano (la actualización):
 * cuántas agendas hay por CD, cada una que termina y cada petición a Ripley.
 */
export interface SeguimientoCds {
  /** Ya se saben las agendas a consultar: cuántas por CD */
  agendas?: (porCd: { cd: Cd; total: number }[]) => Promise<void>;
  /** Terminó una agenda. Si devuelve false (la cancelaron), las que faltan no se piden */
  agenda?: (a: { cd: string; ok: boolean }) => Promise<boolean>;
  /** Una petición a Ripley, según termina (para «Solicitudes») */
  peticion?: (p: PeticionCds) => void;
}

/** Lo que dejó buscar los ids de los CDs desde la configuración */
export interface ResultadoIdsCds {
  /** CDs con sus ids guardados (los que ya los tenían y los que se buscaron ahora) */
  guardados: number;
  /** Los que se buscaron ahora */
  buscados: number;
  errores: string[];
}

const nombreCd = (cd: Cd) => cd.alias?.[0] || cd.nombre || cd.code;

/**
 * Arma el reporte de capacidad por centro de distribución: resuelve las agendas de
 * picking de cada CD configurado, consulta sus capacidades en lotes (para no
 * saturar la API corporativa) y aplana el resultado a CD × jornada × día.
 * Los fallos individuales (una agenda sin catálogo, un 404, etc.) no abortan el
 * reporte completo: se acumulan en `cobertura.fallidas` para que el cliente decida.
 *
 * **Con ids guardados** (2026-12-03): el almacén y las agendas de cada CD se
 * buscan una vez y se guardan en `cds_ids`. Con ellos, una actualización solo
 * pide los días de cada agenda: se ahorra el catálogo de servicios y dos
 * llamadas por CD. Se vuelven a buscar si cambian las jornadas del CD, pasada
 * una semana o si una agenda guardada da error.
 */
@Injectable()
export class CdsService {
  private readonly logger = new Logger(CdsService.name);

  /** Llamadas simultáneas a la API corporativa */
  private readonly CONCURRENCIA = 6;

  constructor(
    private readonly catalogos: CatalogosRipleyService,
    private readonly configuracion: ConfiguracionCdsService,
    @Optional() private readonly ids?: IdsCdsService,
  ) {}

  // ---------- Ids ----------

  /** Busca en Ripley el almacén de un CD y sus agendas de picking, y las reparte por jornada */
  private async resolver(cd: Cd, pais: string, servicios: () => Promise<Map<string, string>>): Promise<IdsCd> {
    const oficina = await this.catalogos.oficinaPorCodigo(cd.code, pais, 'almacen');
    const agendas = await this.catalogos.agendasDePicking(oficina.id, pais);
    const mapa = await servicios();
    const ids: IdsCd = {
      code: cd.code,
      firma: firmaCd(cd),
      warehouseId: oficina.id,
      agendas: [],
      excluidas: [],
      sinCapacidad: [],
      todas: [],
      consultadoEn: new Date().toISOString(),
    };
    for (const a of agendas) {
      // Una agenda puede tener capacidades en varios almacenes:
      // hay que tomar la de ESTE CD, no la primera de la lista.
      const capacidad = a.capacities?.find((c) => c.warehouseId === oficina.id) ?? a.capacities?.[0];
      const jornada = mapa.get(a.services?.[0]);
      if (jornada && !ids.todas.includes(jornada.toUpperCase())) ids.todas.push(jornada.toUpperCase());
      if (jornada && !cd.jornadas.includes(jornada.toUpperCase())) {
        if (!ids.excluidas.includes(jornada)) ids.excluidas.push(jornada);
        continue;
      }
      if (!capacidad?.capacityId || !jornada) {
        ids.sinCapacidad.push({ jornada: jornada ?? null, agenda: a.name });
        continue;
      }
      ids.agendas.push({ jornada, scheduleId: capacidad.capacityId, nombre: a.name, activa: a.active });
    }
    return ids;
  }

  /**
   * Busca y guarda los ids de los CDs del país que no los tengan vigentes: lo
   * llama la configuración al guardarse, para que la próxima actualización ya
   * vaya directo. Un CD que falla no frena a los demás.
   */
  async asegurarIds(pais: string): Promise<ResultadoIdsCds> {
    const cds = await this.configuracion.cds(pais);
    if (!this.ids || !cds.length) return { guardados: 0, buscados: 0, errores: [] };
    const guardados = await this.ids.cargar(pais);
    let servicios: Promise<Map<string, string>> | null = null;
    const mapa = () => (servicios ??= this.catalogos.mapaServicios(pais));
    const errores: string[] = [];
    const nuevos: IdsCd[] = [];
    await Promise.all(
      cds
        .filter((cd) => !idsVigentes(guardados.get(cd.code), cd))
        .map(async (cd) => {
          try {
            nuevos.push(await this.resolver(cd, pais, mapa));
          } catch (e) {
            errores.push(`${cd.code} ${nombreCd(cd)}: ${(e as Error).message}`);
          }
        }),
    );
    const fallo = await this.ids.guardar(pais, nuevos);
    if (fallo) return { guardados: cds.length - nuevos.length - errores.length, buscados: 0, errores: [fallo, ...errores] };
    return { guardados: cds.length - errores.length, buscados: nuevos.length, errores };
  }

  // ---------- Reporte ----------

  async reporte(pais = 'PE', dias = 5, desdeParam?: string, seguir?: SeguimientoCds): Promise<ReporteCds> {
    // La fecha mínima es hoy en la zona del país, no la del servidor
    const hoy = hoyEnPais(pais);
    const desde = desdeParam && desdeParam > hoy ? desdeParam : hoy;
    const fechas = ventanaFechas(desde, dias);

    // Qué CDs y qué jornadas: lo que configuró la operación en el panel
    const cds = await this.configuracion.cds(pais);

    if (!cds.length) {
      throw new BadRequestException(
        `No hay centros de distribución configurados para ${pais}: agrégalos en el apartado Reporte CDs, en "Configurar CDs".`,
      );
    }

    this.logger.log(`Reporte de ${cds.length} CD(s) — ${fechas[0]} a ${fechas.at(-1)}`);

    const fallidas: FalloReporte[] = [];
    let orden = 0;
    const anotar = (p: Omit<PeticionCds, 'orden'>) => seguir?.peticion?.({ ...p, orden: ++orden });

    // 1. Los ids de cada CD: los guardados si siguen valiendo; si no, se buscan
    //    (catálogo de servicios una sola vez, y almacén y agendas por CD)
    const guardados = this.ids ? await this.ids.cargar(pais) : new Map<string, IdsCd>();
    let servicios: Promise<Map<string, string>> | null = null;
    const mapa = () => (servicios ??= this.catalogos.mapaServicios(pais));
    const nuevos: IdsCd[] = [];
    const porCd = await Promise.all(
      cds.map(async (cd) => {
        const g = guardados.get(cd.code);
        if (g && idsVigentes(g, cd)) return { cd, ids: g, origen: 'guardados' as const };
        const inicio = new Date();
        try {
          const ids = await this.resolver(cd, pais, mapa);
          nuevos.push(ids);
          anotar({
            cd: cd.code,
            cdNombre: nombreCd(cd),
            tipo: 'agendas',
            jornada: null,
            agenda: null,
            pedido: { codigo: cd.code },
            estado: ids.agendas.length ? 'ok' : 'sin_datos',
            mensaje: `${ids.agendas.length} ${ids.agendas.length === 1 ? 'agenda' : 'agendas'} de sus jornadas${ids.excluidas.length ? `; fuera del reporte: ${ids.excluidas.join(', ')}` : ''}`,
            meta: { inicio: inicio.toISOString(), ms: Date.now() - +inicio, ids: 'consultados' },
          });
          return { cd, ids, origen: 'consultados' as const };
        } catch (e) {
          fallidas.push({ cd: cd.code, jornada: null, agenda: null, error: (e as Error).message });
          anotar({
            cd: cd.code,
            cdNombre: nombreCd(cd),
            tipo: 'agendas',
            jornada: null,
            agenda: null,
            pedido: { codigo: cd.code },
            estado: 'error',
            mensaje: (e as Error).message,
            meta: { inicio: inicio.toISOString(), ms: Date.now() - +inicio, ids: 'consultados' },
          });
          return { cd, ids: null, origen: 'consultados' as const };
        }
      }),
    );
    if (this.ids && nuevos.length) await this.ids.guardar(pais, nuevos);

    // 2. Lista plana de agendas a consultar (se incluyen activas e inactivas).
    //    Solo las de las jornadas configuradas: las demás no se consultan y se
    //    cuentan en "excluidas", para que se note si aparece una nueva
    const tareas: Tarea[] = [];
    const excluidas: Record<string, string[]> = {};
    for (const { cd, ids, origen } of porCd) {
      if (!ids) continue;
      if (ids.excluidas.length) excluidas[cd.code] = [...ids.excluidas];
      for (const s of ids.sinCapacidad)
        fallidas.push({
          cd: cd.code,
          jornada: s.jornada,
          agenda: s.agenda,
          error: 'Agenda sin capacidad para este almacén o sin servicio asociado',
        });
      for (const a of ids.agendas)
        tareas.push({
          cd,
          scheduleId: a.scheduleId,
          jornada: a.jornada,
          agendaActiva: a.activa,
          agendaNombre: a.nombre,
          ids: origen,
        });
    }

    this.logger.log(`${tareas.length} agenda(s) a consultar`);
    await seguir?.agendas?.(cds.map((cd) => ({ cd, total: tareas.filter((t) => t.cd.code === cd.code).length })));
    let parar = false;

    // 3. Capacidades: una llamada por agenda cubre todos los días del rango
    const desdeRipley = isoToRipleyDate(desde);
    const caducos = new Set<string>();

    const resultados = await enLotes(tareas, this.CONCURRENCIA, async (t) => {
      // Cancelada: lo que falta no se pide (el reporte no se guarda)
      if (parar) return { tarea: t, dias: [], vacia: true, error: null };
      const inicio = new Date();
      const r = await this.consultar(t, pais, desdeRipley);
      const enRango = r.dias.filter((d) => fechas.includes(soloFecha(d.day))).length;
      anotar({
        cd: t.cd.code,
        cdNombre: nombreCd(t.cd),
        tipo: 'capacidad',
        jornada: t.jornada,
        agenda: t.agendaNombre,
        pedido: { codigo: t.cd.code, jornada: t.jornada, agenda: t.agendaNombre, desde },
        estado: r.error ? 'error' : r.vacia || !enRango ? 'sin_datos' : 'ok',
        mensaje: r.error ?? (r.vacia ? 'La agenda no tiene capacidades creadas' : enRango ? `${enRango} ${enRango === 1 ? 'día' : 'días'} en el rango` : 'Sin días en el rango del reporte'),
        meta: { inicio: inicio.toISOString(), ms: Date.now() - +inicio, ids: t.ids },
      });
      // Una agenda guardada que ya no responde: el CD se vuelve a buscar la próxima vez
      if (r.error && t.ids === 'guardados') caducos.add(t.cd.code);
      if (seguir?.agenda && !(await seguir.agenda({ cd: t.cd.code, ok: !r.error }))) parar = true;
      return r;
    });
    if (this.ids && caducos.size) await this.ids.olvidar(pais, [...caducos]);

    // 4. Aplanar al grano fino: CD × jornada × día
    const registros: RegistroReporte[] = [];
    const jornadas = new Set<string>();
    let exitosas = 0;
    let vacias = 0;

    for (const r of resultados) {
      if (r.vacia) {
        vacias++;
        continue;
      }

      if (r.error) {
        fallidas.push({
          cd: r.tarea.cd.code,
          jornada: r.tarea.jornada,
          agenda: r.tarea.agendaNombre,
          error: r.error,
        });
        continue;
      }

      exitosas++;
      jornadas.add(r.tarea.jornada);

      const porFecha = new Map(r.dias.map((d) => [soloFecha(d.day), d]));

      for (const fecha of fechas) {
        const d = porFecha.get(fecha);
        const asignado = Number(d?.assigned ?? 0);
        const utilizado = Number(d?.occupied ?? 0);

        registros.push({
          cd: r.tarea.cd.code,
          jornada: r.tarea.jornada,
          fecha,
          asignado,
          utilizado,
          // Siempre utilizado sobre asignado, nunca promedio de porcentajes
          porcentaje: asignado > 0 ? Math.round((utilizado / asignado) * 100) : 0,
          activo: d?.active ?? false,
          agendaActiva: r.tarea.agendaActiva,
          sinDato: !d,
        });
      }
    }

    return {
      parametros: { pais: pais.toUpperCase().trim(), desde, dias, fechas },
      cds,
      jornadas: [...jornadas].sort().map((code) => ({ code })),
      registros,
      excluidas,
      cobertura: { agendas: tareas.length, exitosas, vacias, fallidas },
    };
  }

  /** Las capacidades de una agenda: una llamada cubre todos los días del rango */
  private async consultar(
    t: Tarea,
    pais: string,
    desdeRipley: string,
  ): Promise<{ tarea: Tarea; dias: CapacityByDay[]; vacia: boolean; error: string | null }> {
    try {
      const data = await this.catalogos.capacidadesDePicking(t.scheduleId, pais, desdeRipley);
      return {
        tarea: t,
        dias: data?.capacityByDayArray ?? [],
        vacia: false,
        error: null,
      };
    } catch (e) {
      // Un 404 significa que la agenda existe pero no tiene capacidades:
      // se omite del reporte sin contarla como fallo.
      if (e instanceof RipleyApiError && e.esNoEncontrado) {
        this.logger.log(`Sin capacidades: "${t.agendaNombre}"`);
        return { tarea: t, dias: [], vacia: true, error: null };
      }

      this.logger.warn(`Falló "${t.agendaNombre}" — ${(e as Error).message}`);
      return {
        tarea: t,
        dias: [],
        vacia: false,
        error: (e as Error).message,
      };
    }
  }
}
