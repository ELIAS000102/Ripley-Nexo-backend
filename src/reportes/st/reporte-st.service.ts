import { Injectable, Logger } from '@nestjs/common';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import { RipleyApiError } from '../../ripley/ripley.errors.js';
import { isoToRipleyDate } from '../../ripley/utils/date.util.js';
import { diaDeVenta, diasEntre, horaEnPais, hoyEnPais, sumarDias, ventanaFechas } from '../../nucleo/fechas.js';
import { enLotes } from '../../nucleo/lotes.util.js';
import { plano } from '../../nucleo/texto.js';
import { GruposLeadtimeService, type FechasDeCodigo } from '../../lead_time/grupos.service.js';
import { MatricesService } from '../../lead_time/matrices/matrices.service.js';
import { nombreBase, type VigenciaTienda } from '../../lead_time/versionado.service.js';
import { RecepcionService } from '../../agendas/recepcion/recepcion.service.js';
import { TransferenciaAgendasService } from '../../agendas/transferencia/transferencia-agendas.service.js';
import { SimulacionService } from '../../simulacion/simulacion.service.js';
import type { Comuna, RegionDetalle } from '../../simulacion/interfaces/simulacion.interface.js';
import { PickingService } from '../../agendas/picking/picking.service.js';
import {
  esCodigoDistrito,
  firmaPicking,
  firmaRecepcion,
  firmaSimulacion,
  firmaTransferencia,
  DIAS_PICKING_POR_DEFECTO,
  NOMBRE_PICKING,
  SEMANAS_POR_DEFECTO,
  vinculosDeLeadtime,
  type VinculoLeadtime,
} from './configuracion-st.js';
import { DatosStService, type FilaIdsSt } from './datos-st.service.js';
import type {
  AgendaReporte,
  AlcanceSt,
  BloqueoSt,
  ConfiguracionSt,
  DiaSt,
  EventoDeTienda,
  FechasTienda,
  IdsAgendaSt,
  IdsSimulacionSt,
  InfoMallaSt,
  MallaDeTienda,
  ModoMalla,
  PeticionSt,
  PickingReporteSt,
  PickingsSt,
  ReporteSt,
  SimulacionCfgSt,
  TablaPickingSt,
  TablaSt,
  TiendaCfgSt,
  TiendaReporte,
} from './interfaces/reporte-st.interface.js';
import {
  aplicarBloqueos,
  cruzarAgendas,
  dentroDe,
  diasDeRecepcion,
  mallaDeTienda,
  porFecha,
  recepcionSegun,
  totalizar,
  type MallaEn,
  type MallaUsada,
} from './reporte-st.calculo.js';
import { comunasDeRegion } from '../../simulacion/utils/comunas.util.js';

/** Tiendas que se consultan a la vez: cada una son dos lecturas y una simulación */
export const TIENDAS_A_LA_VEZ = 3;

/** El orden de las peticiones de cada tienda en el historial */
const ORDEN_TIPOS: PeticionSt['tipo'][] = ['recepcion', 'transferencia', 'simulacion'];
const TABLAS_PICKING: TablaPickingSt[] = ['pickingRt', 'pickingDt'];
const SERVICIO_PICKING: Record<TablaPickingSt, 'RT' | 'DT'> = { pickingRt: 'RT', pickingDt: 'DT' };

/** Sin las tiendas del ST no hace falta Lead time */
const SIN_TEORICAS = { porCodigo: new Map<string, FechasDeCodigo>(), error: null };

/**
 * Lo que de verdad se actualiza: una parte sola necesita el reporte guardado
 * para el resto; sin él (o si no trae los pickings como ahora), todo.
 */
export function alcanceEfectivo(pedido: AlcanceSt | undefined, anterior: ReporteSt | null): AlcanceSt {
  if (!pedido || pedido === 'todo' || !anterior) return 'todo';
  if (pedido === 'picking' && !anterior.parametros) return 'todo';
  return pedido;
}

/** La API corporativa no responde: insistir con el resto solo llena el log */
const NO_RESPONDE = /no está respondiendo|No se pudo contactar/;

interface EventoVigente {
  nombre: string;
  cargadaEn: string;
  porCodigo: Map<string, MallaDeTienda>;
  vigencias: Map<string, VigenciaTienda>;
}
export interface MallasDelPais {
  valle: Map<string, MallaDeTienda>;
  eventos: EventoVigente[];
  info: InfoMallaSt;
}

/** Las mallas de una configuración: una para todas las tiendas, o la de cada grupo de tiendas */
export interface MallasPorGrupo {
  vinculos: VinculoLeadtime[];
  /** Las de cada vínculo, en su orden */
  todas: MallasDelPais[];
  /** Las que tocan a un grupo de tiendas */
  deGrupo: (grupo: string) => MallasDelPais;
  /** Lo que se dice de ellas en el reporte, junto */
  info: InfoMallaSt;
}

/** Lo que hace falta para generar: la configuración, sus semillas de ids y por dónde va */
export interface PedidoReporteSt {
  pais: string;
  configuracion: ConfiguracionSt;
  semillas?: Map<string, IdsAgendaSt>;
  usuarioEmail?: string | null;
  actualizacionId?: string | null;
  hoy?: string;
  /** La hora de ahora en el país (HH:MM): con la hora de corte decide el día de venta */
  hora?: string;
  /** Qué se actualiza (todo, por defecto); lo demás se toma de `anterior` */
  alcance?: AlcanceSt;
  /** Semanas de las tiendas del ST y días de los pickings, desde hoy */
  semanas?: number;
  dias?: number;
  /** El reporte guardado: de él salen las partes que no se actualizan */
  anterior?: ReporteSt | null;
  /**
   * Se llama al terminar cada tienda, con lo que se le pidió a Ripley; si
   * devuelve false, se deja de preguntar.
   */
  avance?: (a: {
    hechas: number;
    codigo: string;
    grupo: string;
    peticiones: PeticionSt[];
  }) => Promise<boolean> | boolean;
}

