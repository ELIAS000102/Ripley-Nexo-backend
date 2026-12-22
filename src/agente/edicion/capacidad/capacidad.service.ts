import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DespachoService } from '../../../agendas/despacho/despacho.service.js';
import { PickingService } from '../../../agendas/picking/picking.service.js';
import { RecepcionService } from '../../../agendas/recepcion/recepcion.service.js';
import { ContextoPeticion } from '../../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../../nucleo/contexto/usuario.interface.js';
import { isoToRipleyDate, ripleyDateToIso } from '../../../ripley/utils/date.util.js';
import { hoyEnPais, soloFecha, sumarDias } from '../../../nucleo/fechas.js';
import { resolverAliasOpl } from '../../constantes/alias-opl.constants.js';
import { AgendasDeAtajoService } from './agendas-de-atajo.service.js';
import { ContextoAgenteService } from '../../contexto.service.js';
import { AlmacenesAgenteService } from '../../almacenes.service.js';
import { partirListaUnica } from '../../utils/lista.util.js';
import { filtrarPorNombre } from '../../utils/nombre.util.js';
import { EditarCapacidadDto, EditarCapacidadTransferenciaDto } from '../../dto/edicion.dto.js';
import { TransferenciaAgendasService } from '../../../agendas/transferencia/transferencia-agendas.service.js';
import { etiquetaDeLado, rutaDe } from '../../consultas/capacidad-transferencia/capacidad-transferencia.service.js';
import type {
  AgendaEditada,
  OficinaEditada,
  DiaEditado,
  EdicionRespuesta,
  EstadoDia,
} from '../../interfaces/agente.interface.js';
import { motivoDelFallo } from '../../utils/error.util.js';
import { POR_VEZ } from '../../constantes/limites.constants.js';
import { IdsRipleyService } from '../../ids/ids-ripley.service.js';
import { conListados } from '../../ids/listados.js';

/**
 * Tope de días por llamada.
 *
 * Un mes largo cubre "cierra todo octubre", que es el caso real. Más que eso,
 * con su lectura y su escritura por día, tarda lo suficiente como para que se
 * corte la conexión y nadie sepa cuántos días llegaron a cambiarse.
 */
const MAXIMO_DIAS = 31;

/** Lo único que las reglas del rango y del cambio leen de una petición */
type RangoPedido = Pick<EditarCapacidadDto, 'fecha' | 'hasta'>;
type CambioPedido = Pick<EditarCapacidadDto, 'asignado' | 'activa'> & { disponible?: number };

/**
 * Lo que se le pasa a cada tipo de agenda: lo pedido, más si sus filtros
 * vienen de un atajo. Entonces se cambian **todas** las agendas
 * que encajen, sin preguntar: son las que el atajo enseña.
 */
type Pedido = EditarCapacidadDto & { delAtajo?: boolean };

/** Se compara para decidir si un fallo total es un 404 o un 400 */
const SIN_CONFIGURAR = 'No está configurado en esta agenda; no se crean días nuevos.';

/**
 * Agendas que la operación marca como fuera de uso en su propio nombre.
 *
 * Es cómo están rotuladas en Ripley: el 20026 tiene cinco agendas de servicio
 * RC y cuatro llevan "NO FUNCIONAL" en el nombre. Preguntar a cuál de las cinco
 * aplicar el cambio es preguntar por algo que solo tiene una respuesta posible.
 */
const NO_FUNCIONAL = /no\s*funcional/i;

/**
 * "todas" pedido a propósito.
 *
 * Omitir el campo y escribir "todas" NO son lo mismo, y esa diferencia es toda
 * la seguridad de este endpoint: el silencio sigue provocando la pregunta —no
 * se elige por nadie—, mientras que "todas" es una respuesta explícita a esa
 * pregunta. La palabra tampoco viaja como filtro: si lo hiciera, buscaría una
 * agenda que se llamara "todas".
 */
const TODAS = /^(todas?|todos)$/i;

function esTodas(valor?: string): boolean {
  return TODAS.test(valor?.trim() ?? '');
}

/** Si dos códigos son el mismo; en despacho, también por su alias ("90 min" es el 1130) */
function mismoCodigo(a: string, b: string, tipo: string): boolean {
  const comparable = (x: string) => (tipo === 'despacho' ? resolverAliasOpl(x.trim()) : x.trim()).toUpperCase();
  return comparable(a) === comparable(b);
}

/** El valor como filtro: "todas" no filtra nada */
function comoFiltro(valor?: string): string | undefined {
  return esTodas(valor) ? undefined : valor;
}

/**
 * Tope de jornadas por llamada.
 *
 * Un almacén no tiene muchas más; el tope está para que una lista inventada no
 * se aplique entera. Para cerrar un CD completo está su propia herramienta.
 */
const JORNADAS_MAXIMAS = POR_VEZ;

/** Tope de oficinas por llamada, el mismo que en la consulta */
const OFICINAS_MAXIMAS = POR_VEZ;

