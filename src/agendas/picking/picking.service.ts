import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import { CatalogosRipleyService } from '../../ripley/catalogos.service.js';
import { RipleyHttpService } from '../../ripley/ripley-http.service.js';
import { isoToRipleyDate, recortarDesde } from '../../ripley/utils/date.util.js';
import { soloFecha } from '../../nucleo/fechas.js';
import { resolverTipoDeAgenda, unicaPorServicio } from '../../ripley/utils/agenda.util.js';
import { ActualizarPickingBodyDto } from './dto/actualizar-picking.dto.js';
import { RipleyApiError } from '../../ripley/ripley.errors.js';
import { CapacitiesResponse, CapacityByDay, ScheduleConfig, ScheduleRow } from './interfaces/picking.interface.js';

/**
 * Agendas de picking de Ripley. Consulta capacidades por scheduleId y las actualiza
 * ("assigned"/"active") resolviendo el resto del payload — oficina, servicio y tipo
 * de agenda — contra los catálogos de la API corporativa, ya que el PUT los exige
 * completos aunque el cliente solo cambie dos campos.
 */
@Injectable()
export class PickingService {
  private readonly logger = new Logger(PickingService.name);

  constructor(
    private readonly catalogos: CatalogosRipleyService,
    private readonly ripley: RipleyHttpService,
    private readonly contexto: ContextoPeticion,
  ) {}

  // ---------- Paso 1: capacidades ----------

  /** GET de capacidades de una agenda desde una fecha (DD-MM-YYYY) */
  async obtener(scheduleId: string, from?: string, pais = 'PE'): Promise<CapacitiesResponse> {
    this.logger.log(`Consultando capacidades de picking ${scheduleId} (${pais})`);

    return this.catalogos.capacidadesDePicking(scheduleId, pais, from);
  }

  // ---------- Pasos 2, 3 y 4: catálogos ----------

  /** Busca la agenda del almacén que contiene este scheduleId */
  private async buscarAgenda(scheduleId: string, warehouseId: string, pais: string): Promise<ScheduleRow> {
    const agendas = await this.catalogos.agendasDePicking(warehouseId, pais);

    const agenda = agendas.find((row) => row.capacities?.some((c) => c.capacityId === scheduleId));

    if (!agenda) {
      throw new NotFoundException(`No se encontró la agenda de picking para el scheduleId ${scheduleId}`);
    }

    return agenda;
  }

  /** Traduce el id de servicio a su código: "62b380..." -> "S" */
  private async buscarCodigoServicio(serviceId: string, pais: string): Promise<string> {
    const servicios = await this.catalogos.servicios(pais);
    const servicio = servicios.find((s) => s.id === serviceId);

    if (!servicio?.code) {
      throw new NotFoundException(`No se encontró el servicio ${serviceId} en el catálogo`);
    }

    return servicio.code;
  }

  /** Traduce el id de almacén a su código de oficina: "5dd808..." -> "20026" */
  private async buscarCodigoOficina(warehouseId: string, pais: string): Promise<string> {
    const filas = await this.catalogos.oficinas(pais, { id: warehouseId });
    const oficina = filas.find((o) => o.id === warehouseId);

    if (!oficina?.code) {
      throw new NotFoundException(`No se encontró la oficina del almacén ${warehouseId}`);
    }

    return oficina.code;
  }

  /** Arma el objeto "schedules" del PUT resolviendo todo contra la API */
  private async resolverConfig(
    scheduleId: string,
    capacidades: CapacitiesResponse,
    pais: string,
  ): Promise<ScheduleConfig> {
    const warehouseId = capacidades.warehouse;
    const serviceId = capacidades.services?.[0];

    if (!serviceId) {
      throw new BadGatewayException(`La agenda ${scheduleId} no tiene servicios asociados`);
    }

    // Los tres catálogos son independientes: se consultan en paralelo
    const [agenda, typeOfService, idOffice] = await Promise.all([
      this.buscarAgenda(scheduleId, warehouseId, pais),
      this.buscarCodigoServicio(serviceId, pais),
      this.buscarCodigoOficina(warehouseId, pais),
    ]);

    const config: ScheduleConfig = {
      country: pais.toUpperCase().trim(),
      idOffice,
      type: resolverTipoDeAgenda(agenda.type),
      typeOfService,
      unitMeasure: agenda.unitMeasure,
    };

    this.logger.log(`Agenda resuelta: "${agenda.name}" -> ${JSON.stringify(config)}`);

    return config;
  }

