import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import { RipleyApiError } from '../../ripley/ripley.errors.js';
import { isoToRipleyDate } from '../../ripley/utils/date.util.js';
import { hoyEnPais, sumarDias, ventanaFechas } from '../../nucleo/fechas.js';
import { enLotes } from '../../nucleo/lotes.util.js';
import { ConfiguracionReportesService } from '../comun/configuracion-reportes.service.js';
import { GruposLeadtimeService } from '../../lead_time/grupos.service.js';
import { MatricesService } from '../../lead_time/matrices/matrices.service.js';
import { nombreBase, type VigenciaTienda } from '../../lead_time/versionado.service.js';
import { TIENDAS_MAXIMAS, type GuardarConfiguracionStDto } from './dto/reporte-st.dto.js';
import type {
  AgendaExcel,
  BloqueoSt,
  CdSt,
  EventoDeTienda,
  FechasTienda,
  ReporteStExcel,
  SimulacionSt,
  TablaExcel,
  TiendaExcel,
  GrupoSt,
  MallaDeTienda,
  ModoMalla,
  ReporteSt,
  TiendaReporte,
  TiendaSt,
  Vista,
} from './interfaces/reporte-st.interface.js';
import {
  cruzarAgendas,
  dentroDe,
  mallaDeTienda,
  porFecha,
  recepcionSegun,
  totalizar,
  type MallaEn,
  type MallaUsada,
} from './reporte-st.calculo.js';

/** Tiendas que se consultan a la vez: cada una son dos lecturas */
const TIENDAS_A_LA_VEZ = 3;

/**
 * Cuánto antes del reporte se leen las transferencias.
 *
 * La recepción del primer día la alimenta una transferencia anterior: hasta
 * siete días antes, más lo que sume un "+N". Ripley entrega la agenda desde la
 * fecha pedida, así que se pide desde antes para poder enseñarla.
 */
const MARGEN_TRANSFERENCIAS = 40;

/** La API corporativa no responde: insistir con el resto solo llena el log */
const NO_RESPONDE = /no está respondiendo|No se pudo contactar/;

/** Lo que el reporte ST guarda en la tabla de configuración de los reportes */
interface ConfiguracionSt {
  grupos: GrupoSt[];
  /** Lo del reporte como el Excel: el CD, cómo se simula y los inventarios y feriados */
  cd?: CdSt | null;
  simulacion?: SimulacionSt | null;
  bloqueos?: BloqueoSt[];
}

/** Un evento con su malla vigente y la vigencia de cada tienda */
interface EventoVigente {
  nombre: string;
  cargadaEn: string;
  porCodigo: Map<string, MallaDeTienda>;
  vigencias: Map<string, VigenciaTienda>;
}

/** Las matrices del país: la base y las de los eventos, o por qué no las hay */
interface MallasDelPais {
  valle: Map<string, MallaDeTienda>;
  eventos: EventoVigente[];
  info: Omit<ReporteSt['malla'], 'modo'>;
}

/**
 * El reporte ST (site to store): la capacidad de recepción de cada tienda y la
 * de la transferencia que la abastece, cruzadas con la matriz base y las de eventos.
 *
 * Las tiendas se agrupan a mano —RM, Norte, Sur…— y se guardan por país en
 * Supabase con sus dos agendas ya elegidas, `capacityId` incluido. Así el
 * reporte va directo a las capacidades: dos lecturas por tienda, sin volver a
 * resolver la oficina ni el clúster, que son las llamadas caras.
 */
@Injectable()
export class ReporteStService {
  private readonly logger = new Logger(ReporteStService.name);

  constructor(
    private readonly configuraciones: ConfiguracionReportesService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly matrices: MatricesService,
    private readonly gruposLeadtime: GruposLeadtimeService,
    private readonly auditoria: ContextoPeticion,
  ) {}

  // ---------- Configuración ----------

  /** Los grupos del país, con lo que dice la matriz de cada tienda */
  async configuracion(pais: string, grupoId?: string) {
    const [fila, mallas] = await Promise.all([this.leerConfiguracion(pais), this.mallasDelPais(pais, grupoId)]);
    return {
      pais,
      malla: mallas.info,
      actualizadoPor: fila.actualizadoPor,
      actualizadoEn: fila.actualizadoEn,
      cd: fila.configuracion?.cd ?? null,
      simulacion: fila.configuracion?.simulacion ?? null,
      bloqueos: fila.configuracion?.bloqueos ?? [],
      grupos: (fila.configuracion?.grupos ?? []).map((g) => ({
        ...g,
        tiendas: g.tiendas.map((t) => ({
          ...t,
          malla: mallas.valle.get(t.codigo) ?? null,
          eventos: eventosDe(t.codigo, mallas.eventos),
        })),
      })),
    };
  }