/**
 * El Reporte ST: por cada tienda, su agenda de **recepción** y la de
 * **transferencia** que la abastece, cruzadas con la malla de un grupo de Lead
 * time (la base, o la de un evento en su vigencia), más la **fecha teórica**
 * (la de Lead time para una venta de hoy, corrida si la recepción cae en un
 * inventario o un feriado) frente a la **real** (la del simulador de Ripley).
 *
 * Los ids de Ripley de cada tienda se guardan la primera vez que se consultan
 * (`st_ids`): las siguientes actualizaciones van directo a las capacidades.
 */
@Injectable()
export class ReporteStService {
  private readonly logger = new Logger(ReporteStService.name);

  constructor(
    private readonly catalogos: CatalogosRipleyService,
    private readonly matrices: MatricesService,
    private readonly gruposLeadtime: GruposLeadtimeService,
    private readonly recepciones: RecepcionService,
    private readonly transferencias: TransferenciaAgendasService,
    private readonly simulacion: SimulacionService,
    private readonly datos: DatosStService,
    private readonly pickings: PickingService,
  ) {}

  async generar(p: PedidoReporteSt): Promise<ReporteSt> {
    const { pais, configuracion: c } = p;
    const hoy = p.hoy ?? hoyEnPais(pais);
    // La fecha teórica es la de una venta de hoy, o de mañana si ya pasó la hora de corte
    const venta = diaDeVenta(hoy, p.hora ?? horaEnPais(pais), c.horaCorte);
    const anterior = p.anterior ?? null;
    const alcance = alcanceEfectivo(p.alcance, anterior);
    const conSt = alcance !== 'picking';
    const conPicking = alcance !== 'st';
    const semanas = p.semanas ?? SEMANAS_POR_DEFECTO;
    const diasPicking = p.dias ?? DIAS_PICKING_POR_DEFECTO;
    const fechas = ventanaFechas(hoy, semanas * 7);
    const fechasPicking = ventanaFechas(hoy, diasPicking);
    // Todas las capacidades se piden de hoy en adelante
    const desdeHoy = isoToRipleyDate(hoy);
    const todas = conSt ? c.grupos.flatMap((g) => g.tiendas.map((t) => ({ t, grupo: g.nombre }))) : [];
    const pickings = conPicking ? TABLAS_PICKING.flatMap((tabla) => (c[tabla] ?? []).map((t) => ({ tabla, t }))) : [];
    const vinculos = conSt ? vinculosDeLeadtime(c) : [];
    const [mallas, guardados, teoricas] = await Promise.all([
      conSt ? this.mallasPorGrupo(pais, c) : null,
      this.datos.cargarIds(pais),
      Promise.all(vinculos.map((v) => this.fechasDeLeadtime(pais, v.id, venta))),
    ]);
    const teoricasDe = new Map(vinculos.flatMap((v, i) => v.grupos.map((g) => [g, teoricas[i]] as const)));
    this.logger.log(
      `Reporte ST de ${pais} (${alcance}): ${todas.length} tienda(s) en ${semanas} semana(s) y ${pickings.length} picking(s) en ${diasPicking} día(s), desde ${hoy}`,
    );

    // Las fallas de la parte que no se actualiza se quedan
    const esDePicking = (f: { agenda: string }) => f.agenda === 'pickingRt' || f.agenda === 'pickingDt';
    const fallidas: ReporteSt['cobertura']['fallidas'] =
      alcance === 'todo'
        ? []
        : (anterior?.cobertura.fallidas ?? []).filter((f) => f.agenda !== 'ids' && esDePicking(f) === conSt);
    teoricas.forEach(({ error }, i) => {
      if (!error) return;
      const de = vinculos.length > 1 ? `${vinculos[i].grupos.join(', ')}: ` : '';
      fallidas.push({ codigo: '—', agenda: 'leadtime', error: `${de}${error}` });
    });
    let caida = false;
    const nuevos: FilaIdsSt[] = [];
    let idsGuardados = 0;
    let idsConsultados = 0;
    const NO_CONSULTADA = 'No se consultó: la API corporativa dejó de responder.';

    /** Los ids de una cosa: guardados, de la configuración de antes, o consultados ahora (y se guardan) */
    const idsDe = async <T>(
      firma: string,
      tipo: FilaIdsSt['tipo'],
      consultar: () => Promise<T>,
    ): Promise<{ ids: T; consultado: boolean }> => {
      const g = guardados.get(firma)?.ids ?? p.semillas?.get(firma);
      if (g) return { ids: g as T, consultado: false };
      const ids = await consultar();
      nuevos.push({ firma, tipo, ids, consultadoEn: new Date().toISOString() });
      return { ids, consultado: true };
    };
    const real = this.simulador(pais, c.simulacion, idsDe);

    /** Anota en `peticiones` lo que se le pidió a Ripley por una tienda */
    const anotador =
      (
        peticiones: PeticionSt[],
        orden: (tipo: PeticionSt['tipo']) => number,
        grupo: string,
        codigo: string,
        tienda: string,
      ) =>
      (
        tipo: PeticionSt['tipo'],
        pedido: PeticionSt['pedido'],
        inicio: number | null,
        estado: PeticionSt['estado'],
        mensaje: string | null,
        ids: 'guardados' | 'consultados' | null = null,
      ) =>
        peticiones.push({
          orden: orden(tipo),
          grupo,
          codigo,
          tienda,
          tipo,
          pedido,
          estado,
          mensaje,
          meta: inicio === null ? null : { inicio: new Date(inicio).toISOString(), ms: Date.now() - inicio, ids },
        });
    type Anotar = ReturnType<typeof anotador>;

    /** Lo que salió de leer una agenda: sus ids y sus días, o por qué no */
    type Leida = { ids: IdsAgendaSt | null; dias: CapacityByDay[] | string };

    /**
     * Una agenda: sus ids (guardados o, la primera vez, buscados por su nombre)
     * y sus capacidades desde hoy. Queda anotada como petición.
     */
    const leer = async (
      anotar: Anotar,
      rango: string[],
      codigo: string,
      tabla: TablaSt,
      pedido: PeticionSt['pedido'],
      firma: string,
      tipoIds: 'recepcion' | 'transferencia' | 'picking',
      buscar: () => Promise<IdsAgendaSt>,
      capacidades: (ids: IdsAgendaSt) => Promise<{ capacityByDayArray?: CapacityByDay[] } | null>,
    ): Promise<Leida> => {
      if (caida) {
        anotar(tabla, pedido, null, 'omitida', NO_CONSULTADA);
        return { ids: null, dias: NO_CONSULTADA };
      }
      const inicio = Date.now();
      let ids: IdsAgendaSt;
      let deDonde: 'guardados' | 'consultados';
      try {
        const r = await idsDe(firma, tipoIds, buscar);
        ids = r.ids;
        deDonde = r.consultado ? 'consultados' : 'guardados';
        if (r.consultado) idsConsultados++;
        else idsGuardados++;
      } catch (e) {
        const mensaje = (e as Error).message;
        if (NO_RESPONDE.test(mensaje)) caida = true;
        anotar(tabla, pedido, inicio, 'error', mensaje, 'consultados');
        return { ids: null, dias: mensaje };
      }
      try {
        const dias = (await capacidades(ids))?.capacityByDayArray ?? [];
        const porDia = porFecha(dias);
        const enRango = rango.filter((f) => porDia.has(f)).length;
        anotar(
          tabla,
          { ...pedido, agenda: ids.nombre, servicio: ids.servicio ?? pedido.servicio ?? null },
          inicio,
          enRango ? 'ok' : 'sin_datos',
          enRango
            ? `${enRango} ${enRango === 1 ? 'día' : 'días'} con capacidad`
            : 'Ripley no tiene días de esta agenda en el rango del reporte.',
          deDonde,
        );
        return { ids, dias };
      } catch (e) {
        if (e instanceof RipleyApiError && e.esNoEncontrado) {
          anotar(tabla, pedido, inicio, 'sin_datos', 'La agenda no tiene capacidad creada en esas fechas.', deDonde);
          return { ids, dias: [] };
        }
        const mensaje = (e as Error).message;
        if (NO_RESPONDE.test(mensaje)) caida = true;
        this.logger.warn(`Reporte ST — ${tabla} de ${codigo}: ${mensaje}`);
        anotar(tabla, pedido, inicio, 'error', mensaje, deDonde);
        return { ids, dias: mensaje };
      }
    };
    const diasDe = (l: Leida | null) => (!l || typeof l.dias === 'string' ? [] : l.dias);

    const porTienda = new Map<string, TiendaReporte>();
    let hechas = 0;
    let parar = false;

    // ───── Las tiendas del ST: recepción, transferencia y simulación ─────
    await enLotes(
      todas.map((x, indice) => ({ ...x, indice })),
      TIENDAS_A_LA_VEZ,
      async ({ t, grupo, indice }) => {
        if (parar) return;
        const peticiones: PeticionSt[] = [];
        const anotar = anotador(
          peticiones,
          (tipo) => indice * ORDEN_TIPOS.length + ORDEN_TIPOS.indexOf(tipo) + 1,
          grupo,
          t.codigo,
          t.nombre,
        );

        // La transferencia es opcional: sin agenda no se lee (null)
        const [rec, tra] = await Promise.all([
          leer(
            anotar,
            fechas,
            t.codigo,
            'recepcion',
            { codigo: t.codigo, servicio: 'ST', agenda: t.agendaRecepcion },
            firmaRecepcion(t),
            'recepcion',
            () => this.agendaDeRecepcion(pais, t),
            (ids) => this.catalogos.capacidadesDeRecepcion(ids.capacityId, pais, desdeHoy),
          ),
          t.agendaTransferencia
            ? leer(
                anotar,
                fechas,
                t.codigo,
                'transferencia',
                { origen: t.origen, destino: t.codigo, agenda: t.agendaTransferencia },
                firmaTransferencia(t),
                'transferencia',
                () => this.agendaDeTransferencia(pais, t),
                (ids) => this.catalogos.capacidadesDeTransferencia(ids.capacityId, pais, desdeHoy),
              )
            : null,
        ]);
        if (typeof rec.dias === 'string') fallidas.push({ codigo: t.codigo, agenda: 'recepcion', error: rec.dias });
        if (tra && typeof tra.dias === 'string')
          fallidas.push({ codigo: t.codigo, agenda: 'transferencia', error: tra.dias });

        const m = mallas!.deGrupo(grupo);
        const teoricasGrupo = teoricasDe.get(grupo) ?? SIN_TEORICAS;
        const mallaTienda = m.valle.get(t.codigo) ?? null;
        const { mallaEn, mallaDeRecepcion, candidatas } = mallasDeTienda(
          pais,
          t.codigo,
          mallaTienda,
          m.eventos,
          'auto',
        );
        const cruce = cruzarAgendas(
          fechas,
          mallaEn,
          candidatas,
          porFecha(diasDe(rec)),
          porFecha(diasDe(tra)),
          mallaDeRecepcion,
        );

        const teorica = fechaTeorica(
          t.codigo,
          teoricasGrupo.porCodigo.get(t.codigo),
          m,
          c.bloqueos,
          teoricasGrupo.error,
        );
        const sim = c.simulacion;
        const pedidoSim = {
          almacen: sim?.almacen ?? null,
          sku: sim?.sku ?? null,
          metodo: sim?.metodo ?? null,
          servicio: sim?.servicio ?? null,
          canal: sim?.canal ?? null,
          region: t.region || null,
          provincia: t.provincia || null,
          distrito: t.distrito || null,
        };
        const inicioSim = Date.now();
        const r = caida
          ? { fecha: null, agenda: null, error: NO_CONSULTADA, pendiente: true, sinFecha: false, ids: undefined }
          : await real(t);
        if (r.error && !r.pendiente) fallidas.push({ codigo: t.codigo, agenda: 'simulacion', error: r.error });
        anotar(
          'simulacion',
          pedidoSim,
          r.pendiente ? null : inicioSim,
          r.pendiente ? 'omitida' : r.fecha ? 'ok' : r.sinFecha ? 'sin_datos' : 'error',
          r.fecha ? `Fecha ${r.fecha}${r.agenda ? ` · ${r.agenda}` : ''}` : r.error,
          r.ids ?? null,
        );

        const agendaTra = tra?.ids ?? null;
        porTienda.set(t.codigo, {
          codigo: t.codigo,
          nombre: t.nombre,
          malla: mallaTienda,
          eventos: eventosDe(t.codigo, m.eventos),
          origen: agendaTra?.origen ?? { code: t.origen, nombre: t.origen },
          destino: agendaTra?.destino ?? { code: t.codigo, nombre: t.nombre },
          recepcion: {
            nombre: rec.ids?.nombre ?? t.agendaRecepcion,
            servicio: rec.ids?.servicio ?? null,
            dias: cruce.recepcion,
            ...(typeof rec.dias === 'string' ? { error: rec.dias } : {}),
          },
          transferencia: {
            nombre: agendaTra?.nombre ?? t.agendaTransferencia,
            servicio: agendaTra?.servicio ?? null,
            dias: cruce.transferencia,
            ...(tra && typeof tra.dias === 'string' ? { error: tra.dias } : {}),
          },
          fechas: {
            ...teorica,
            despachoReal: r.fecha,
            agendaReal: r.agenda,
            difReal: teorica.despachoTeorico && r.fecha ? diasEntre(teorica.despachoTeorico, r.fecha) : null,
            ltDias: r.fecha ? diasEntre(hoy, r.fecha) : null,
            avisoReal: r.error,
          },
        });
        hechas++;
        if (p.avance && !(await p.avance({ hechas, codigo: t.codigo, grupo, peticiones }))) parar = true;
      },
    );

    // ───── Los pickings RT y DT: van aparte, con sus tiendas ─────
    const porPicking = new Map<string, AgendaReporte<DiaSt>>();
    await enLotes(
      pickings.map((x, j) => ({ ...x, j })),
      TIENDAS_A_LA_VEZ,
      async ({ tabla, t, j }) => {
        if (parar) return;
        const peticiones: PeticionSt[] = [];
        const servicio = SERVICIO_PICKING[tabla];
        const anotar = anotador(
          peticiones,
          () => todas.length * ORDEN_TIPOS.length + j + 1,
          t.grupo || NOMBRE_PICKING[tabla],
          t.codigo,
          t.nombre,
        );
        const l = await leer(
          anotar,
          fechasPicking,
          t.codigo,
          tabla,
          { codigo: t.codigo, servicio, agenda: t.agenda },
          firmaPicking(t.codigo, servicio, t.agenda),
          'picking',
          () => this.agendaDePicking(pais, t.codigo, servicio, t.agenda),
          (ids) => this.catalogos.capacidadesDePicking(ids.scheduleId, pais, desdeHoy),
        );
        if (typeof l.dias === 'string') fallidas.push({ codigo: t.codigo, agenda: tabla, error: l.dias });
        const porDia = porFecha(diasDe(l));
        porPicking.set(`${tabla}|${t.codigo}`, {
          nombre: l.ids?.nombre ?? t.agenda,
          servicio: l.ids?.servicio ?? servicio,
          dias: fechasPicking.map((f) => porDia.get(f) ?? null),
          ...(typeof l.dias === 'string' ? { error: l.dias } : {}),
        });
        hechas++;
        if (p.avance && !(await p.avance({ hechas, codigo: t.codigo, grupo: NOMBRE_PICKING[tabla], peticiones })))
          parar = true;
      },
    );

    const sinGuardar = await this.datos.guardarIds(pais, nuevos);
    if (sinGuardar) fallidas.push({ codigo: '—', agenda: 'ids', error: sinGuardar });

    const totales = (tiendas: TiendaReporte[]) => ({
      recepcion: totalizar(
        fechas,
        tiendas.map((t) => t.recepcion.dias),
      ),
      transferencia: totalizar(
        fechas,
        tiendas.map((t) => t.transferencia.dias),
      ),
    });
    const grupos = c.grupos.map((g) => {
      const tiendas = g.tiendas.map((t) => porTienda.get(t.codigo)).filter((t): t is TiendaReporte => !!t);
      return { nombre: g.nombre, tiendas, totales: totales(tiendas) };
    });
    /** Un picking por grupos, en el orden en que aparecen en su lista */
    const seccion = (tabla: TablaPickingSt): PickingReporteSt => {
      const porGrupo = new Map<string, PickingReporteSt['grupos'][number]['tiendas']>();
      for (const t of c[tabla] ?? []) {
        const agenda = porPicking.get(`${tabla}|${t.codigo}`);
        if (!agenda) continue;
        const g = t.grupo || 'Sin grupo';
        if (!porGrupo.has(g)) porGrupo.set(g, []);
        porGrupo.get(g)!.push({ codigo: t.codigo, nombre: t.nombre, agenda });
      }
      const gs = [...porGrupo].map(([nombre, tiendas]) => ({
        nombre,
        tiendas,
        totales: totalizar(
          fechasPicking,
          tiendas.map((t) => t.agenda.dias),
        ),
      }));
      return {
        grupos: gs,
        totales: totalizar(
          fechasPicking,
          gs.flatMap((g) => g.tiendas.map((t) => t.agenda.dias)),
        ),
      };
    };
    const generado = new Date().toISOString();
    // La parte que no se actualiza sale tal cual del reporte guardado
    const st =
      conSt || !anterior
        ? {
            parametros: { pais, hoy, semanas, fechas, generado, venta, horaCorte: c.horaCorte ?? null },
            malla: mallas!.info,
            grupos,
            totales: totales(grupos.flatMap((g) => g.tiendas)),
            tiendas: todas.length,
          }
        : {
            parametros: anterior.parametros,
            malla: anterior.malla,
            grupos: anterior.grupos,
            totales: anterior.totales,
            tiendas: anterior.cobertura.tiendas,
          };
    const picking: PickingsSt | null = conPicking
      ? {
          hoy,
          dias: diasPicking,
          fechas: fechasPicking,
          generado,
          pickingRt: seccion('pickingRt'),
          pickingDt: seccion('pickingDt'),
        }
      : anterior?.picking && 'fechas' in anterior.picking
        ? anterior.picking
        : null;
    return {
      parametros: st.parametros,
      generado,
      usuarioEmail: p.usuarioEmail ?? null,
      actualizacionId: p.actualizacionId ?? null,
      malla: st.malla,
      grupos: st.grupos,
      totales: st.totales,
      picking,
      cobertura: { tiendas: st.tiendas, fallidas, caida, idsGuardados, idsConsultados },
    };
  }