/**
 * Tope de días de agenda escritos en una sola petición.
 *
 * Es el que de verdad acota: oficinas × jornadas × días crece muy rápido, y un
 * cambio que nadie puede revisar entero no se hace desde el chat. Está por
 * encima de lo que hoy cabe en una oficina sola (10 × 31 = 310), así que nada
 * de lo que ya funciona deja de funcionar.
 */
const CAMBIOS_MAXIMOS = 400;

/**
 * La única escritura que el agente puede hacer: días de una agenda.
 *
 * El diseño de todo este archivo parte de una idea: **un modelo de lenguaje
 * acierta casi siempre, y "casi" no basta cuando lo que hace es cambiar la
 * capacidad de un centro de distribución**. Así que aquí no se interpreta nada.
 * Lo que está ambiguo no se resuelve por el camino más probable: se rechaza
 * explicando qué falta.
 *
 * Las reglas, y por qué cada una:
 *
 * 1. **Una agenda por llamada, uno o varios días.** El rango se resuelve aquí
 *    en una sola operación: pedir una confirmación por día convertía "cierra
 *    del 29 al 2" en cuatro idas y venidas y el usuario acababa a mitad.
 * 2. **Si el filtro no deja una sola agenda, no se escribe.** En una consulta,
 *    quedarse con la primera de la lista es una comodidad razonable. En una
 *    escritura es cambiar una agenda que nadie pidió, y nadie se entera.
 * 3. **El día tiene que existir ya en la agenda.** No se crean días.
 * 4. **Nada en el pasado.** Reescribir ayer no arregla nada y suele ser el
 *    modelo equivocándose de año o de mes.
 * 5. **`asignado` nunca por debajo de lo ya ocupado.** Dejaría la agenda
 *    sobrevendida. Para cerrar el día está `activa: false`, que es lo que la
 *    operación usa de verdad.
 * 6. **Se relee el estado antes y se devuelve el antes y el después de cada
 *    día.** Sin eso el agente informa de lo que creía que iba a pasar.
 *
 * Un día que falla no aborta los demás: se anota su motivo y el resto sigue.
 * Cerrar cuatro días y que el tercero no exista no puede dejar los otros tres
 * sin tocar y sin explicación.
 *
 * Quien decide que esto se puede llamar es el guard, comprobando el modo
 * editor. Aquí se da por hecho que ya se comprobó.
 */
@Injectable()
export class EditarCapacidadAgenteService {
  private readonly logger = new Logger(EditarCapacidadAgenteService.name);

  constructor(
    private readonly picking: PickingService,
    private readonly despacho: DespachoService,
    private readonly recepcion: RecepcionService,
    private readonly contexto: ContextoAgenteService,
    private readonly auditoria: ContextoPeticion,
    private readonly transferencias: TransferenciaAgendasService,
    private readonly agendasGuardadas: AgendasDeAtajoService,
    private readonly almacenes: AlmacenesAgenteService,
    // Los listados de Ripley guardados con sus ids; sin él, se lista cada vez
    @Optional() private readonly ids?: IdsRipleyService,
  ) {}