  /**
   * Guarda los grupos enteros.
   *
   * Una tienda en dos grupos se contaría dos veces en el total general, así que
   * no se deja; un grupo repetido tampoco, que en pantalla no se distinguirían.
   */
  async guardar(pais: string, dto: GuardarConfiguracionStDto, usuario: UsuarioAutenticado) {
    const agendaPicking = (a?: { scheduleId: string; nombre: string; servicio?: string | null } | null) =>
      a ? { scheduleId: a.scheduleId, nombre: a.nombre, servicio: a.servicio ?? null } : null;
    const grupos: GrupoSt[] = dto.grupos.map((g) => ({
      nombre: g.nombre.trim(),
      recepcionDesde: g.recepcionDesde ?? null,
      tiendas: g.tiendas.map((t) => ({
        pickingRt: agendaPicking(t.pickingRt),
        pickingDt: agendaPicking(t.pickingDt),
        lugar: t.lugar
          ? {
              regionId: t.lugar.regionId,
              region: t.lugar.region,
              comunaId: t.lugar.comunaId,
              comuna: t.lugar.comuna,
              oficinaId: t.lugar.oficinaId ?? null,
            }
          : null,
        recepcionDesde: t.recepcionDesde ?? null,
        codigo: t.codigo.trim(),
        nombre: t.nombre.trim(),
        recepcion: {
          scheduleId: t.recepcion.scheduleId,
          capacityId: t.recepcion.capacityId,
          nombre: t.recepcion.nombre,
          servicio: t.recepcion.servicio ?? null,
        },
        transferencia: {
          scheduleId: t.transferencia.scheduleId,
          capacityId: t.transferencia.capacityId,
          nombre: t.transferencia.nombre,
          servicio: t.transferencia.servicio ?? null,
          origen: t.transferencia.origen
            ? { code: t.transferencia.origen.code ?? null, nombre: t.transferencia.origen.nombre }
            : null,
          destino: { code: t.transferencia.destino.code ?? null, nombre: t.transferencia.destino.nombre },
          buscadaPor: t.transferencia.buscadaPor,
        },
      })),
    }));

    const errores: string[] = [];
    const nombres = new Set<string>();
    const tiendas = new Map<string, string>();
    for (const g of grupos) {
      const clave = g.nombre.toLowerCase();
      if (nombres.has(clave)) errores.push(`El grupo "${g.nombre}" está dos veces.`);
      nombres.add(clave);
      for (const t of g.tiendas) {
        const otro = tiendas.get(t.codigo);
        if (otro) errores.push(`La tienda ${t.codigo} está en "${otro}" y en "${g.nombre}": solo puede estar en uno.`);
        else tiendas.set(t.codigo, g.nombre);
      }
    }
    if (tiendas.size > TIENDAS_MAXIMAS) errores.push(`Son demasiadas tiendas: el máximo es ${TIENDAS_MAXIMAS}.`);
    if (errores.length) throw new BadRequestException(errores.join(' '));

    for (const b of dto.bloqueos ?? []) {
      if (b.hasta < b.desde) errores.push(`El ${b.tipo} de la tienda ${b.codigo} termina antes de empezar.`);
    }
    if (errores.length) throw new BadRequestException(errores.join(' '));

    const anterior = await this.leerConfiguracion(pais);
    // Lo que no se manda se conserva: el panel de prueba guarda solo los grupos
    const previa = anterior.configuracion;
    const configuracion: ConfiguracionSt = {
      grupos,
      cd:
        dto.cd === undefined
          ? (previa?.cd ?? null)
          : dto.cd && {
              id: dto.cd.id,
              codigo: dto.cd.codigo.trim(),
              nombre: dto.cd.nombre,
              picking: agendaPicking(dto.cd.picking)!,
            },
      simulacion:
        dto.simulacion === undefined
          ? (previa?.simulacion ?? null)
          : dto.simulacion && {
              sku: dto.simulacion.sku.trim(),
              metodo: dto.simulacion.metodo.trim().toUpperCase(),
              servicio: dto.simulacion.servicio.trim().toUpperCase(),
              canal: dto.simulacion.canal?.trim() || 'TVI',
            },
      bloqueos:
        dto.bloqueos === undefined
          ? (previa?.bloqueos ?? [])
          : dto.bloqueos.map((b) => ({ codigo: b.codigo.trim(), tipo: b.tipo, desde: b.desde, hasta: b.hasta, nota: b.nota?.trim() || null })),
    };
    // Lo mismo con lo nuevo de cada tienda: guardar desde el panel de prueba no lo borra
    const tiendaPrevia = new Map((previa?.grupos ?? []).flatMap((g) => g.tiendas).map((t) => [t.codigo, t]));
    for (const g of configuracion.grupos) {
      const dtoGrupo = dto.grupos.find((x) => x.nombre.trim() === g.nombre);
      const grupoPrevio = (previa?.grupos ?? []).find((x) => x.nombre === g.nombre);
      if (dtoGrupo?.recepcionDesde === undefined) g.recepcionDesde = grupoPrevio?.recepcionDesde ?? null;
      for (const t of g.tiendas) {
        const enDto = dtoGrupo?.tiendas.find((x) => x.codigo.trim() === t.codigo);
        const antes = tiendaPrevia.get(t.codigo);
        if (!antes || !enDto) continue;
        if (enDto.pickingRt === undefined) t.pickingRt = antes.pickingRt ?? null;
        if (enDto.pickingDt === undefined) t.pickingDt = antes.pickingDt ?? null;
        if (enDto.lugar === undefined) t.lugar = antes.lugar ?? null;
        if (enDto.recepcionDesde === undefined) t.recepcionDesde = antes.recepcionDesde ?? null;
      }
    }
    const actualizadoEn = await this.configuraciones.guardar<ConfiguracionSt>('st', pais, configuracion, usuario);

    const resumen = (gs: GrupoSt[] | null | undefined) =>
      (gs ?? []).map((g) => `${g.nombre}: ${g.tiendas.map((t) => t.codigo).join(', ') || '—'}`);
    this.auditoria.registrarCambio(
      anterior.configuracion ? { pais, grupos: resumen(anterior.configuracion.grupos) } : null,
      { pais, grupos: resumen(grupos) },
    );

    return { pais, grupos: grupos.length, tiendas: tiendas.size, actualizadoEn };
  }