  // ───────── Los ids, la primera vez ─────────

  private async agendaDeRecepcion(pais: string, t: TiendaCfgSt): Promise<IdsAgendaSt> {
    const agendas = await this.recepciones.listarAgendasPorOficina(t.codigo, pais);
    const a = elegir(agendas, t.agendaRecepcion, 'ST');
    if (!a)
      throw new Error(
        `La oficina ${t.codigo} no tiene la agenda de recepción "${t.agendaRecepcion}".${hayNombres(agendas.map((x) => x.nombre))}`,
      );
    if (!a.capacityId) throw new Error(`La agenda de recepción "${a.nombre}" no tiene capacidad creada en Ripley.`);
    return { scheduleId: a.scheduleId, capacityId: a.capacityId, nombre: a.nombre, servicio: a.typeOfService ?? null };
  }

  /**
   * Una agenda de picking de la tienda por su nombre y su servicio: en Ripley
   * la de RT y la de DT suelen llamarse igual (el nombre de la tienda).
   */
  private async agendaDePicking(
    pais: string,
    codigo: string,
    servicio: 'RT' | 'DT',
    nombre: string,
  ): Promise<IdsAgendaSt> {
    const agendas = (await this.pickings.listarAgendasPorOficina(codigo, pais)).filter(
      (x) => (x.typeOfService ?? '').toUpperCase() === servicio,
    );
    const a = elegir(agendas, nombre, servicio);
    if (!a)
      throw new Error(
        `El almacén ${codigo} no tiene la agenda de picking ${servicio} "${nombre}".${hayNombres(agendas.map((x) => x.nombre))}`,
      );
    return {
      scheduleId: a.scheduleId,
      capacityId: a.scheduleId,
      nombre: a.nombre,
      servicio: a.typeOfService ?? servicio,
    };
  }

