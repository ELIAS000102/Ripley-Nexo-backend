import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CatalogosRipleyService, type TipoOficina } from '../ripley/catalogos.service.js';
import { RipleyHttpService } from '../ripley/ripley-http.service.js';
import { hoyEnPais } from '../nucleo/fechas.js';
import { SimularDto } from './dto/simular.dto.js';
import {
  Comuna,
  OfficeRow,
  RegionDetalle,
  RegionRow,
  RipleyListResponse,
  SimulacionPayload,
  SimulacionResponse,
  SkuResponse,
  SkuRow,
} from './interfaces/simulacion.interface.js';
import { tiempoAgregado } from './utils/tiempo-agregado.util.js';
import { comunasDeRegion } from './utils/comunas.util.js';

/**
 * Simula la fecha/hora de entrega de una venta antes de concretarla. Resuelve los
 * catálogos de entrada (SKU, oficinas, región/comuna) en paralelo, arma el payload
 * que exige el motor de Ripley y aplana la respuesta —muy anidada— a algo que el
 * frontend pueda pintar directamente.
 */
@Injectable()
export class SimulacionService {
  private readonly logger = new Logger(SimulacionService.name);

  constructor(
    private readonly ripley: RipleyHttpService,
    private readonly catalogos: CatalogosRipleyService,
  ) {}

  // ---------- Catálogos de entrada ----------

  /** Métodos de entrega con sus tipos de servicio */
  async listarMetodosEntrega(pais = 'PE') {
    const data = await this.ripley.get<any[]>(this.ripley.endpoint('delivery'), pais);

    return (Array.isArray(data) ? data : []).map((m) => ({
      code: m.code,
      nombre: m.description,
      servicios: (m.typeOfServices ?? []).map((s: any) => ({
        code: s.code,
        nombre: s.description ?? s.code,
      })),
    }));
  }

  /** Búsqueda incremental de oficinas; el tipo decide si son almacenes u OPL */
  private async buscarOficinas(q: string, pais: string, tipo: TipoOficina) {
    const filas = await this.catalogos.oficinas(pais, { q, tipo });

    return filas.map((o) => ({
      id: o.id,
      code: o.code,
      nombre: o.name ?? '',
    }));
  }

  buscarAlmacenes(q: string, pais = 'PE') {
    return this.buscarOficinas(q, pais, 'almacen');
  }

  buscarOpl(q: string, pais = 'PE') {
    return this.buscarOficinas(q, pais, 'opl');
  }

  /** Búsqueda incremental de productos */
  async buscarSku(q: string, pais = 'PE') {
    const data = await this.ripley.get<SkuResponse>(this.ripley.endpoint('sku'), pais, {
      q,
      isStoreProduct: true,
    });

    return (data?.rows ?? []).map((s) => ({
      sku: s.code,
      nombre: s.name,
      descripcion: s.description,
    }));
  }

  // ---------- Geografía ----------