  /** Si una tienda está en la matriz base vigente —y en qué eventos—, para avisarlo antes de guardarla */
  async comprobarMalla(pais: string, codigo: string, grupoId?: string) {
    const mallas = await this.mallasDelPais(pais, grupoId);
    const tienda = mallas.valle.get(codigo.trim()) ?? null;
    return {
      codigo: codigo.trim(),
      malla: mallas.info,
      incluida: !!tienda,
      tienda,
      eventos: eventosDe(codigo.trim(), mallas.eventos),
    };
  }

  // ---------- Reporte ----------

  /**
   * El reporte, con la malla que toque a cada tienda cada día.
   *
   * `modoPedido` elige: "auto" (por defecto) usa la matriz de un evento en las
   * recepciones de su vigencia en cada tienda (y en las transferencias que
   * llegan a ellas) y la base el resto; "valle" o "regular", la base siempre;
   * el nombre de un evento, ese evento todos los días en sus tiendas.
   *
   * Las matrices son las de un grupo de lead time de tipo matriz: `grupoId`,
   * o el primero que se creó en el país.
   */
  async reporte(
    pais: string,
    semanas = 4,
    desdeParam?: string,
    modoPedido: ModoMalla = 'auto',
    grupoId?: string,
  ): Promise<ReporteSt> {
    const desde = desdeParam ?? hoyEnPais(pais);
    const fechas = ventanaFechas(desde, semanas * 7);
    const [fila, mallas] = await Promise.all([this.leerConfiguracion(pais), this.mallasDelPais(pais, grupoId)]);
    const modo = modoDe(modoPedido, mallas.eventos);
    const grupos = fila.configuracion?.grupos ?? [];
    const todas = grupos.flatMap((g) => g.tiendas);

    if (!todas.length) {
      throw new BadRequestException(
        'Todavía no hay tiendas en el reporte ST: agrega un grupo con sus tiendas y guárdalo.',
      );
    }

    this.logger.log(`Reporte ST de ${pais}: ${todas.length} tienda(s), ${fechas[0]} a ${fechas.at(-1)}`);

    const fallidas: ReporteSt['cobertura']['fallidas'] = [];
    let caida = false;

    const leer = async (t: TiendaSt, vista: Vista, desdeLectura: string): Promise<CapacityByDay[] | string> => {
      if (caida) return 'No se consultó: la API corporativa dejó de responder.';
      try {
        const leerDias =
          vista === 'recepcion'
            ? this.catalogos.capacidadesDeRecepcion.bind(this.catalogos)
            : this.catalogos.capacidadesDeTransferencia.bind(this.catalogos);
        const r = await leerDias(t[vista].capacityId, pais, isoToRipleyDate(desdeLectura));
        return r?.capacityByDayArray ?? [];
      } catch (e) {
        // Sin capacidad creada Ripley responde 404: es una agenda vacía, no un fallo
        if (e instanceof RipleyApiError && e.esNoEncontrado) return [];
        const mensaje = (e as Error).message;
        if (NO_RESPONDE.test(mensaje)) caida = true;
        this.logger.warn(`Reporte ST — ${vista} de ${t.codigo}: ${mensaje}`);
        return mensaje;
      }
    };

    const porTienda = new Map<string, TiendaReporte>();
    await enLotes(todas, TIENDAS_A_LA_VEZ, async (t) => {
      const [recepciones, transferencias] = await Promise.all([
        leer(t, 'recepcion', desde),
        leer(t, 'transferencia', sumarDias(desde, -MARGEN_TRANSFERENCIAS)),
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
        modo,
      );
      const cruce = cruzarAgendas(
        fechas,
        mallaEn,
        candidatas,
        porFecha(typeof recepciones === 'string' ? [] : recepciones),
        porFecha(typeof transferencias === 'string' ? [] : transferencias),
        mallaDeRecepcion,
      );

      porTienda.set(t.codigo, {
        codigo: t.codigo,
        nombre: t.nombre,
        malla: mallaTienda,
        eventos: eventosDe(t.codigo, mallas.eventos),
        origen: t.transferencia.origen,
        destino: t.transferencia.destino,
        recepcion: {
          nombre: t.recepcion.nombre,
          servicio: t.recepcion.servicio,
          dias: cruce.recepcion,
          ...(typeof recepciones === 'string' ? { error: recepciones } : {}),
        },
        transferencia: {
          nombre: t.transferencia.nombre,
          servicio: t.transferencia.servicio,
          dias: cruce.transferencia,
          ...(typeof transferencias === 'string' ? { error: transferencias } : {}),
        },
      });
    });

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

    const gruposReporte = grupos.map((g) => {
      const tiendas = g.tiendas.map((t) => porTienda.get(t.codigo)!);
      return { nombre: g.nombre, tiendas, totales: totales(tiendas) };
    });

    return {
      parametros: { pais, desde, semanas, fechas },
      malla: { ...mallas.info, modo },
      grupos: gruposReporte,
      totales: totales(gruposReporte.flatMap((g) => g.tiendas)),
      cobertura: { tiendas: todas.length, fallidas, caida },
    };
  }

  // ---------- Lectura ----------

  private leerConfiguracion(pais: string) {
    return this.configuraciones.leer<ConfiguracionSt>('st', pais);
  }

  /**
   * La matriz base vigente del grupo de matrices y las de sus eventos, con su
   * vigencia por tienda.
   *
   * Que no las haya, que no haya grupo o que falten sus tablas no impide el
   * reporte: se enseña sin vínculos y se dice por qué. Un fallo leyendo los
   * eventos tampoco: se sigue con la base.
   */
  private async mallasDelPais(pais: string, grupoId?: string): Promise<MallasDelPais> {
    const aMalla = (m: Map<string, Parameters<typeof mallaDeTienda>[0]>) =>
      new Map([...m].map(([c, t]) => [c, mallaDeTienda(t)]));
    const base = nombreBase(pais);
    let grupo: Awaited<ReturnType<GruposLeadtimeService['grupoDeMatrices']>> = null;
    let grupos: Array<{ id: string; nombre: string }> = [];
    try {
      grupos = (await this.gruposLeadtime.gruposDeMatrices(pais)).map((g) => ({ id: g.id, nombre: g.nombre }));
      grupo = await this.gruposLeadtime.grupoDeMatrices(pais, grupoId);
    } catch (e) {
      if (grupoId) throw e;
      return {
        valle: new Map(),
        eventos: [],
        info: { cargada: false, base, grupo: null, grupos, eventos: [], aviso: (e as Error).message },
      };
    }
    if (!grupo) {
      return {
        valle: new Map(),
        eventos: [],
        info: {
          cargada: false,
          base,
          grupo: null,
          grupos,
          eventos: [],
          aviso: `No hay ningún grupo de matrices en ${pais}: créalo en "Matrices y mallas" y carga su matriz ${base}. El reporte sale sin vincular transferencia y recepción.`,
        },
      };
    }
    const delGrupo = { id: grupo.id, nombre: grupo.nombre };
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
      if (!vigente) {
        return {
          valle: new Map(),
          eventos,
          info: {
            cargada: false,
            base,
            grupo: delGrupo,
            grupos,
            eventos: listaEventos,
            aviso: `El grupo "${grupo.nombre}" no tiene matriz ${base} cargada: el reporte sale sin vincular transferencia y recepción${eventos.length ? ', salvo los días de un evento' : ''}.`,
          },
        };
      }
      return {
        valle: aMalla(vigente.porCodigo),
        eventos,
        info: {
          cargada: true,
          base,
          grupo: delGrupo,
          grupos,
          archivo: vigente.cabecera.archivo,
          cargadaEn: vigente.cabecera.cargadoEn,
          eventos: listaEventos,
        },
      };
    } catch (e) {
      return {
        valle: new Map(),
        eventos,
        info: { cargada: false, base, grupo: delGrupo, grupos, eventos: listaEventos, aviso: (e as Error).message },
      };
    }
  }
}