  /**
   * Los días de una agenda de TRANSFERENCIA: cuánto puede transferir al día un
   * origen a un clúster de destino.
   *
   * Las mismas reglas que el resto de este archivo —una agenda o "todas" a
   * propósito, nada en el pasado, nunca por debajo de lo ocupado, el antes y el
   * después releídos—, con la agenda identificada por su origen y su destino.
   */
  async editarTransferencia(
    usuario: UsuarioAutenticado,
    dto: EditarCapacidadTransferenciaDto,
  ): Promise<EdicionRespuesta> {
    const contexto = await this.contexto.armar(usuario, dto.pais);
    const pais = contexto.pais;

    if (dto.asignado === undefined && dto.activa === undefined) {
      throw new BadRequestException('No hay nada que cambiar: indica "asignado", "activa" o las dos.');
    }

    const origenes = partirListaUnica(dto.origen);
    const destinos = partirListaUnica(dto.destino);
    if (!origenes.length && !destinos.length) {
      throw new BadRequestException('Indica la sucursal de stock (origen), el clúster de destino o los dos.');
    }

    const fechas = this.diasDelRango(dto, pais);
    const { agendas: todas } = await this.transferencias.agendasDeVarios(origenes, destinos, pais);

    const utilizables = this.soloUtilizables(
      todas.filter((a) => a.agenda.activa !== false),
      comoFiltro(dto.agenda),
      (a) => a.agenda.nombre,
      hoyEnPais(pais),
      (a) => a.agenda.vigenteHasta,
    );

    const candidatas = this.filtrar(utilizables, [
      [comoFiltro(dto.servicio), (a) => a.agenda.typeOfService],
      [comoFiltro(dto.agenda), (a) => a.agenda.nombre],
    ]);

    const donde = [
      origenes.length && `el origen ${origenes.join(', ')}`,
      destinos.length && `el destino ${destinos.join(', ')}`,
    ]
      .filter(Boolean)
      .join(' hacia ');

    const elegidas = this.seleccionar(
      candidatas,
      utilizables,
      (a) => rutaDe(a.agenda),
      `las agendas de transferencia de ${donde}`,
      'la agenda de transferencia',
      'agenda',
      esTodas(dto.agenda),
    );

    const escrituras = elegidas.length * fechas.length;
    if (escrituras > CAMBIOS_MAXIMOS) {
      throw new BadRequestException(
        `Eso son ${escrituras} días de agenda a la vez y el máximo es ${CAMBIOS_MAXIMOS}. Acota el rango o hazlo en tandas.`,
      );
    }

    this.logger.warn(
      `EDICIÓN del agente — ${usuario.email} cambia la capacidad de transferencia de ` +
        `${elegidas.length} agenda(s) en ${fechas.length} día(s) desde ${fechas[0]} ` +
        `(asignado: ${dto.asignado ?? 'igual'}, activa: ${dto.activa ?? 'igual'})`,
    );

    const oficinas: OficinaEditada[] = [];
    const fallos: unknown[] = [];

    for (const { fila, agenda } of elegidas) {
      const etiqueta = etiquetaDeLado(agenda.origen);
      let grupo = oficinas.find((o) => o.oficina === etiqueta);
      if (!grupo) {
        grupo = { oficina: etiqueta, agendas: [] };
        oficinas.push(grupo);
      }

      try {
        // Una vez por agenda, no una por día
        const preparada = this.transferencias.preparada(fila, agenda);
        const detalle = await this.transferencias.diasDeLaAgenda(fila, isoToRipleyDate(fechas[0]), pais);
        const porFecha = new Map(detalle.map((x) => [soloFecha(x.day), x]));

        const dias = await this.recorrer(fechas, porFecha, dto, (dia, cambio) =>
          this.transferencias.guardarDia(
            preparada,
            { day: dia.day, assigned: cambio.asignado, active: cambio.activa },
            pais,
          ),
        );

        grupo.agendas.push({ agenda: rutaDe(agenda), dias });
      } catch (e) {
        fallos.push(e);
        grupo.agendas.push({
          agenda: rutaDe(agenda),
          dias: [],
          error: motivoDelFallo(e, 'No se pudo preparar esta agenda'),
        });
      }
    }

    const dias = oficinas.flatMap((o) => o.agendas.flatMap((a) => a.dias));
    const agendas = oficinas.flatMap((o) => o.agendas);

    this.exigirAlgunCambio(dias, agendas, fallos);
    this.registrarEnAuditoria({ tipo: 'transferencia', oficinas });

    const cambiados = dias.filter((d) => !d.error).length;
    const fallidas = agendas.filter((a) => a.error).length;

    return {
      contexto,
      tipo: 'transferencia',
      oficinas,
      resumen: { pedidos: dias.length + fallidas, cambiados, sinCambiar: dias.length - cambiados + fallidas },
    };
  }

  async editarCapacidad(usuario: UsuarioAutenticado, dto: EditarCapacidadDto): Promise<EdicionRespuesta> {
    const contexto = await this.contexto.armar(usuario, dto.pais);
    const pais = contexto.pais;

    if (dto.asignado === undefined && dto.disponible === undefined && dto.activa === undefined) {
      throw new BadRequestException('No hay nada que cambiar: indica "asignado" (o "disponible"), "activa" o las dos.');
    }
    if (dto.asignado !== undefined && dto.disponible !== undefined) {
      throw new BadRequestException(
        'Indica "asignado" o "disponible", no los dos: el disponible ya fija el asignado (ocupado + disponible).',
      );
    }

    const fechas = this.diasDelRango(dto, pais);

    // De un atajo: cada código con el servicio, la zona y la agenda que tiene guardados
    const atajo = dto.atajo;
    const guardadas = atajo ? await this.agendasGuardadas.leer(atajo, dto.tipo) : null;
    const todosLosSuyos = guardadas && /^\s*(tod[oa]s|\*)\s*$/i.test(dto.codigo);
    const pedidoDeCodigos = todosLosSuyos
      ? [...new Set(guardadas.agendas.map((a) => a.codigo))].join(', ')
      : dto.codigo;

    // En picking el servicio identifica la jornada y puede venir más de una:
    // "cierra la ST y la RC del 20026" es una decisión, no dos
    const jornadas = this.jornadasPedidas(dto);
    // En picking el código es un almacén: "CD Villa" es el 20026, por los alias de los CDs
    const pedidosPorCodigo = this.oficinasPedidas(pedidoDeCodigos, jornadas, fechas);
    const codigos = dto.tipo === 'picking' ? await this.almacenes.codigos(pedidosPorCodigo, pais) : pedidosPorCodigo;

    this.logger.warn(
      `EDICIÓN del agente — ${usuario.email} cambia ${dto.tipo} de ` +
        `${codigos.length} oficina(s) [${codigos.join(', ')}] en ` +
        `${fechas.length} día(s) desde ${fechas[0]} ` +
        `(asignado: ${dto.asignado ?? (dto.disponible !== undefined ? `ocupado + ${dto.disponible}` : 'igual')}, activa: ${dto.activa ?? 'igual'})` +
        (guardadas ? ` según el atajo "${guardadas.nombre}"` : ''),
    );

    const oficinas: OficinaEditada[] = [];
    // Se guardan los errores tal cual: un servicio que no existe es un 404 y
    // uno mal pedido es un 400, y esa diferencia le dice al agente si tiene
    // que preguntar el código o rendirse
    const fallos: unknown[] = [];

    for (const codigo of codigos) {
      const suyas = guardadas?.agendas.filter((a) => mismoCodigo(a.codigo, codigo, dto.tipo)) ?? [];

      // Sin atajo, o un código que no está en él: como siempre
      if (!suyas.length) {
        oficinas.push(await this.editarUnaOficina(codigo, dto, jornadas, fechas, pais, fallos));
        continue;
      }

      // Lo que se dijo explícitamente manda; lo demás, lo guardado
      const oficina: OficinaEditada = { oficina: codigo, agendas: [] };
      for (const guardada of suyas) {
        const pedido: Pedido = {
          ...dto,
          servicio: dto.servicio || guardada.servicio || undefined,
          zona: dto.zona || guardada.zona || undefined,
          agenda: dto.agenda || guardada.agenda || undefined,
          delAtajo: true,
        };
        const hecha = await this.editarUnaOficina(codigo, pedido, this.jornadasPedidas(pedido), fechas, pais, fallos);
        oficina.oficina = hecha.oficina;
        oficina.agendas.push(...hecha.agendas);
      }
      oficinas.push(oficina);
    }

    const dias = oficinas.flatMap((o) => o.agendas.flatMap((a) => a.dias));
    const agendas = oficinas.flatMap((o) => o.agendas);

    this.exigirAlgunCambio(dias, agendas, fallos);
    this.registrarEnAuditoria({ tipo: dto.tipo, oficinas });

    const cambiados = dias.filter((d) => !d.error).length;
    const fallidas = agendas.filter((a) => a.error).length;

    return {
      contexto,
      tipo: dto.tipo,
      oficinas,
      resumen: {
        pedidos: dias.length + fallidas,
        cambiados,
        sinCambiar: dias.length - cambiados + fallidas,
      },
    };
  }