  // ---------- Paso 5: escritura ----------

  /** Actualiza solo "assigned" y "active" de un día puntual */
  async actualizar(scheduleId: string, body: ActualizarPickingBodyDto, pais = 'PE') {
    const { day, assigned, active } = body;
    return (await this.cambiarDia(scheduleId, day, { assigned, active }, pais)).respuesta;
  }

  /**
   * Cambia el asignado, el activo o los dos de un día (`day`: YYYY-MM-DD o ISO).
   * Lo que no se cambia se queda como está en Ripley. Devuelve el día como
   * estaba, como queda y lo que respondió Ripley.
   *
   * `sumar` suma (o resta) al asignado que tiene el día en Ripley en ese
   * momento, en vez de fijarlo. Con `desactivarEnNegativo`, si el asignado
   * queda por debajo de lo utilizado el día se manda desactivado.
   */
  async cambiarDia(
    scheduleId: string,
    day: string,
    cambio: { assigned?: number; sumar?: number; active?: boolean },
    pais = 'PE',
    opciones: { sinNegativo?: boolean; desactivarEnNegativo?: boolean } = {},
  ): Promise<{ antes: CapacityByDay; despues: CapacityByDay; respuesta: unknown }> {
    // 1. Estado actual: day exacto, occupied, warehouse y servicio
    const actual = await this.obtener(scheduleId, isoToRipleyDate(day), pais);
    const dias = actual?.capacityByDayArray;

    if (!Array.isArray(dias)) {
      throw new BadGatewayException('No se pudo obtener el estado actual de la agenda de picking');
    }

    // Compara solo YYYY-MM-DD: Ripley devuelve el día a las 00:00:00.000Z
    const diaActual = dias.find((d) => soloFecha(d.day) === soloFecha(day));

    if (!diaActual) {
      this.logger.warn(`Días disponibles: ${dias.map((d) => d.day).join(', ')}`);
      throw new NotFoundException(`No se encontró el día ${soloFecha(day)} en la agenda ${scheduleId}`);
    }

    // Lo que se manda: solo assigned y active provienen del usuario
    const assigned =
      cambio.assigned ??
      (cambio.sumar !== undefined
        ? Number(diaActual.assigned ?? 0) + cambio.sumar
        : Number(diaActual.assigned ?? 0));
    // Ripley no enciende un día en negativo (más utilizado que asignado): se dice antes de mandarlo
    const ocupado = Number(diaActual.occupied ?? 0);
    const active = opciones.desactivarEnNegativo && assigned < ocupado ? false : (cambio.active ?? !!diaActual.active);
    if (opciones.sinNegativo && active && !diaActual.active && assigned < ocupado)
      throw new BadRequestException(
        `El día está en negativo (${ocupado} utilizado y ${assigned} asignado) y así Ripley no lo activa: sube el asignado a ${ocupado} o más.`,
      );

    // 2-4. Configuración resuelta desde los catálogos
    const schedule = await this.resolverConfig(scheduleId, actual, pais);

    const payload = {
      capacities: [
        {
          day: diaActual.day,
          occupied: diaActual.occupied,
          assigned,
          active,
        },
      ],
      schedules: [schedule],
    };

    // Para el registro de cambios: cómo estaba el día y cómo queda
    this.contexto.registrarCambio(
      {
        scheduleId,
        day: diaActual.day,
        assigned: diaActual.assigned,
        active: diaActual.active,
        occupied: diaActual.occupied,
      },
      { scheduleId, day: diaActual.day, assigned, active },
    );

    this.logger.log(`Actualizando picking ${scheduleId} — día ${diaActual.day}`);

    const respuesta = await this.ripley.put(
      `${this.ripley.endpoint('capacitiesPicking')}/${scheduleId}`,
      pais,
      payload,
    );
    return { antes: diaActual, despues: { ...diaActual, assigned, active }, respuesta };
  }

  // ---------- Búsqueda por oficina y servicio ----------

  /** Lista de oficinas disponibles, para poblar el selector */
  async listarOficinas(pais = 'PE') {
    const filas = await this.catalogos.oficinas(pais, { tipo: 'almacen' });

    return filas.map((o) => ({ code: o.code, name: o.name ?? '' }));
  }

