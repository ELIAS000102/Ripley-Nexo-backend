import { Injectable, Logger } from '@nestjs/common';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import { RipleyApiError } from '../../ripley/ripley.errors.js';
import { isoToRipleyDate } from '../../ripley/utils/date.util.js';
import { diasEntre, hoyEnPais, sumarDias, ventanaFechas } from '../../nucleo/fechas.js';
import { enLotes } from '../../nucleo/lotes.util.js';
import { plano } from '../../nucleo/texto.js';
import { GruposLeadtimeService, type FechasDeCodigo } from '../../lead_time/grupos.service.js';
import { MatricesService } from '../../lead_time/matrices/matrices.service.js';
import { nombreBase, type VigenciaTienda } from '../../lead_time/versionado.service.js';
import { RecepcionService } from '../../agendas/recepcion/recepcion.service.js';
import { TransferenciaAgendasService } from '../../agendas/transferencia/transferencia-agendas.service.js';
import { SimulacionService } from '../../simulacion/simulacion.service.js';
import type { Comuna, RegionDetalle } from '../../simulacion/interfaces/simulacion.interface.js';
import { firmaRecepcion, firmaSimulacion, firmaTransferencia } from './configuracion-st.js';
import { DatosStService, type FilaIdsSt } from './datos-st.service.js';
import type {
  BloqueoSt,
  ConfiguracionSt,
  EventoDeTienda,
  FechasTienda,
  IdsAgendaSt,
  IdsSimulacionSt,
  InfoMallaSt,
  MallaDeTienda,
  ModoMalla,
  ReporteSt,
  SimulacionCfgSt,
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

/** Tiendas que se consultan a la vez: cada una son dos lecturas y una simulación */
export const TIENDAS_A_LA_VEZ = 3;

/**
 * Cuánto antes de hoy se leen las transferencias: la recepción de los primeros
 * días la alimenta una transferencia anterior (hasta siete días, más un "+N").
 */
const MARGEN_TRANSFERENCIAS = 40;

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

/** Lo que hace falta para generar: la configuración, sus semillas de ids y por dónde va */
export interface PedidoReporteSt {
  pais: string;
  configuracion: ConfiguracionSt;
  semillas?: Map<string, IdsAgendaSt>;
  usuarioEmail?: string | null;
  actualizacionId?: string | null;
  hoy?: string;
  /** Se llama al terminar cada tienda; si devuelve false, se deja de preguntar a Ripley */
  avance?: (hechas: number, codigo: string) => Promise<boolean> | boolean;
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
  ) {}

  async generar(p: PedidoReporteSt): Promise<ReporteSt> {
    const { pais, configuracion: c } = p;
    const hoy = p.hoy ?? hoyEnPais(pais);
    const fechas = ventanaFechas(hoy, c.semanas * 7);
    const todas = c.grupos.flatMap((g) =>
      g.tiendas.map((t) => ({ t, desde: t.recepcionDesde ?? g.recepcionDesde ?? 1 })),
    );
    const [mallas, guardados, teoricas] = await Promise.all([
      this.mallasDelPais(pais, c.grupoLeadtimeId),
      this.datos.cargarIds(pais),
      this.fechasDeLeadtime(pais, c.grupoLeadtimeId, hoy),
    ]);
    this.logger.log(`Reporte ST de ${pais}: ${todas.length} tienda(s), ${fechas[0]} a ${fechas.at(-1)}`);

    const fallidas: ReporteSt['cobertura']['fallidas'] = [];
    if (teoricas.error) fallidas.push({ codigo: '—', agenda: 'leadtime', error: teoricas.error });
    let caida = false;
    const nuevos: FilaIdsSt[] = [];
    let idsGuardados = 0;
    let idsConsultados = 0;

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
    const leer = async (
      que: string,
      fn: () => Promise<{ capacityByDayArray?: CapacityByDay[] } | null>,
    ): Promise<CapacityByDay[] | string> => {
      if (caida) return 'No se consultó: la API corporativa dejó de responder.';
      try {
        return (await fn())?.capacityByDayArray ?? [];
      } catch (e) {
        if (e instanceof RipleyApiError && e.esNoEncontrado) return [];
        const mensaje = (e as Error).message;
        if (NO_RESPONDE.test(mensaje)) caida = true;
        this.logger.warn(`Reporte ST — ${que}: ${mensaje}`);
        return mensaje;
      }
    };
    const real = this.simulador(pais, c.simulacion, idsDe);

    const porTienda = new Map<string, TiendaReporte>();
    let hechas = 0;
    let parar = false;
    await enLotes(todas, TIENDAS_A_LA_VEZ, async ({ t, desde }) => {
      if (parar) return;
      const resolver = async (
        firma: string,
        tipo: 'recepcion' | 'transferencia',
        fn: () => Promise<IdsAgendaSt>,
      ): Promise<IdsAgendaSt | string> => {
        if (caida) return 'No se consultó: la API corporativa dejó de responder.';
        try {
          const r = await idsDe(firma, tipo, fn);
          if (r.consultado) idsConsultados++;
          else idsGuardados++;
          return r.ids;
        } catch (e) {
          const mensaje = (e as Error).message;
          if (NO_RESPONDE.test(mensaje)) caida = true;
          return mensaje;
        }
      };
      const [idsRec, idsTra] = await Promise.all([
        resolver(firmaRecepcion(t), 'recepcion', () => this.agendaDeRecepcion(pais, t)),
        resolver(firmaTransferencia(t), 'transferencia', () => this.agendaDeTransferencia(pais, t)),
      ]);
      const [recepciones, transferencias] = await Promise.all([
        typeof idsRec === 'string'
          ? idsRec
          : leer(`recepción de ${t.codigo}`, () =>
              this.catalogos.capacidadesDeRecepcion(idsRec.capacityId, pais, isoToRipleyDate(hoy)),
            ),
        typeof idsTra === 'string'
          ? idsTra
          : leer(`transferencia de ${t.codigo}`, () =>
              this.catalogos.capacidadesDeTransferencia(
                idsTra.capacityId,
                pais,
                isoToRipleyDate(sumarDias(hoy, -MARGEN_TRANSFERENCIAS)),
              ),
            ),
      ]);
      if (typeof recepciones === 'string') fallidas.push({ codigo: t.codigo, agenda: 'recepcion', error: recepciones });
      if (typeof transferencias === 'string')
        fallidas.push({ codigo: t.codigo, agenda: 'transferencia', error: transferencias });

      const mallaTienda = mallas.valle.get(t.codigo) ?? null;
      const { mallaEn, mallaDeRecepcion, candidatas } = mallasDeTienda(
        pais,
        t.codigo,
        mallaTienda,
        mallas.eventos,
        'auto',
      );
      const cruce = cruzarAgendas(
        fechas,
        mallaEn,
        candidatas,
        porFecha(typeof recepciones === 'string' ? [] : recepciones),
        porFecha(typeof transferencias === 'string' ? [] : transferencias),
        mallaDeRecepcion,
      );

      const teorica = fechaTeorica(t.codigo, teoricas.porCodigo.get(t.codigo), mallas, c.bloqueos, teoricas.error);
      const r = await real(t);
      if (r.error && !r.pendiente) fallidas.push({ codigo: t.codigo, agenda: 'simulacion', error: r.error });

      const agendaRec = typeof idsRec === 'string' ? null : idsRec;
      const agendaTra = typeof idsTra === 'string' ? null : idsTra;
      porTienda.set(t.codigo, {
        codigo: t.codigo,
        nombre: t.nombre,
        malla: mallaTienda,
        eventos: eventosDe(t.codigo, mallas.eventos),
        origen: agendaTra?.origen ?? { code: t.origen, nombre: t.origen },
        destino: agendaTra?.destino ?? { code: t.codigo, nombre: t.nombre },
        recepcion: {
          nombre: agendaRec?.nombre ?? t.agendaRecepcion,
          servicio: agendaRec?.servicio ?? null,
          dias: cruce.recepcion,
          ...(typeof recepciones === 'string' ? { error: recepciones } : {}),
        },
        transferencia: {
          nombre: agendaTra?.nombre ?? t.agendaTransferencia,
          servicio: agendaTra?.servicio ?? null,
          dias: cruce.transferencia,
          ...(typeof transferencias === 'string' ? { error: transferencias } : {}),
        },
        recepcionDesde: sumarDias(hoy, desde),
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
      if (p.avance && !(await p.avance(hechas, t.codigo))) parar = true;
    });

    await this.datos.guardarIds(pais, nuevos);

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
    return {
      parametros: { pais, hoy, semanas: c.semanas, fechas },
      generado: new Date().toISOString(),
      usuarioEmail: p.usuarioEmail ?? null,
      actualizacionId: p.actualizacionId ?? null,
      malla: mallas.info,
      grupos,
      totales: totales(grupos.flatMap((g) => g.tiendas)),
      cobertura: { tiendas: todas.length, fallidas, caida, idsGuardados, idsConsultados },
    };
  }

  // ───────── Los ids, la primera vez ─────────

  private async agendaDeRecepcion(pais: string, t: TiendaCfgSt): Promise<IdsAgendaSt> {
    const agendas = await this.recepciones.listarAgendasPorOficina(t.codigo, pais);
    const a = agendas.find((x) => plano(x.nombre) === plano(t.agendaRecepcion));
    if (!a)
      throw new Error(
        `La oficina ${t.codigo} no tiene la agenda de recepción "${t.agendaRecepcion}".${hayNombres(agendas.map((x) => x.nombre))}`,
      );
    if (!a.capacityId) throw new Error(`La agenda de recepción "${a.nombre}" no tiene capacidad creada en Ripley.`);
    return { scheduleId: a.scheduleId, capacityId: a.capacityId, nombre: a.nombre, servicio: a.typeOfService ?? null };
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
    type Real = { fecha: string | null; agenda: string | null; error: string | null; pendiente?: boolean };

    return async (t: TiendaCfgSt): Promise<Real> => {
      if (!sim)
        return { fecha: null, agenda: null, error: 'Falta configurar la simulación (almacén y SKU).', pendiente: true };
      if (!t.region || !t.distrito)
        return { fecha: null, agenda: null, error: 'Falta la región y el distrito de la tienda.', pendiente: true };
      try {
        const { ids } = await idsDe<IdsSimulacionSt>(firmaSimulacion(t, sim.almacen), 'simulacion', async () => {
          lista ??= this.simulacion.listarRegiones(pais);
          const r = (await lista).find((x) => plano(x.nombre) === plano(t.region));
          if (!r) throw new Error(`No hay ninguna región "${t.region}" en Ripley.`);
          const comuna = comunaDe(await region(r.id), t.distrito, t.provincia);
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
        });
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
        if (fecha) return { fecha, agenda: resultado?.agenda ?? null, error: null };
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
        };
      } catch (e) {
        return { fecha: null, agenda: null, error: (e as Error).message };
      }
    };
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

/** Los nombres que sí hay, para decirlos en el error (como mucho seis) */
const hayNombres = (nombres: string[]) =>
  nombres.length ? ` Hay: ${nombres.slice(0, 6).join(', ')}${nombres.length > 6 ? '…' : ''}.` : ' No tiene ninguna.';

/** Un distrito de la región por su nombre (o su id), desempatando con la provincia si la hay */
function comunaDe(region: RegionDetalle, nombre: string, provincia: string, id?: string): Comuna {
  const provincias = (region.provinces ?? []).filter((p) => !provincia || plano(p.name) === plano(provincia));
  if (provincia && !provincias.length) throw new Error(`No hay ninguna provincia "${provincia}" en ${region.name}.`);
  const comunas = provincias
    .flatMap((p) => p.communes ?? [])
    .filter((c) => (id ? c.id === id : plano(c.name) === plano(nombre)));
  if (!comunas.length)
    throw new Error(`No hay ningún distrito "${nombre}" en ${region.name}${provincia ? `, ${provincia}` : ''}.`);
  if (comunas.length > 1)
    throw new Error(`Hay ${comunas.length} distritos "${nombre}" en ${region.name}: indica la provincia.`);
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
function mallasDeTienda(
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