  /**
   * Los códigos de una petición, con el tope que de verdad importa.
   *
   * No es el número de oficinas: es **cuántos días se van a escribir**, que es
   * oficinas × jornadas × días y crece muy rápido. Tres CDs por siete jornadas
   * por una semana ya son ciento cuarenta escrituras desde una sola frase.
   *
   * El tope está puesto por encima de lo que hoy cabe en una oficina sola
   * (diez jornadas por treinta y un días), así que nada de lo que ya funciona
   * deja de funcionar: lo que corta es la multiplicación al añadir oficinas.
   */
  private oficinasPedidas(codigo: string, jornadas: Array<string | undefined>, fechas: string[]): string[] {
    const unicas = partirListaUnica(codigo);

    if (!unicas.length) {
      throw new BadRequestException('Indica al menos un código.');
    }

    if (unicas.length > OFICINAS_MAXIMAS) {
      throw new BadRequestException(`Son ${unicas.length} oficinas y el máximo por vez es ${OFICINAS_MAXIMAS}.`);
    }

    const escrituras = unicas.length * jornadas.length * fechas.length;

    if (escrituras > CAMBIOS_MAXIMOS) {
      throw new BadRequestException(
        `Eso son ${escrituras} días de agenda a la vez (${unicas.length} oficinas × ` +
          `${jornadas.length} jornada(s) × ${fechas.length} día(s)) y el máximo es ` +
          `${CAMBIOS_MAXIMOS}. Acota el rango de fechas o hazlo en tandas: un cambio ` +
          `que nadie puede revisar entero no se hace desde el chat.`,
      );
    }

    return unicas;
  }

  /**
   * Una oficina con todas las jornadas que se le pidieron.
   *
   * Una que no se puede resolver se anota y **no arrastra a las demás**:
   * cerrar tres almacenes y que el segundo esté mal escrito no puede dejar los
   * otros dos sin tocar y sin explicación.
   */
  private async editarUnaOficina(
    codigo: string,
    dto: Pedido,
    jornadas: Array<string | undefined>,
    fechas: string[],
    pais: string,
    fallos: unknown[],
  ): Promise<OficinaEditada> {
    // En despacho el código es un operador, y "90 min" es el 1130. En picking
    // es un almacén: otro catálogo, donde el alias no significa nada.
    const resuelto = dto.tipo === 'despacho' ? resolverAliasOpl(codigo) : codigo;

    const agendas: AgendaEditada[] = [];

    for (const jornada of jornadas) {
      const uno = { ...dto, codigo: resuelto, servicio: jornada };

      try {
        // Una jornada puede resolver a varias agendas cuando se pidió "todas"
        // A tres bandas y no con un ternario: con dos tipos el "si no,
        // despacho" era correcto; con tres, un valor nuevo se colaría en la
        // rama de despacho sin que nada lo dijera
        const porTipo = {
          picking: () => this.editarPicking(uno, pais, fechas),
          despacho: () => this.editarDespacho(uno, pais, fechas),
          recepcion: () => this.editarRecepcion(uno, pais, fechas),
        };

        agendas.push(...(await porTipo[dto.tipo]()));
      } catch (e) {
        fallos.push(e);
        agendas.push({
          agenda: jornada ?? '(sin indicar)',
          dias: [],
          error: motivoDelFallo(e, 'No se pudo resolver esta jornada'),
        });
      }
    }

    return { oficina: resuelto, agendas };
  }

