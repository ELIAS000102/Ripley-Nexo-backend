import { BadRequestException, Injectable } from '@nestjs/common';
import { GruposLeadtimeService, type FechasDeCodigo } from '../../lead_time/grupos.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { hoyEnPais } from '../../nucleo/fechas.js';
import { ConfiguracionReportesService } from '../comun/configuracion-reportes.service.js';
import { ConfiguracionG12Service } from './configuracion-g12.service.js';
import { CuadrosG12Service } from './cuadros-g12.service.js';
import { COMPONENTES_G12 } from './g12.componentes.js';
import type {
  ConfiguracionG12,
  ConfiguracionLeadTimeG12,
  CuadroLeadTimeG12,
  LeadTimeG12,
} from './interfaces/g12.interface.js';
import {
  compararFila,
  conteoVacio,
  contar,
  corteFijoDe,
  filasComparables,
  filasConSimulacion,
  normalizarConfiguracionLeadTime,
  simulacionDeLaFila,
  ventaDe,
} from './leadtime-g12.js';

/** Dónde se guarda la configuración propia de Lead time: su fila en `reportes` */
const TIPO_CONFIGURACION = 'g12_leadtime';

/** Los cuadros con simulación: los únicos que se comparan */
const CON_SIMULACION = COMPONENTES_G12.filter((d) => d.tipos.includes('simulacion'));

/**
 * El apartado "Lead Time" del G12: las fechas del simulador de cada cuadro
 * contra las teóricas del grupo de Lead time vinculado (ver `leadtime-g12.ts`).
 *
 * Se calcula al pedirlo con lo que ya está guardado —los cuadros generados y
 * las matrices o mallas— y no va a Ripley: cambiar el grupo de un cuadro, o
 * cargar una matriz nueva, se ve al momento sin actualizar el G12.
 */
@Injectable()
export class LeadTimeG12Service {
  constructor(
    private readonly configuracion: ConfiguracionG12Service,
    private readonly cuadros: CuadrosG12Service,
    private readonly grupos: GruposLeadtimeService,
    private readonly configuraciones: ConfiguracionReportesService,
  ) {}

  async comparar(pais: string): Promise<LeadTimeG12> {
    const [config, guardados, grupos, propia] = await Promise.all([
      this.configuracion.configuracion(pais),
      this.cuadros.todos(pais),
      this.grupos.delPais(pais),
      this.configuraciones.leer<ConfiguracionLeadTimeG12>(TIPO_CONFIGURACION, pais),
    ]);
    const cortes = propia.configuracion;

    // El cálculo de un grupo para un día de venta, una sola vez aunque lo pidan varios cuadros
    const calculos = new Map<string, Promise<FechasDeCodigo[] | string>>();
    const teoricas = (id: string, venta: string) => {
      const clave = `${id}|${venta}`;
      if (!calculos.has(clave))
        calculos.set(
          clave,
          this.grupos.calcular(id, venta).then(
            (r) => r.filas,
            (e: Error) => `No se pudo calcular el Lead time: ${e.message}`,
          ),
        );
      return calculos.get(clave)!;
    };

    const cuadros = await Promise.all(
      CON_SIMULACION.map(async (def): Promise<CuadroLeadTimeG12> => {
        const id = config.componentes.find((c) => c.clave === def.clave)?.grupoLeadtimeId ?? null;
        const guardado = guardados.get(def.clave);
        const cuadro: CuadroLeadTimeG12 = {
          clave: def.clave,
          titulo: def.titulo,
          grupo: null,
          hoy: guardado?.hoy ?? null,
          generado: guardado?.generado ?? null,
          conteo: conteoVacio(),
          filas: [],
          aviso: null,
        };
        if (!id) return { ...cuadro, aviso: 'Sin grupo de Lead time: vincúlalo en Configuración.' };
        const grupo = grupos.find((g) => g.id === id);
        if (!grupo)
          return { ...cuadro, aviso: 'El grupo de Lead time vinculado ya no existe: elige otro en Configuración.' };
        cuadro.grupo = { id: grupo.id, nombre: grupo.nombre, tipo: grupo.tipo };
        if (!guardado) return { ...cuadro, aviso: 'Todavía no se ha generado: actualiza el G12.' };

        const filas = filasComparables(guardado.componente.filas);
        cuadro.filas = await Promise.all(
          filas.map(async (f) => {
            const corteFijo = corteFijoDe(cortes, def.clave, f.nombre);
            const { venta } = ventaDe(simulacionDeLaFila(f), pais, guardado.generado, corteFijo);
            return compararFila(f, pais, guardado.generado, grupo, await teoricas(grupo.id, venta), corteFijo);
          }),
        );
        cuadro.conteo = contar(cuadro.filas);
        if (!filas.length) cuadro.aviso = 'El cuadro no tiene filas con simulación.';
        return cuadro;
      }),
    );

    return { pais, hoy: hoyEnPais(pais), calculado: new Date().toISOString(), cuadros };
  }

  // ───────── Su configuración propia: la hora de corte por cuadro o por fila ─────────

  /** Los cuadros con simulación y sus filas, de la configuración del G12: lo que se puede configurar */
  private cuadrosConfigurables(config: ConfiguracionG12) {
    return CON_SIMULACION.map((def) => ({
      clave: def.clave,
      titulo: def.titulo,
      filas: filasConSimulacion(config.componentes.find((c) => c.clave === def.clave)),
    }));
  }

  /** GET: lo guardado (sin ninguna, vacía), quién y cuándo, y los cuadros con sus filas para elegir */
  async leerConfiguracion(pais: string) {
    const [config, guardada] = await Promise.all([
      this.configuracion.configuracion(pais),
      this.configuraciones.leer<ConfiguracionLeadTimeG12>(TIPO_CONFIGURACION, pais),
    ]);
    return {
      pais,
      configuracion: guardada.configuracion ?? { cuadros: [] },
      actualizadoPor: guardada.actualizadoPor,
      actualizadoEn: guardada.actualizadoEn,
      cuadros: this.cuadrosConfigurables(config),
    };
  }

  /**
   * PUT: la reemplaza entera. Con `version` (el actualizadoEn que se leyó), 409
   * si otra persona guardó después. No toca la configuración del G12 ni lo
   * generado: el apartado se calcula al pedirlo.
   */
  async guardarConfiguracion(
    pais: string,
    entrada: ConfiguracionLeadTimeG12,
    usuario: UsuarioAutenticado,
    version?: string,
  ) {
    const config = await this.configuracion.configuracion(pais);
    const { configuracion, errores } = normalizarConfiguracionLeadTime(entrada, this.cuadrosConfigurables(config));
    if (errores.length) throw new BadRequestException(errores.slice(0, 25).join(' '));
    const actualizadoEn = await this.configuraciones.guardar(TIPO_CONFIGURACION, pais, configuracion, usuario, {
      esperado: version,
    });
    return { pais, configuracion, actualizadoEn };
  }
}