  private async agendaDeTransferencia(pais: string, t: TiendaCfgSt): Promise<IdsAgendaSt> {
    const agendas = await this.transferencias.listarAgendas({ origen: t.origen, destinos: [t.codigo] }, pais);
    const a = agendas.find((x) => plano(x.nombre) === plano(t.agendaTransferencia));
    if (!a)
      throw new Error(
        `No hay agenda de transferencia "${t.agendaTransferencia}" de ${t.origen} a ${t.codigo}.${hayNombres(agendas.map((x) => x.nombre))}`,
      );
    if (!a.capacityId) throw new Error(`La agenda de transferencia "${a.nombre}" no tiene capacidad creada en Ripley.`);
    return {
      scheduleId: a.scheduleId,
      capacityId: a.capacityId,
      nombre: a.nombre,
      servicio: a.typeOfService ?? null,
      origen: a.origen ? { code: a.origen.code ?? null, nombre: a.origen.nombre } : null,
      destino: a.destino ? { code: a.destino.code ?? null, nombre: a.destino.nombre } : null,
    };
  }

  /**
   * La fecha real de cada tienda: el simulador, retiro en tienda desde el
   * almacén. La región se pide una vez por actualización; el producto, una.
   */
  private simulador(
    pais: string,
    sim: SimulacionCfgSt | null,
    idsDe: <T>(
      firma: string,
      tipo: FilaIdsSt['tipo'],
      consultar: () => Promise<T>,
    ) => Promise<{ ids: T; consultado: boolean }>,
  ) {
    const regiones = new Map<string, Promise<RegionDetalle>>();
    const region = (id: string) => {
      if (!regiones.has(id)) {
        const pedida = this.simulacion.regionDetalle(id, pais);
        pedida.catch(() => regiones.delete(id));
        regiones.set(id, pedida);
      }
      return regiones.get(id)!;
    };
    let lista: Promise<Array<{ id: string; nombre: string }>> | null = null;
    let productos: ReturnType<SimulacionService['resolverProductos']> | null = null;
    let almacen: Promise<{ id: string; code: string }> | null = null;
    type Real = {
      fecha: string | null;
      agenda: string | null;
      error: string | null;
      /** No se simuló: falta configurarla */
      pendiente?: boolean;
      /** Respondió, pero sin fecha para el servicio */
      sinFecha?: boolean;
      ids?: 'guardados' | 'consultados';
    };

    return async (t: TiendaCfgSt): Promise<Real> => {
      if (!sim)
        return { fecha: null, agenda: null, error: 'Falta configurar la simulación (almacén y SKU).', pendiente: true };
      if (!t.distrito || (!t.region && !esCodigoDistrito(t.distrito)))
        return {
          fecha: null,
          agenda: null,
          error: 'Falta la región y la comuna (o distrito) de la tienda.',
          pendiente: true,
        };
      try {
        const { ids, consultado } = await idsDe<IdsSimulacionSt>(
          firmaSimulacion(t, sim.almacen),
          'simulacion',
          async () => {
            lista ??= this.simulacion.listarRegiones(pais);
            const { r, comuna } = esCodigoDistrito(t.distrito)
              ? await this.porCodigoDeDistrito(await lista, t.distrito, region)
              : await (async () => {
                  const r = (await lista!).find((x) => plano(x.nombre) === plano(t.region));
                  if (!r) throw new Error(`No hay ninguna región "${t.region}" en Ripley.`);
                  return { r, comuna: comunaDe(await region(r.id), t.distrito, t.provincia) };
                })();
            almacen ??= this.catalogos.oficinaExacta(sim.almacen, pais, 'almacen').then((o) => {
              if (!o) throw new Error(`No existe el almacén ${sim.almacen}.`);
              return { id: o.id, code: o.code };
            });
            const [oficina, alm] = await Promise.all([this.catalogos.oficinaExacta(t.codigo, pais, 'opl'), almacen]);
            if (!oficina) throw new Error(`No se encontró la oficina ${t.codigo} en Ripley.`);
            return {
              regionId: r.id,
              region: r.nombre,
              comunaId: comuna.id,
              comuna: comuna.name,
              oficina: { id: oficina.id, code: oficina.code },
              almacen: alm,
            };
          },
        );
        productos ??= this.simulacion.resolverProductos([{ sku: Number(sim.sku), quantity: 1 }], pais);
        productos.catch(() => (productos = null));
        const detalle = await region(ids.regionId);
        const comuna = comunaDe(detalle, ids.comuna, '', ids.comunaId);
        const respuesta = await this.simulacion.simularResuelto({
          pais,
          region: detalle,
          comuna,
          almacen: ids.almacen,
          courier: ids.oficina,
          productos: await productos,
          deliveryMethod: sim.metodo,
          typeOfServiceCode: sim.servicio,
          channelSales: sim.canal,
        });
        const resultado = respuesta.resultados.find(
          (x) => (x.typeOfService ?? '').toUpperCase() === sim.servicio.toUpperCase(),
        );
        const fecha =
          (resultado?.opciones ?? [])
            .map((o) => o.fechaEntrega?.slice(0, 10))
            .filter((f): f is string => !!f)
            .sort()[0] ?? null;
        const deDonde = consultado ? 'consultados' : 'guardados';
        if (fecha) return { fecha, agenda: resultado?.agenda ?? null, error: null, ids: deDonde };
        const motivo = [
          ...respuesta.errores.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))),
          respuesta.mensaje,
        ]
          .filter(Boolean)
          .join(' · ');
        return {
          fecha: null,
          agenda: resultado?.agenda ?? null,
          error: motivo || `El simulador no devolvió fecha para ${sim.servicio}.`,
          sinFecha: true,
          ids: deDonde,
        };
      } catch (e) {
        return { fecha: null, agenda: null, error: (e as Error).message };
      }
    };
  }

  /**
   * Un distrito por su código (el IDENTIFIER del Excel, "08314"): se busca en
   * las regiones, primero en la que empieza igual. Es una vez por tienda: luego
   * sus ids quedan guardados.
   */
  private async porCodigoDeDistrito(
    regiones: Array<{ id: string; nombre: string; code?: string }>,
    codigo: string,
    region: (id: string) => Promise<RegionDetalle>,
  ) {
    const prefijo = String(Number(codigo.slice(0, codigo.length - 3)));
    const orden = [...regiones].sort(
      (a, b) => Number(String(Number(b.code)) === prefijo) - Number(String(Number(a.code)) === prefijo),
    );
    for (const r of orden) {
      const detalle = await region(r.id);
      const hallada = comunasDeRegion(detalle).find(
        ({ comuna: c }) => c.identifier === codigo || c.code === codigo || c.code === String(Number(codigo)),
      );
      if (hallada) return { r, comuna: hallada.comuna };
    }
    throw new Error(`No hay ninguna comuna o distrito con el código ${codigo} en Ripley.`);
  }

  // ───────── Lead time: la malla y la fecha teórica ─────────

  /** Las fechas de Lead time de todos los códigos para una venta de hoy */
  private async fechasDeLeadtime(
    pais: string,
    grupoId: string | null,
    hoy: string,
  ): Promise<{ porCodigo: Map<string, FechasDeCodigo>; error: string | null }> {
    try {
      const grupo = await this.gruposLeadtime.grupoDeMatrices(pais, grupoId ?? undefined);
      if (!grupo)
        return {
          porCodigo: new Map(),
          error: `No hay ningún grupo de matrices en ${pais}: créalo en Lead time y vincúlalo en la configuración del Reporte ST.`,
        };
      const r = await this.gruposLeadtime.calcular(grupo.id, hoy);
      return { porCodigo: new Map(r.filas.map((f) => [f.codigo, f])), error: null };
    } catch (e) {
      return { porCodigo: new Map(), error: `No se pudo calcular el Lead time: ${(e as Error).message}` };
    }
  }

  /** Las mallas de cada grupo de tiendas: la suya o, si no tiene, la general. Cada una se lee una vez */
  async mallasPorGrupo(pais: string, c: Pick<ConfiguracionSt, 'grupoLeadtimeId' | 'grupos'>): Promise<MallasPorGrupo> {
    const vinculos = vinculosDeLeadtime(c);
    const todas = await Promise.all(vinculos.map((v) => this.mallasDelPais(pais, v.id)));
    const porGrupo = new Map(vinculos.flatMap((v, i) => v.grupos.map((g) => [g, todas[i]] as const)));
    return { vinculos, todas, deGrupo: (g) => porGrupo.get(g) ?? todas[0], info: unirInfoMallas(vinculos, todas) };
  }

  /**
   * La base vigente del grupo vinculado y sus eventos con su vigencia por tienda.
   * Sin grupo vinculado se usa el primero de matrices del país, y se dice.
   */
  async mallasDelPais(pais: string, grupoId: string | null): Promise<MallasDelPais> {
    const aMalla = (m: Map<string, Parameters<typeof mallaDeTienda>[0]>) =>
      new Map([...m].map(([cod, t]) => [cod, mallaDeTienda(t)]));
    const base = nombreBase(pais);
    let grupo: Awaited<ReturnType<GruposLeadtimeService['grupoDeMatrices']>> = null;
    try {
      grupo = await this.gruposLeadtime.grupoDeMatrices(pais, grupoId ?? undefined);
    } catch (e) {
      return {
        valle: new Map(),
        eventos: [],
        info: { cargada: false, base, grupo: null, eventos: [], aviso: (e as Error).message },
      };
    }
    if (!grupo)
      return {
        valle: new Map(),
        eventos: [],
        info: {
          cargada: false,
          base,
          grupo: null,
          eventos: [],
          aviso: `No hay ningún grupo de matrices en ${pais}: créalo en Lead time y vincúlalo en la configuración. El reporte sale sin unir transferencia y recepción.`,
        },
      };
    const delGrupo = { id: grupo.id, nombre: grupo.nombre };
    const sinVincular = grupoId
      ? undefined
      : `Sin grupo de Lead time vinculado: se usa "${grupo.nombre}". Vincúlalo en la configuración.`;
    let eventos: EventoVigente[] = [];
    try {
      eventos = (await this.matrices.eventosConVigencia(grupo)).map((e) => ({
        nombre: e.nombre,
        cargadaEn: e.cargadoEn,
        porCodigo: aMalla(e.porCodigo),
        vigencias: e.vigencias,
      }));
    } catch (e) {
      this.logger.warn(`Reporte ST sin las mallas de eventos de ${pais}: ${(e as Error).message}`);
    }
    const listaEventos = eventos.map((e) => ({ nombre: e.nombre, cargadaEn: e.cargadaEn, tiendas: e.porCodigo.size }));
    try {
      const vigente = await this.matrices.baseVigente(grupo);
      if (!vigente)
        return {
          valle: new Map(),
          eventos,
          info: {
            cargada: false,
            base,
            grupo: delGrupo,
            eventos: listaEventos,
            aviso: `El grupo "${grupo.nombre}" no tiene matriz ${base} cargada: el reporte sale sin unir transferencia y recepción${eventos.length ? ', salvo los días de un evento' : ''}.`,
          },
        };
      return {
        valle: aMalla(vigente.porCodigo),
        eventos,
        info: {
          cargada: true,
          base,
          grupo: delGrupo,
          archivo: vigente.cabecera.archivo,
          cargadaEn: vigente.cabecera.cargadoEn,
          eventos: listaEventos,
          ...(sinVincular ? { aviso: sinVincular } : {}),
        },
      };
    } catch (e) {
      return {
        valle: new Map(),
        eventos,
        info: { cargada: false, base, grupo: delGrupo, eventos: listaEventos, aviso: (e as Error).message },
      };
    }
  }
}