  /**
   * Las jornadas de una petición.
   *
   * Llegan por coma en `servicio`, que es donde el picking identifica la
   * agenda. En despacho la agenda se nombra con `zona` y `agenda`, así que ahí
   * es siempre una: no hay lista que partir.
   */
  private jornadasPedidas(dto: EditarCapacidadDto): Array<string | undefined> {
    if (dto.tipo !== 'picking' || !dto.servicio?.trim()) return [dto.servicio];

    const unicas = partirListaUnica(dto.servicio);

    if (unicas.length > JORNADAS_MAXIMAS) {
      throw new BadRequestException(
        `Son ${unicas.length} jornadas y el máximo por vez es ${JORNADAS_MAXIMAS}. ` +
          `Si lo que quieres es cerrar el CD entero, usa la herramienta del CD.`,
      );
    }

    return unicas;
  }

  // ---------- Picking: almacén → agenda → días ----------

  private async editarPicking(dto: Pedido, pais: string, fechas: string[]): Promise<AgendaEditada[]> {
    // Primero se resuelve y se lee cada agenda, sin escribir nada: así, con los
    // ids guardados, un fallo deja repetirlo con lo de Ripley. "Todas" y los
    // ítems de un atajo listan siempre en Ripley (una agenda nueva no estaría)
    const leidas = await conListados(
      this.ids,
      'picking',
      pais,
      !esTodas(dto.agenda) && !dto.delAtajo,
      async (l) => {
        const todas = await l.de(`agendas|${dto.codigo}`, () => this.picking.listarAgendasPorOficina(dto.codigo, pais));
        const salida = [];
        for (const agenda of this.elegirPicking(dto, pais, todas))
          salida.push({
            agenda,
            capacidades: await this.picking.obtener(agenda.scheduleId, isoToRipleyDate(fechas[0]), pais),
          });
        return salida;
      },
      this.logger,
    );

    const salida: AgendaEditada[] = [];

    for (const { agenda, capacidades } of leidas) {
      // Se lee una vez por agenda: Ripley devuelve la agenda entera desde esa
      // fecha, y escribir un día no cambia el estado de los otros
      const porFecha = new Map((capacidades?.capacityByDayArray ?? []).map((x) => [soloFecha(x.day), x]));

      const dias = await this.recorrer(fechas, porFecha, dto, (dia, cambio) =>
        this.picking.actualizar(
          agenda.scheduleId,
          { day: dia.day, assigned: cambio.asignado, active: cambio.activa },
          pais,
        ),
      );

      salida.push({
        agenda: `${agenda.typeOfService} - ${agenda.nombre}`,
        dias,
      });
    }

    return salida;
  }

  /** Las agendas de picking a las que va el cambio, entre las del almacén */
  private elegirPicking<T extends { nombre: string; typeOfService: string; vigenteHasta: string | null }>(
    dto: Pedido,
    pais: string,
    todas: T[],
  ): T[] {
    const utilizables = this.soloUtilizables(
      todas,
      comoFiltro(dto.agenda),
      (a) => a.nombre,
      hoyEnPais(pais),
      (a) => a.vigenteHasta,
    );

    // Un mismo tipo de servicio puede repetirse en varias agendas del almacén,
    // así que el nombre también filtra. Sin él no había forma de desempatar y
    // la petición se quedaba en bucle: el agente preguntaba cuál y no tenía
    // dónde mandar la respuesta.
    const candidatas = this.filtrar(utilizables, [
      [comoFiltro(dto.servicio), (a) => a.typeOfService],
      [comoFiltro(dto.agenda), (a) => a.nombre],
    ]);

    return this.seleccionar(
      candidatas,
      utilizables,
      (a) => `${a.typeOfService} (${a.nombre})`,
      `el almacén ${dto.codigo}`,
      'el servicio',
      'agenda',
      esTodas(dto.agenda) || !!dto.delAtajo,
    );
  }

  // ---------- Despacho: operador → zona → agenda → días ----------

  private async editarDespacho(dto: Pedido, pais: string, fechas: string[]): Promise<AgendaEditada[]> {
    // Como en picking: se resuelve y se lee todo antes de escribir
    const leidas = await conListados(
      this.ids,
      'despacho',
      pais,
      !esTodas(dto.zona) && !esTodas(dto.agenda) && !dto.delAtajo,
      (l) =>
        this.leerDespacho(dto, pais, fechas, {
          zonas: () => l.de(`zonas|${dto.codigo}`, () => this.despacho.listarZonas(dto.codigo, pais)),
          agendas: (zoneId) => l.de(`agendas|${zoneId}`, () => this.despacho.listarAgendas(zoneId, pais)),
        }),
      this.logger,
    );

    const salida: AgendaEditada[] = [];

    for (const { zona, agenda, detalle } of leidas) {
      const porFecha = new Map(detalle.map((x) => [ripleyDateToIso(x.date), x]));

      const dias = await this.recorrer(fechas, porFecha, dto, (dia, cambio) =>
        this.despacho.actualizar(
          dto.codigo,
          zona.zoneId,
          agenda.mainScheduleId,
          {
            date: dia.date,
            assigned: cambio.asignado,
            active: cambio.activa,
          },
          pais,
        ),
      );

      salida.push({ agenda: agenda.nombre, zona: zona.nombre, dias });
    }

    return salida;
  }