  async listarRegiones(pais = 'PE') {
    const data = await this.ripley.get<RipleyListResponse<RegionRow>>(this.ripley.endpoint('regions'), pais);

    return (data?.rows ?? [])
      .map((r) => ({ id: r.id, nombre: r.name, code: r.code }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  /**
   * El detalle de una región trae provincias y distritos anidados.
   * Es una respuesta grande, así que no se devuelve cruda al cliente.
   */
  private async traerRegion(regionId: string, pais: string): Promise<RegionDetalle> {
    const region = await this.ripley.get<RegionDetalle>(`${this.ripley.endpoint('regions')}/${regionId}`, pais);

    if (!region?.id) {
      throw new NotFoundException(`No se encontró la región ${regionId}`);
    }
    return region;
  }

  async listarProvincias(regionId: string, pais = 'PE') {
    const region = await this.traerRegion(regionId, pais);

    return (region.provinces ?? [])
      .map((p) => ({ id: p.id, nombre: p.name, code: p.code }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  /**
   * Los distritos de una provincia o, sin provincia, todas las comunas de la
   * región: en Chile no hay provincias, se pasa de la región a la comuna.
   */
  async listarDistritos(regionId: string, provinciaId: string | undefined, pais = 'PE') {
    const region = await this.traerRegion(regionId, pais);
    let comunas = comunasDeRegion(region).map((x) => x.comuna);

    if (provinciaId?.trim()) {
      const provincia = (region.provinces ?? []).find((p) => p.id === provinciaId);
      if (!provincia) {
        throw new NotFoundException(`La provincia ${provinciaId} no pertenece a la región ${regionId}`);
      }
      comunas = provincia.communes ?? [];
    }

    return comunas
      .map((c) => ({ id: c.id, nombre: c.name, code: c.code }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  /**
   * Todos los distritos de una región, aplanados con su provincia (null en
   * Chile, que va de la región a la comuna).
   *
   * El detalle de la región trae el árbol entero en una sola respuesta, así que
   * quien necesite buscar varios distritos de la misma región puede pedir esto
   * una vez y filtrar en memoria, en lugar de traerse el árbol por cada
   * búsqueda. Importa cuando se resuelven once destinos seguidos.
   */
  async listarDistritosDeRegion(regionId: string, pais = 'PE') {
    const region = await this.traerRegion(regionId, pais);

    return comunasDeRegion(region).map(({ comuna: c, provincia }) => ({
      id: c.id,
      nombre: c.name,
      code: c.code,
      provincia,
    }));
  }

  /**
   * Busca distritos por nombre en toda la región, sin exigir la provincia.
   *
   * Devuelve todas las coincidencias: hay nombres de distrito repetidos entre
   * provincias, y quien llama decide si desempata o pregunta.
   */
  async buscarDistritosPorNombre(regionId: string, nombre: string, pais = 'PE') {
    const buscado = nombre.trim().toLowerCase();

    return (await this.listarDistritosDeRegion(regionId, pais)).filter((c) =>
      c.nombre?.toLowerCase().includes(buscado),
    );
  }

  /** Busca un distrito (o la comuna, en Chile) en todo el árbol, sin exigir la provincia */
  private buscarComuna(region: RegionDetalle, communeId: string): Comuna {
    const encontrada = comunasDeRegion(region).find((x) => x.comuna.id === communeId);
    if (encontrada) return encontrada.comuna;

    throw new NotFoundException(`La comuna o distrito ${communeId} no pertenece a la región ${region.name}`);
  }

  // ---------- Simulación ----------

  /** Detalle de una oficina por su id */
  private async traerOficina(id: string, pais: string): Promise<OfficeRow> {
    const oficina = await this.ripley.get<OfficeRow>(`${this.ripley.endpoint('offices')}/${id}`, pais);

    if (!oficina?.id) {
      throw new NotFoundException(`No se encontró la oficina ${id}`);
    }
    return oficina;
  }

  /**
   * El árbol de una región: sus provincias y sus distritos.
   *
   * Público para quien simula muchas veces seguidas —el reporte G12— y quiere
   * pedirlo una vez por región y no una por simulación.
   */
  regionDetalle(regionId: string, pais = 'PE'): Promise<RegionDetalle> {
    return this.traerRegion(regionId, pais);
  }

  /**
   * Cada producto necesita su bloque "type", que vive en el catálogo de SKU.
   * Público por lo mismo que `regionDetalle`.
   */
  async resolverProductos(productos: SimularDto['products'], pais: string): Promise<SimulacionPayload['products']> {
    return Promise.all(
      productos.map(async (p) => {
        const data = await this.ripley.get<SkuResponse>(this.ripley.endpoint('sku'), pais, {
          q: String(p.sku),
          isStoreProduct: true,
        });

        const encontrado: SkuRow | undefined = data?.rows?.find((s) => Number(s.code) === Number(p.sku));

        if (!encontrado) {
          throw new NotFoundException(`No se encontró el SKU ${p.sku}`);
        }

        return {
          sku: encontrado.code,
          // La API espera la cantidad como texto
          quantity: String(p.quantity),
          type: encontrado.type,
        };
      }),
    );
  }

  /** "2026-09-15" -> "15/09/2026" */
  private aFechaSimulador(iso: string): string {
    const [a, m, d] = iso.split('-');
    return `${d}/${m}/${a}`;
  }

  /** Hora actual en la zona del país */
  private horaEnPais(pais: string): string {
    const zona = pais.toUpperCase().trim() === 'CL' ? 'America/Santiago' : 'America/Lima';

    return new Intl.DateTimeFormat('es', {
      timeZone: zona,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
  }

  async simular(dto: SimularDto) {
    const pais = (dto.pais ?? 'PE').toUpperCase().trim();

    // Las consultas de contexto son independientes entre sí. El almacén solo
    // se resuelve si lo pidieron: sin él Ripley elige la fuente de stock.
    const [region, almacen, courier, productos] = await Promise.all([
      this.traerRegion(dto.regionId, pais),
      dto.warehouseId?.trim() ? this.traerOficina(dto.warehouseId, pais) : Promise.resolve(null),
      this.traerOficina(dto.courierId, pais),
      this.resolverProductos(dto.products, pais),
    ]);

    const comuna = this.buscarComuna(region, dto.communeId);

    return this.simularResuelto({
      pais,
      region,
      comuna,
      almacen,
      courier,
      productos,
      deliveryMethod: dto.deliveryMethod,
      typeOfServiceCode: dto.typeOfServiceCode,
      channelSales: dto.channelSales,
      stock: dto.stock,
      isCheckout: dto.isCheckout,
      useFreightEngineSimulation: dto.useFreightEngineSimulation,
      date: dto.date,
      hour: dto.hour,
    });
  }

  /**
   * La simulación con todo ya resuelto: región, distrito, oficinas y productos.
   *
   * `simular` resuelve esas cuatro piezas en cada llamada (cuatro lecturas antes
   * del POST). Quien simula muchas combinaciones seguidas —el G12 son unas 160—
   * las resuelve una vez y llama aquí: el payload y la respuesta son los mismos.
   */
  async simularResuelto(r: {
    pais: string;
    region: RegionDetalle;
    comuna: Comuna;
    almacen: Pick<OfficeRow, 'id' | 'code'> | null;
    courier: Pick<OfficeRow, 'id' | 'code'>;
    productos: SimulacionPayload['products'];
    deliveryMethod: string;
    typeOfServiceCode?: string | null;
    channelSales?: string;
    stock?: number;
    isCheckout?: boolean;
    useFreightEngineSimulation?: boolean;
    date?: string;
    hour?: string;
  }) {
    const { pais, region, comuna, almacen, courier } = r;

    const payload: SimulacionPayload = {
      products: r.productos,
      channelSales: r.channelSales ?? 'TVI',
      stock: r.stock ?? 2,
      isCheckout: r.isCheckout ?? false,
      useFreightEngineSimulation: r.useFreightEngineSimulation ?? false,

      // Derivados del árbol geográfico
      commune: comuna.id,
      /*
       * El `identifier` y NO el `code`.
       *
       * Son el mismo número, pero el `identifier` lleva el cero de delante:
       * Bellavista es `code: "70102"` e `identifier: "070102"`. Coinciden solo
       * cuando el código de la región tiene dos cifras, y entonces esto parecía
       * funcionar: Lima es la 15, y Breña sale igual de los dos campos.
       *
       * Con una región de una cifra —Callao es la 7, y no es la única—
       * Ripley respondía "Comuna o distrito no existe en la base de datos",
       * porque busca por este campo y el `70102` sin el cero no está. Su propio
       * simulador manda el `identifier`.
       */
      localityCode: comuna.identifier || comuna.code,
      region,

      country: pais,
      warehouse: almacen?.id ?? null,
      courier: courier.id,
      pickupStoreCode: courier.code,

      deliveryMethod: r.deliveryMethod,
      // La cadena vacía se traduce a null: Ripley devuelve matriz vacía con
      // "" y la matriz completa con null, que es lo que se quiere al no filtrar.
      typeOfServiceCode: r.typeOfServiceCode?.trim() || null,
      date: r.date ?? this.aFechaSimulador(hoyEnPais(pais)),
      hour: r.hour ?? this.horaEnPais(pais),
    };

    this.logger.log(
      `Simulando ${r.deliveryMethod}/${r.typeOfServiceCode} — ${almacen?.code ?? 'sin almacén'} → ${courier.code} (${comuna.name})`,
    );

    // Simular no cambia nada en Ripley: es un POST que lee
    const respuesta = await this.ripley.postDeLectura<SimulacionResponse>(
      this.ripley.endpoint('simulator'),
      pais,
      payload,
    );

    return this.normalizar(respuesta, payload, comuna.name);
  }

  /** La respuesta viene muy anidada; se aplana a algo que el frontend pueda pintar */
  private normalizar(respuesta: SimulacionResponse, payload: SimulacionPayload, distrito: string) {
    const matriz = respuesta?.matrix?.[0];

    const resultados = Object.entries(matriz?.typeOfServices ?? {}).map(([code, servicio]) => ({
      typeOfService: code,
      agenda: servicio.scheduleName?.trim() ?? null,
      zona: servicio.zoneName?.trim() ?? null,
      opciones: (servicio.simulator ?? []).map((o) => {
        // Los pasos del cálculo, en orden, con la fecha que arrastra cada uno
        // y los días que suma a la entrega (Ripley no los manda: se calculan)
        const { pasos, diasTotales } = tiempoAgregado(o.saleDate, o.log);
        return {
          courier: o.courier,
          almacen: o.warehouse,
          horaCorte: o.cutTime,
          fechaVenta: o.saleDate,
          fechaEntrega: o.date,
          tamano: o.sizeCargo,
          bultos: o.countCargo,
          diasTotales,
          pasos,
          recorrido: o.fulfillment ?? [],
        };
      }),
    }));

    return {
      parametros: {
        pais: payload.country,
        deliveryMethod: payload.deliveryMethod,
        typeOfServiceCode: payload.typeOfServiceCode,
        fecha: payload.date,
        hora: payload.hour,
        distrito,
        almacen: payload.warehouse,
        pickupStoreCode: payload.pickupStoreCode,
      },
      deliveryMethod: matriz?.deliveryMethod ?? null,
      productos: matriz?.products ?? [],
      resultados,
      errores: matriz?.error ?? [],
      skusEnListaNegra: respuesta?.skusInBlacklist ?? [],
      mensaje: respuesta?.message ?? '',
    };
  }
}