/**
 * Lo que se dice de las mallas en el reporte. Con una sola, lo suyo tal cual;
 * con varias, cada una con sus grupos de tiendas, los eventos de todas y los
 * avisos diciendo de quién es cada uno.
 */
export function unirInfoMallas(vinculos: VinculoLeadtime[], mallas: Pick<MallasDelPais, 'info'>[]): InfoMallaSt {
  if (mallas.length === 1) return mallas[0].info;
  const infos = mallas.map((m) => m.info);
  const grupos = new Map<string, { id: string; nombre: string; de: string[] }>();
  const eventos = new Map<string, InfoMallaSt['eventos'][number]>();
  infos.forEach((info, i) => {
    if (info.grupo) {
      const g = grupos.get(info.grupo.id) ?? { ...info.grupo, de: [] };
      g.de.push(...vinculos[i].grupos);
      grupos.set(g.id, g);
    }
    for (const e of info.eventos) {
      const otro = eventos.get(e.nombre);
      eventos.set(
        e.nombre,
        otro
          ? {
              nombre: e.nombre,
              cargadaEn: e.cargadaEn > otro.cargadaEn ? e.cargadaEn : otro.cargadaEn,
              tiendas: e.tiendas + otro.tiendas,
            }
          : e,
      );
    }
  });
  const avisos = infos.flatMap((info, i) => (info.aviso ? [`${vinculos[i].grupos.join(', ')}: ${info.aviso}`] : []));
  return {
    cargada: infos.every((i) => i.cargada),
    base: infos[0].base,
    grupo: infos.find((i) => i.grupo)?.grupo ?? null,
    ...(grupos.size > 1 ? { grupos: [...grupos.values()] } : {}),
    eventos: [...eventos.values()],
    ...(avisos.length ? { aviso: avisos.join(' ') } : {}),
  };
}