  /** Las agendas de despacho a las que va el cambio, con sus días leídos */
  private async leerDespacho(
    dto: Pedido,
    pais: string,
    fechas: string[],
    listar: {
      zonas: () => ReturnType<DespachoService['listarZonas']>;
      agendas: (zoneId: string) => ReturnType<DespachoService['listarAgendas']>;
    },
  ) {
    const zonas = await listar.zonas();

    // Pedir "todas" las agendas de un operador que tiene varias zonas alcanza
    // también a las zonas: es lo que significa "a todos" cuando lo dice quien
    // acaba de ver la lista entera
    const zonasElegidas = this.seleccionar(
      this.filtrar(zonas, [[comoFiltro(dto.zona), (z) => z.nombre]]),
      zonas,
      (z) => z.nombre,
      `el operador ${dto.codigo}`,
      'la zona',
      'zona',
      esTodas(dto.zona) || esTodas(dto.agenda) || !!dto.delAtajo,
    );

    const salida = [];

    for (const zona of zonasElegidas) {
      const agendas = this.soloUtilizables(
        await listar.agendas(zona.zoneId),
        comoFiltro(dto.agenda),
        (a) => a.nombre,
        hoyEnPais(pais),
      );

      const elegidas = this.seleccionar(
        this.filtrar(agendas, [[comoFiltro(dto.agenda), (a) => a.nombre]]),
        agendas,
        (a) => a.nombre,
        `la zona ${zona.nombre}`,
        'la agenda',
        'agenda',
        esTodas(dto.agenda) || !!dto.delAtajo,
      );

      for (const agenda of elegidas) {
        const { dias: detalle } = await this.despacho.buscarCapacidades(
          agenda.mainScheduleId,
          isoToRipleyDate(fechas[0]),
          pais,
        );

        salida.push({ zona, agenda, detalle });
      }
    }

    return salida;
  }

  // ---------- Recepción: oficina → agenda → días ----------

  /**
   * La misma forma que picking, con una diferencia que se nota en un rango: la
   * agenda se resuelve **una vez** y después solo se escriben los días. Sin
   * eso, treinta y un días eran treinta y una relecturas de una respuesta que
   * trae dos mil días por agenda.
   */
  private async editarRecepcion(dto: Pedido, pais: string, fechas: string[]): Promise<AgendaEditada[]> {
    const todas = await this.recepcion.listarAgendasPorOficina(dto.codigo, pais);

    const utilizables = this.soloUtilizables(
      todas,
      comoFiltro(dto.agenda),
      (a) => a.nombre,
      hoyEnPais(pais),
      (a) => a.vigenteHasta,
    );

    const candidatas = this.filtrar(utilizables, [
      [comoFiltro(dto.servicio), (a) => a.typeOfService],
      [comoFiltro(dto.agenda), (a) => a.nombre],
    ]);

    const elegidas = this.seleccionar(
      candidatas,
      utilizables,
      (a) => `${a.typeOfService} (${a.nombre})`,
      `la oficina ${dto.codigo}`,
      'el servicio',
      'agenda',
      esTodas(dto.agenda) || !!dto.delAtajo,
    );

    const salida: AgendaEditada[] = [];

    for (const agenda of elegidas) {
      // Una vez por agenda, no una por día
      const preparada = await this.recepcion.prepararAgenda(dto.codigo, agenda.scheduleId, pais);

      const { dias: detalle } = await this.recepcion.buscarCapacidades(
        dto.codigo,
        undefined,
        isoToRipleyDate(fechas[0]),
        pais,
        undefined,
        agenda.scheduleId,
      );

      const porFecha = new Map(detalle.map((x) => [soloFecha(x.day), x]));

      const dias = await this.recorrer(fechas, porFecha, dto, (dia, cambio) =>
        this.recepcion.guardarDia(preparada, { day: dia.day, assigned: cambio.asignado, active: cambio.activa }, pais),
      );

      salida.push({
        agenda: `${agenda.typeOfService} - ${agenda.nombre}`,
        dias,
      });
    }

    return salida;
  }

  // ---------- El recorrido de los días ----------