  /**
   * Agendas de una oficina con su tipo de servicio ya resuelto.
   *
   * Cada agenda se queda con la capacidad de **este** almacén, no con la
   * primera de su lista. Hoy las respuestas de Ripley traen una sola capacidad
   * por agenda y siempre la del almacén consultado, así que en la práctica da
   * el mismo resultado; se busca por almacén porque el campo admite varias y
   * quedarse con la primera sería quedarse con la de otro sitio. El reporte de
   * CDs ya lo hacía así.
   *
   * Sin recurrir a la de otro almacén si no la hay: una agenda sin capacidad
   * aquí no es usable aquí, y escribirla sería escribir donde nadie pidió. El
   * filtro de abajo la deja fuera.
   *
   * Ojo: esto **no** es lo que hacía que el panel enseñara cinco agendas con
   * el mismo identificador. Eso pasaba al buscar la agenda por su tipo de
   * servicio, que varias comparten; está en `buscarCapacidades`.
   */
  async listarAgendasPorOficina(officeCode: string, pais = 'PE') {
    const oficina = await this.catalogos.oficinaPorCodigo(officeCode, pais, 'almacen');

    const [agendas, servicios] = await Promise.all([
      this.catalogos.agendasDePicking(oficina.id, pais),
      this.catalogos.mapaServicios(pais),
    ]);

    return agendas
      .map((a) => ({
        scheduleId: a.capacities?.find((c) => c.warehouseId === oficina.id)?.capacityId,
        nombre: a.name,
        typeOfService: servicios.get(a.services?.[0]) ?? null,
        unitMeasure: a.unitMeasure,
        activa: a.active,
        vigenteHasta: a.validityEnd ? soloFecha(a.validityEnd) : null,
      }))
      .filter(
        // Es una guarda de tipo y no un filtro a secas para que quien la use
        // no tenga que volver a comprobar que hay scheduleId: la lista solo
        // trae agendas usables en este almacén.
        (a): a is typeof a & { scheduleId: string; typeOfService: string } => !!a.scheduleId && !!a.typeOfService,
      );
  }

  /**
   * Capacidades de una agenda concreta de la oficina.
   *
   * **El tipo de servicio no identifica una agenda.** Un almacén puede tener
   * varias con el mismo: el 20026 tiene cinco de servicio RC. Buscar por
   * servicio devolvía siempre la primera, así que elegir cualquiera de las
   * cinco en el panel enseñaba los días, el nombre y el identificador de la
   * misma, y guardar escribía sobre ella. Lo único que distingue una agenda de
   * otra es su `scheduleId`.
   *
   * `typeOfService` se sigue aceptando para quien solo tenga eso, pero ya no
   * elige cuando hay varias: dice cuáles son.
   */
  async buscarCapacidades(
    officeCode: string,
    typeOfService: string | undefined,
    from?: string,
    pais = 'PE',
    dias?: number,
    scheduleId?: string,
  ) {
    const agendas = await this.listarAgendasPorOficina(officeCode, pais);

    const agenda = scheduleId?.trim()
      ? agendas.find((a) => a.scheduleId === scheduleId.trim())
      : unicaPorServicio(agendas, typeOfService, officeCode);

    if (!agenda) {
      throw new NotFoundException(
        scheduleId?.trim()
          ? `La oficina ${officeCode} no tiene ninguna agenda de picking con ese identificador`
          : `La oficina ${officeCode} no tiene agenda de picking con servicio ${typeOfService}`,
      );
    }

    const todos = await this.diasDeLaAgenda(agenda.scheduleId, from, pais);

    return {
      agenda,
      dias: dias ? recortarDesde(todos, from, pais, dias, (d) => soloFecha(d.day)) : todos,
      aviso: todos.length ? undefined : 'Esta agenda no tiene capacidades configuradas.',
    };
  }

  /**
   * Los días de una agenda; sin capacidades creadas, ninguno.
   *
   * Ripley responde `404` cuando la agenda existe pero nunca se le crearon
   * capacidades —le pasa a las que están apartadas—, y eso no es un fallo: es
   * una agenda vacía. Antes subía hasta el manejador de excepciones, que
   * imprimía una traza por cada una y le devolvía un `500` al panel por
   * consultar algo que simplemente no tiene días.
   */
  private async diasDeLaAgenda(scheduleId: string, from: string | undefined, pais: string): Promise<CapacityByDay[]> {
    try {
      const capacidades = await this.obtener(scheduleId, from, pais);
      return capacidades?.capacityByDayArray ?? [];
    } catch (e) {
      if (e instanceof RipleyApiError && e.esNoEncontrado) return [];
      throw e;
    }
  }
}