/**
 * La agenda de ese nombre. Si hay varias que se llaman igual (en Ripley la ST
 * y la SE, o la RT y la DT, llevan el nombre de la tienda), la de ese servicio.
 */
function elegir<A extends { nombre: string; typeOfService?: string | null }>(
  agendas: A[],
  nombre: string,
  servicio: string,
): A | undefined {
  const mismas = agendas.filter((x) => plano(x.nombre) === plano(nombre));
  return mismas.length > 1
    ? (mismas.find((x) => (x.typeOfService ?? '').toUpperCase() === servicio) ?? mismas[0])
    : mismas[0];
}

/** Los nombres que sí hay, para decirlos en el error (como mucho seis) */
const hayNombres = (nombres: string[]) =>
  nombres.length ? ` Hay: ${nombres.slice(0, 6).join(', ')}${nombres.length > 6 ? '…' : ''}.` : ' No tiene ninguna.';

/**
 * Un distrito (o la comuna, en Chile) de la región por su nombre o su id,
 * desempatando con la provincia si la hay. Chile no tiene provincias: la que
 * venga escrita no se tiene en cuenta.
 */
function comunaDe(region: RegionDetalle, nombre: string, provincia: string, id?: string): Comuna {
  const todas = comunasDeRegion(region);
  const conProvincia = todas.some((x) => x.provincia);
  const deLaProvincia =
    provincia && conProvincia ? todas.filter((x) => x.provincia && plano(x.provincia) === plano(provincia)) : todas;
  if (provincia && conProvincia && !deLaProvincia.length)
    throw new Error(`No hay ninguna provincia "${provincia}" en ${region.name}.`);
  const comunas = deLaProvincia
    .map((x) => x.comuna)
    .filter((c) => (id ? c.id === id : plano(c.name) === plano(nombre)));
  const que = conProvincia ? 'distrito' : 'comuna';
  if (!comunas.length)
    throw new Error(
      `No hay ${conProvincia ? 'ningún' : 'ninguna'} ${que} "${nombre}" en ${region.name}${provincia && conProvincia ? `, ${provincia}` : ''}.`,
    );
  if (comunas.length > 1)
    throw new Error(
      `Hay ${comunas.length} ${que}s "${nombre}" en ${region.name}${conProvincia ? ': indica la provincia' : ''}.`,
    );
  return comunas[0];
}