  /**
   * Escribe día a día, secuencialmente y sin abortar al primer tropiezo.
   *
   * Secuencial a propósito: son escrituras contra la API corporativa y no
   * conviene lanzarlas en paralelo. Un rango de un mes son treinta y una, que
   * es lento pero acotado.
   */
  private async recorrer<
    T extends {
      active: boolean;
      assigned: number | string;
      occupied: number | string;
    },
  >(
    fechas: string[],
    porFecha: Map<string, T>,
    dto: CambioPedido,
    escribir: (dia: T, cambio: { asignado: number; activa: boolean }) => Promise<unknown>,
  ): Promise<DiaEditado[]> {
    const dias: DiaEditado[] = [];

    for (const fecha of fechas) {
      const dia = porFecha.get(fecha);

      if (!dia) {
        dias.push({
          fecha,
          antes: null,
          despues: null,
          error: SIN_CONFIGURAR,
        });
        continue;
      }

      const antes = this.estado(fecha, dia.active, Number(dia.assigned), Number(dia.occupied));

      try {
        const cambio = this.resolverCambio(dto, antes);
        await escribir(dia, cambio);

        dias.push({
          fecha,
          antes,
          despues: this.estado(fecha, cambio.activa, cambio.asignado, antes.ocupado),
        });
      } catch (e) {
        dias.push({ fecha, antes, despues: null, error: (e as Error).message });
      }
    }

    return dias;
  }

  // ---------- Reglas ----------

  /** Los días del rango, ya validados. Sin `hasta`, uno solo. */
  private diasDelRango(dto: RangoPedido, pais: string): string[] {
    const desde = dto.fecha;
    const hasta = dto.hasta?.trim() || desde;

    if (hasta < desde) {
      throw new BadRequestException(`El rango va al revés: ${desde} es posterior a ${hasta}.`);
    }

    this.exigirFechaUtil(desde, pais);
    this.exigirFechaUtil(hasta, pais);

    const fechas: string[] = [];
    for (let f = desde; f <= hasta; f = sumarDias(f, 1)) fechas.push(f);

    if (fechas.length > MAXIMO_DIAS) {
      throw new BadRequestException(
        `El rango son ${fechas.length} días y el máximo por vez es ${MAXIMO_DIAS}. Pártelo en tramos.`,
      );
    }

    return fechas;
  }

  /**
   * Deja fuera las agendas marcadas como no funcionales.
   *
   * Si alguien nombra una a propósito, no se filtra en silencio: se rechaza
   * diciendo por qué. Dejar pasar el cambio sería escribir en una agenda que la
   * operación tiene por muerta, y no dar explicación sería peor: el usuario
   * vería "no la encontré" para algo que está en su lista.
   */
  private soloUtilizables<T>(
    agendas: T[],
    pedida: string | undefined,
    nombreDe: (item: T) => string | null | undefined,
    hoy: string,
    // Solo picking trae la vigencia; despacho no la expone y no filtra por ella
    vigenciaDe: (item: T) => string | null | undefined = () => null,
  ): T[] {
    const termino = pedida?.trim().toLowerCase();

    if (termino && NO_FUNCIONAL.test(termino)) {
      throw new BadRequestException(
        'Esa agenda está marcada como NO FUNCIONAL: no se edita desde el chat. ' +
          'Si de verdad hay que tocarla, se hace desde el panel.',
      );
    }

    return agendas.filter((a) => !NO_FUNCIONAL.test(nombreDe(a) ?? '') && !this.vencida(vigenciaDe(a), hoy));
  }

  /**
   * Una agenda cuya vigencia terminó tampoco se edita.
   *
   * Es mejor señal que el nombre porque es un dato y no un rótulo: las cuatro
   * agendas RC apartadas del 20026 vencieron el 31-12-2025 mientras las que se
   * usan llegan a 2030. El nombre se queda igualmente, porque hay alguna
   * rotulada "NO FUNCIONAL" que aún no ha vencido: ninguna de las dos señales
   * basta sola.
   */
  private vencida(vigenteHasta: string | null | undefined, hoy: string): boolean {
    return !!vigenteHasta && vigenteHasta < hoy;
  }

  /**
   * Aplica los filtros que vengan; los que no vengan no filtran.
   *
   * La regla de "lo exacto gana sobre lo parecido" vive en `filtrarPorNombre`,
   * compartida con la consulta: estaba aquí dentro y el otro lado seguía con un
   * `includes` suelto, con el que una zona que es prefijo de otra traía las dos.
   */
  private filtrar<T>(lista: T[], filtros: Array<[string | undefined, (item: T) => string | null | undefined]>): T[] {
    return filtros.reduce((quedan, [buscado, de]) => filtrarPorNombre(quedan, buscado, de), lista);
  }

  /**
   * Exactamente una, o se para.
   *
   * El mensaje lleva los candidatos **que quedaron tras filtrar**, no el
   * catálogo entero: listar las doce agendas del almacén cuando cinco encajan
   * no ayuda a elegir, confunde.
   */
  private seleccionar<T>(
    candidatos: T[],
    todos: T[],
    etiqueta: (item: T) => string,
    donde: string,
    que: string,
    campo: string,
    quiereTodas: boolean,
  ): T[] {
    if (candidatos.length === 1) return candidatos;

    if (!candidatos.length) {
      throw new NotFoundException(
        `No encontré ${que} que pides en ${donde}. Las opciones son: ${todos.map(etiqueta).join(', ') || 'ninguna'}`,
      );
    }

    // Varias, y lo pidieron a propósito
    if (quiereTodas) return candidatos;

    // **El campo va explícito.** Antes decía siempre "agenda", aunque lo
    // ambiguo fuera la zona: el agente obedecía, mandaba el nombre de la zona
    // en "agenda", el filtro de zona seguía vacío y la petición se quedaba en
    // bucle pidiendo exactamente lo mismo una y otra vez.
    throw new BadRequestException(
      `Hay ${candidatos.length} opciones en ${donde} y no voy a elegir por ti. ` +
        `Repite indicando el nombre exacto en "${campo}", o pon "${campo}": "todas" ` +
        `para tocarlas todas. Las opciones son: ${candidatos.map(etiqueta).join(', ')}`,
    );
  }