/** Los eventos de una tienda que tienen vigencia en ella */
function eventosDe(codigo: string, eventos: EventoVigente[]): EventoDeTienda[] {
  return eventos
    .filter((e) => e.porCodigo.has(codigo) && e.vigencias.has(codigo))
    .map((e) => ({ nombre: e.nombre, desde: e.vigencias.get(codigo)!.desde, hasta: e.vigencias.get(codigo)!.hasta }))
    .sort((a, b) => a.desde.localeCompare(b.desde));
}

/** El modo pedido, comprobado: un evento tiene que existir, y se escribe como está guardado */
function modoDe(pedido: ModoMalla, eventos: EventoVigente[]): ModoMalla {
  const p = (pedido ?? 'auto').trim();
  if (!p || p.toLowerCase() === 'auto') return 'auto';
  // La base se pide igual con su nombre de Chile o con el de Perú
  if (['valle', 'regular'].includes(p.toLowerCase())) return 'valle';
  const evento = eventos.find((e) => e.nombre.toLowerCase() === p.toLowerCase());
  if (!evento) {
    throw new BadRequestException(
      `No hay ningún evento "${p}" cargado. ${eventos.length ? `Los que hay: ${eventos.map((e) => e.nombre).join(', ')}.` : 'Cárgalo en el grupo, en "Matrices y mallas".'}`,
    );
  }
  return evento.nombre;
}

/**
 * Qué malla toca a una tienda cada día, y entre cuáles se busca qué
 * transferencia alimenta una recepción.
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

  /*
   * La vigencia de un evento es de RECEPCIÓN: dice qué días recepciona la
   * tienda con la malla del evento. Una transferencia va con el evento si su
   * recepción según el evento cae dentro de la vigencia; la última es la que
   * recepciona el último día. Las demás, con la base. Así las primeras
   * transferencias del evento pueden salir antes del "desde", si recepcionan
   * ya dentro.
   */
  const mallaDeTransferencia: MallaEn = (fecha) => {
    if (modo !== 'auto') return forzado();
    const delEvento = suyos.find((e) => {
      const v = e.vigencias.get(codigo);
      const recibe = v ? recepcionSegun(fecha, e.porCodigo.get(codigo)!) : null;
      return recibe !== null && v !== undefined && dentroDe(recibe, v);
    });
    return delEvento ? usada(delEvento) : deValle;
  };

  /** Un día de recepción es del evento si está en su vigencia */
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