/**
 * La fecha teórica: la de Lead time para una venta de hoy. Si su recepción cae
 * en un inventario o un feriado de la tienda, se corre al siguiente día que la
 * tienda recepciona, y el despacho con ella.
 */
export function fechaTeorica(
  codigo: string,
  lt: FechasDeCodigo | undefined,
  mallas: Pick<MallasDelPais, 'valle' | 'eventos' | 'info'>,
  bloqueos: BloqueoSt[],
  errorLeadtime: string | null,
): Omit<FechasTienda, 'despachoReal' | 'agendaReal' | 'difReal' | 'ltDias' | 'avisoReal'> {
  const vacia = (aviso: string) => ({
    malla: null,
    transferencia: null,
    recepcionTeorica: null,
    ajuste: null,
    despachoTeorico: null,
    avisoTeorica: aviso,
  });
  if (errorLeadtime) return vacia(errorLeadtime);
  if (!lt)
    return vacia(
      `La tienda no está en las matrices de Lead time${mallas.info.grupo ? ` ("${mallas.info.grupo.nombre}")` : ''}.`,
    );
  if (lt.error || !lt.recepcion || !lt.despacho)
    return { ...vacia(lt.error ?? 'Lead time no dio fecha para hoy.'), malla: lt.usada ?? null };
  const malla =
    lt.usada === mallas.info.base
      ? mallas.valle.get(codigo)
      : mallas.eventos.find((e) => e.nombre === lt.usada)?.porCodigo.get(codigo);
  const corrida = aplicarBloqueos(
    lt.recepcion,
    malla ? diasDeRecepcion(malla) : [],
    bloqueos.filter((b) => b.codigo === codigo),
  );
  return {
    malla: lt.usada ?? null,
    transferencia: lt.transferencia ?? null,
    recepcionTeorica: corrida.fecha,
    ajuste: corrida.ajuste,
    despachoTeorico: sumarDias(corrida.fecha, diasEntre(lt.recepcion, lt.despacho)),
    avisoTeorica: null,
  };
}