  /** Lo que no se indica se deja como estaba, no se inventa */
  private resolverCambio(dto: CambioPedido, antes: EstadoDia) {
    // "La disponibilidad en 30" es lo ocupado de ESE día más 30
    const asignado = dto.disponible !== undefined ? antes.ocupado + dto.disponible : (dto.asignado ?? antes.asignado);
    const activa = dto.activa ?? antes.activo;

    if (asignado < antes.ocupado) {
      throw new BadRequestException(
        `No puedo dejar el asignado en ${asignado}: ese día ya tiene ${antes.ocupado} ocupados y quedaría sobrevendido. ` +
          `Si lo que quieres es cerrar el día, usa activa: false.`,
      );
    }

    if (asignado === antes.asignado && activa === antes.activo) {
      throw new BadRequestException(
        `Ya estaba así (asignado ${antes.asignado}, ${antes.activo ? 'activa' : 'inactiva'}).`,
      );
    }

    return { asignado, activa };
  }

  /** Ni ayer ni dentro de dos años */
  private exigirFechaUtil(fecha: string, pais: string): void {
    const hoy = hoyEnPais(pais);

    if (fecha < hoy) {
      throw new BadRequestException(`${fecha} ya pasó (hoy es ${hoy}). No se edita el pasado desde el chat.`);
    }

    const limite = `${Number(hoy.slice(0, 4)) + 1}${hoy.slice(4)}`;
    if (fecha > limite) {
      throw new BadRequestException(
        `${fecha} está a más de un año vista. Revisa la fecha: si es correcta, se hace desde el panel.`,
      );
    }
  }

  /**
   * Si no cambió ni un día, es un error y no una respuesta a medias.
   *
   * Devolver un 200 con todos los días fallidos deja al agente decidiendo si
   * eso fue un éxito, y decide que sí más veces de las que debería.
   */
  private exigirAlgunCambio(dias: DiaEditado[], agendas: AgendaEditada[], fallos: unknown[]): void {
    if (dias.some((d) => !d.error)) return;

    // Con un solo fallo se relanza su error tal cual, para no perder ni el
    // estado ni el texto que ya explicaba qué faltaba
    if (fallos.length === 1 && !dias.length) throw fallos[0];

    // Una agenda que ni se pudo resolver también es un motivo, y suele ser el
    // más útil: dice que el nombre estaba mal, no que el día no existiera
    const motivos = [
      ...new Set([...agendas.filter((a) => a.error).map((a) => a.error!), ...dias.map((d) => d.error!)]),
    ];

    const total = dias.length + agendas.filter((a) => a.error).length;

    const mensaje =
      total === 1 ? motivos[0]! : `No se cambió nada de lo ${total} pedido. Motivos: ${motivos.join(' · ')}`;

    // Si lo único que pasó es que esos días no existen en la agenda, es un
    // "no encontrado" y no una petición mal formada: el agente los traduce
    // distinto al contárselo al usuario.
    throw dias.length && dias.every((d) => d.error === SIN_CONFIGURAR)
      ? new NotFoundException(mensaje)
      : new BadRequestException(mensaje);
  }

  /**
   * El registro de uso guarda el conjunto, no el último día.
   *
   * Los services de picking y despacho anotan su propio cambio al escribir, y
   * en un rango cada uno pisa al anterior: sin esto, el historial diría que se
   * tocó un solo día.
   */
  private registrarEnAuditoria(resultado: { tipo: string; oficinas: OficinaEditada[] }): void {
    // Cada fila lleva su oficina: con varias, "agenda RC del día 2" no dice
    // de cuál almacén se está hablando, y deshacerlo exige saberlo
    const resumir = (lado: 'antes' | 'despues') =>
      resultado.oficinas.flatMap((o) =>
        o.agendas.flatMap((a) =>
          a.dias
            .filter((d) => !d.error)
            .map((d) => ({
              oficina: o.oficina,
              agenda: a.agenda,
              fecha: d.fecha,
              asignado: d[lado]?.asignado,
              activo: d[lado]?.activo,
            })),
        ),
      );

    this.auditoria.registrarCambio(
      { tipo: resultado.tipo, dias: resumir('antes') },
      { tipo: resultado.tipo, dias: resumir('despues') },
    );
  }

  private estado(fecha: string, activo: boolean, asignado: number, ocupado: number): EstadoDia {
    return {
      fecha,
      activo,
      asignado,
      ocupado,
      disponible: asignado - ocupado,
      uso: asignado > 0 ? Math.round((ocupado / asignado) * 100) : 0,
    };
  }
}