/** Los eventos de una tienda que tienen vigencia en ella */
function eventosDe(codigo: string, eventos: EventoVigente[]): EventoDeTienda[] {
  return eventos
    .filter((e) => e.porCodigo.has(codigo) && e.vigencias.has(codigo))
    .map((e) => ({ nombre: e.nombre, desde: e.vigencias.get(codigo)!.desde, hasta: e.vigencias.get(codigo)!.hasta }))
    .sort((a, b) => a.desde.localeCompare(b.desde));
}

/**
 * Qué malla toca a una tienda cada día, y entre cuáles se busca qué
 * transferencia alimenta una recepción. La vigencia de un evento es de
 * RECEPCIÓN: una transferencia va con el evento si su recepción según el evento
 * cae dentro de la vigencia.
 */
export function mallasDeTienda(
  pais: string,
  codigo: string,
  valle: MallaDeTienda | null,
  eventos: EventoVigente[],
  modo: ModoMalla,
) {
  const deValle: MallaUsada | null = valle ? { nombre: nombreBase(pais), tienda: valle } : null;
  const suyos = eventos.filter((e) => e.porCodigo.has(codigo));
  const usada = (e: EventoVigente): MallaUsada => ({ nombre: e.nombre, tienda: e.porCodigo.get(codigo)! });
  const forzado = (): MallaUsada | null => {
    if (modo === 'valle') return deValle;
    const e = suyos.find((x) => x.nombre === modo);
    return e ? usada(e) : deValle;
  };
  const mallaDeTransferencia: MallaEn = (fecha) => {
    if (modo !== 'auto') return forzado();
    const delEvento = suyos.find((e) => {
      const v = e.vigencias.get(codigo);
      const recibe = v ? recepcionSegun(fecha, e.porCodigo.get(codigo)!) : null;
      return recibe !== null && v !== undefined && dentroDe(recibe, v);
    });
    return delEvento ? usada(delEvento) : deValle;
  };
  const mallaDeRecepcion: MallaEn = (fecha) => {
    if (modo !== 'auto') return forzado();
    const delEvento = suyos.find((e) => {
      const v = e.vigencias.get(codigo);
      return v ? dentroDe(fecha, v) : false;
    });
    return delEvento ? usada(delEvento) : deValle;
  };
  return {
    mallaEn: mallaDeTransferencia,
    mallaDeRecepcion,
    candidatas: [...(deValle ? [deValle] : []), ...suyos.map(usada)],
  };
}
