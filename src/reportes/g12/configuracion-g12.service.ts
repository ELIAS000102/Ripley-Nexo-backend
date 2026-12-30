import { BadRequestException, ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { GruposLeadtimeService } from '../../lead_time/grupos.service.js';
import { soloPalabras } from '../../nucleo/texto.js';
import { firmasDeConfiguracion, IdsG12Service } from './ids-g12.service.js';
import { solicitudesVacias } from './solicitudes-g12.js';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { ConfiguracionReportesService } from '../comun/configuracion-reportes.service.js';
import { configuracionAXlsx, xlsxAConfiguracion } from './configuracion-xlsx.js';
import { CuadrosG12Service } from './cuadros-g12.service.js';
import { HistorialG12Service } from './historial-g12.service.js';
import { COMPONENTE_ORACLE, COMPONENTES_G12, definicionDe } from './g12.componentes.js';
import { MonitoreoG12Service } from './monitoreo-g12.service.js';
import { SUBFLUJOS_ORACLE_POR_DEFECTO } from './g12.calculo.js';
import { configuracionVacia, normalizarConfiguracion, sinAjustesVencidos } from './g12.validacion.js';
import { hoyEnPais } from '../../nucleo/fechas.js';
import { conCuadrosPropuestos, proponer, sePropone } from './g12.derivados.js';
import type { GuardarConfiguracionG12Dto } from './dto/g12.dto.js';
import type { ClaveComponente, ConfiguracionG12 } from './interfaces/g12.interface.js';

/**
 * La configuración del G12, una por país, en la tabla `reportes` (tipo "g12").
 *
 * Se guarda entera de una vez, como la del reporte ST: los cuadros con sus
 * filas, sus bloques y sus ítems, y el resumen. Cada guardado queda en el
 * historial de cambios con cuántas filas e ítems tenía cada cuadro antes y
 * después.
 */
@Injectable()
export class ConfiguracionG12Service {
  private readonly logger = new Logger(ConfiguracionG12Service.name);

  constructor(
    private readonly configuraciones: ConfiguracionReportesService,
    private readonly auditoria: ContextoPeticion,
    private readonly cuadros: CuadrosG12Service,
    private readonly historial: HistorialG12Service,
    @Optional() private readonly ids?: IdsG12Service,
    @Optional() private readonly monitoreo?: MonitoreoG12Service,
    @Optional() private readonly gruposLeadtime?: GruposLeadtimeService,
  ) {}

  /** Los grupos de Lead time del país, para elegir con cuál se compara cada cuadro. [] si no se pueden leer */
  async gruposDeLeadtime(pais: string): Promise<Array<{ id: string; nombre: string; tipo: 'matriz' | 'malla' }>> {
    if (!this.gruposLeadtime) return [];
    try {
      return (await this.gruposLeadtime.delPais(pais)).map((g) => ({ id: g.id, nombre: g.nombre, tipo: g.tipo }));
    } catch (e) {
      this.logger.warn(`G12 de ${pais} sin los grupos de Lead time: ${(e as Error).message}`);
      return [];
    }
  }

  /**
   * Cuántos ítems de la configuración guardada tienen sus ids de Ripley
   * guardados, y cuántos se consultarán en la próxima actualización.
   */
  async resumenIds(
    pais: string,
  ): Promise<{ items: number; conIds: number; sinIds: number; consultadosEn: string | null }> {
    const config = await this.configuracion(pais);
    const firmas = firmasDeConfiguracion(config);
    const guardados = (await this.ids?.cargar(pais)) ?? new Map();
    const con = [...firmas].filter((f) => guardados.has(f));
    const fechas = con.map((f) => guardados.get(f)!.consultadoEn).sort();
    return {
      items: firmas.size,
      conIds: con.length,
      sinIds: firmas.size - con.length,
      consultadosEn: fechas.at(-1) ?? null,
    };
  }

  /**
   * "Volver a consultar los ids": olvida los guardados (de todo el país o de los
   * ítems de esos cuadros) y se consultan otra vez en la próxima actualización.
   * Sirve cuando en Ripley se crea una agenda nueva en una zona que ya está
   * configurada: con los ids guardados no se vería hasta cambiar el ítem.
   */
  async olvidarIds(pais: string, claves?: ClaveComponente[]): Promise<{ olvidados: number }> {
    if (!this.ids) return { olvidados: 0 };
    if (!claves?.length) return { olvidados: await this.ids.olvidar(pais) };
    const config = await this.configuracion(pais);
    const firmas = firmasDeConfiguracion({
      ...config,
      componentes: config.componentes.filter((c) => claves.includes(c.clave)),
    });
    return { olvidados: await this.ids.olvidar(pais, [...firmas]) };
  }

  /** La del país; sin guardar nunca, los cuadros vacíos y el resumen de siempre */
  async leer(pais: string) {
    const [fila, gruposLeadtime] = await Promise.all([
      this.configuraciones.leer<ConfiguracionG12>('g12', pais),
      this.gruposDeLeadtime(pais),
    ]);
    const { umbrales, ventanas } = solicitudesVacias();
    return {
      pais,
      actualizadoPor: fila.actualizadoPor,
      actualizadoEn: fila.actualizadoEn,
      configuracion: completar(fila.configuracion),
      // Los valores por defecto, para que el editor los enseñe sin tener su propia copia (2026-11-16)
      porDefecto: { solicitudes: { umbrales, ventanas }, subFlujosOracle: SUBFLUJOS_ORACLE_POR_DEFECTO },
      // Para el selector de cada cuadro con simulación (2026-12-03)
      gruposLeadtime,
    };
  }

  async configuracion(pais: string): Promise<ConfiguracionG12> {
    return (await this.leer(pais)).configuracion;
  }

  /**
   * Un Excel exportado (o editado a mano), leído y comprobado con las mismas
   * reglas que al guardar. No guarda nada: entra en el editor y se guarda con
   * "Guardar", después de revisarlo.
   */
  async importar(contenido: Buffer, pais = 'PE'): Promise<{ configuracion: ConfiguracionG12; errores: string[] }> {
    const leida = await xlsxAConfiguracion(contenido);
    const { configuracion, errores } = normalizarConfiguracion(leida.configuracion);
    // Un Excel viejo puede traer ajustes de cupo de días que ya pasaron
    const completa = completar(sinAjustesVencidos(configuracion, hoyEnPais(pais)), false);
    // Un Excel de antes del 2026-12-11 no trae la Site to store GV ni el DD Courrier BT: salen propuestos, no vacíos
    for (const def of COMPONENTES_G12.filter(sePropone)) {
      if (leida.configuracion.componentes?.some((c) => c.clave === def.clave)) continue;
      const i = completa.componentes.findIndex((c) => c.clave === def.clave);
      completa.componentes[i] = proponer(def, completa);
    }
    // Los grupos de Lead time van por nombre: aquí, a su id. Sin la hoja, el panel conserva los del editor
    if (leida.gruposLeadtime) {
      const grupos = await this.gruposDeLeadtime(pais);
      for (const [clave, nombre] of leida.gruposLeadtime) {
        const c = completa.componentes.find((x) => x.clave === clave)!;
        if (!definicionDe(clave).tipos.includes('simulacion')) continue;
        if (!nombre.trim()) {
          c.grupoLeadtimeId = null;
          continue;
        }
        const g = grupos.find((x) => soloPalabras(x.nombre) === soloPalabras(nombre));
        if (g) c.grupoLeadtimeId = g.id;
        else errores.push(`Lead time: no hay ningún grupo de Lead time llamado "${nombre}" en ${pais}.`);
      }
    }
    // Sin hoja de Solicitudes (un Excel de antes) no trae las suyas: el panel conserva las del editor
    return { configuracion: completa, errores: [...leida.errores, ...errores].slice(0, 50) };
  }

  /** La configuración que llega (la del editor, guardada o no) en un Excel */
  async exportar(dto: GuardarConfiguracionG12Dto, pais: string): Promise<Buffer> {
    const { configuracion } = normalizarConfiguracion(dto);
    // Con los ids de Ripley guardados de cada ítem, en sus columnas grises
    const ids = this.ids ? await this.ids.cargar(pais) : undefined;
    const grupos = new Map((await this.gruposDeLeadtime(pais)).map((g) => [g.id, g.nombre]));
    return configuracionAXlsx(completar(configuracion), pais, new Date(), ids, grupos);
  }

  /** `version`: cuándo se guardó la que se abrió; si alguien guardó después, 409 (salvo sin ella) */
  async guardar(pais: string, dto: GuardarConfiguracionG12Dto, usuario: UsuarioAutenticado, version?: string) {
    const normalizada = normalizarConfiguracion(dto);
    if (normalizada.errores.length) throw new BadRequestException(normalizada.errores.slice(0, 25).join(' '));
    // Los ajustes de cupo de días ya pasados no se guardan: no se arrastran
    const hoy = hoyEnPais(pais);
    const configuracion = sinAjustesVencidos(normalizada.configuracion, hoy);

    // Con una actualización en curso, sus tablas saldrían de dos configuraciones distintas
    const enCurso = await this.historial.enCurso(pais);
    if (enCurso) {
      throw new ConflictException(
        `${enCurso.usuarioEmail ?? 'Otra persona'} está actualizando el G12 de ${pais}: guarda la configuración cuando termine (tus cambios siguen en el editor).`,
      );
    }

    const anterior = await this.configuraciones.leer<ConfiguracionG12>('g12', pais);
    // Sin Solicitudes en lo que llega, se conservan las guardadas: no se borran por omisión
    if (!configuracion.solicitudes && anterior.configuracion?.solicitudes)
      configuracion.solicitudes = anterior.configuracion.solicitudes;
    await this.vincularLeadtime(pais, configuracion, anterior.configuracion);
    const actualizadoEn = await this.configuraciones.guardar<ConfiguracionG12>('g12', pais, configuracion, usuario, {
      esperado: version,
    });

    // Lo generado de un cuadro que cambió ya no vale; el de los demás, sí. Antes
    // se olvidaba todo, y corregir una dirección dejaba en blanco las diez tablas
    // Un ajuste que solo venció no cambia el cuadro: se compara sin los vencidos de los dos lados
    const cambiados = cuadrosCambiados(
      anterior.configuracion ? sinAjustesVencidos(completar(anterior.configuracion), hoy) : null,
      configuracion,
    );
    // Ya está guardada: si esto falla se avisa, pero no se responde error (el panel creería que no se guardó)
    let aviso: string | null = null;
    try {
      await this.cuadros.olvidar(pais, cambiados);
    } catch (e) {
      this.logger.warn(`Configuración del G12 de ${pais} guardada, sin vaciar sus cuadros: ${(e as Error).message}`);
      aviso = 'No se pudieron vaciar las tablas que cambiaron: siguen con lo de antes hasta que las actualices.';
    }
    // Los ids de lo que ya no está (un ítem cambiado tiene otra firma) se olvidan;
    // los de lo que no cambió se quedan. Lo nuevo se consulta en la próxima actualización
    await this.ids?.limpiar(pais, configuracion);
    // El monitoreo usa las filas de DD Lima (sus sub-flujos, sus totales); si su cuadro se olvidó, se queda sin módulos
    await this.monitoreo?.publicar(
      pais,
      configuracion.componentes.find((c) => c.clave === COMPONENTE_ORACLE)?.filas ?? [],
    );

    this.auditoria.registrarCambio(
      anterior.configuracion ? { pais, cuadros: resumir(completar(anterior.configuracion)) } : null,
      { pais, cuadros: resumir(configuracion) },
    );

    return { pais, actualizadoEn, cuadros: resumir(configuracion), cuadrosCambiados: cambiados, aviso };
  }

  /**
   * El grupo de Lead time de cada cuadro: sin la clave, el guardado (un Excel o
   * un panel de antes no lo borran); `null`, ninguno. Uno nuevo tiene que ser
   * de un grupo del país. Cambiarlo no olvida el cuadro: no hace falta volver a
   * Ripley, la comparación se calcula al pedirla.
   */
  private async vincularLeadtime(pais: string, nueva: ConfiguracionG12, anterior: ConfiguracionG12 | null) {
    const antes = (clave: ClaveComponente) =>
      anterior?.componentes?.find((a) => a.clave === clave)?.grupoLeadtimeId ?? null;
    for (const c of nueva.componentes) {
      if (c.grupoLeadtimeId === undefined) {
        const guardado = antes(c.clave);
        if (guardado) c.grupoLeadtimeId = guardado;
      } else if (c.grupoLeadtimeId === null) delete c.grupoLeadtimeId;
    }
    const nuevos = nueva.componentes.filter((c) => c.grupoLeadtimeId && c.grupoLeadtimeId !== antes(c.clave));
    if (!nuevos.length || !this.gruposLeadtime) return;
    const grupos = await this.gruposLeadtime.delPais(pais);
    const errores = nuevos
      .filter((c) => !grupos.some((g) => g.id === c.grupoLeadtimeId))
      .map((c) => `${definicionDe(c.clave).titulo}: el grupo de Lead time vinculado no existe en ${pais}.`);
    if (errores.length) throw new BadRequestException(errores.join(' '));
  }
}

/** Los cuadros cuyas filas o bloques cambiaron; el resumen no cuenta, se calcula al armar el reporte */
export function cuadrosCambiados(anterior: ConfiguracionG12 | null, nueva: ConfiguracionG12): ClaveComponente[] {
  // La de antes pasa por la misma limpieza, para comparar igual con igual (con la SG propuesta, si no la tenía)
  const antes = normalizarConfiguracion(completar(anterior)).configuracion;
  // Los sub-flujos del Oracle de una fila tampoco: se aplican al leer el reporte, no hace falta volver a Ripley
  const forma = (c: ConfiguracionG12['componentes'][number] | undefined) =>
    JSON.stringify(c ? { filas: c.filas.map(({ oracle: _o, resaltada: _r, ...f }) => f), bloques: c.bloques } : null);
  return nueva.componentes
    .filter((c) => forma(c) !== forma(antes.componentes.find((a) => a.clave === c.clave)))
    .map((c) => c.clave);
}

/**
 * Lo guardado antes de añadir un cuadro nuevo no lo trae: se completa vacío, o
 * propuesto si tiene semilla (Site to store GV, con la ST y las Solicitudes). Las
 * Solicitudes, con sus valores por defecto, salvo que se pida no hacerlo (al importar).
 */
export function completar(guardada: ConfiguracionG12 | null, conSolicitudes = true): ConfiguracionG12 {
  const vacia = configuracionVacia();
  const solicitudes = guardada?.solicitudes ?? (conSolicitudes ? solicitudesVacias() : undefined);
  if (!guardada) return { ...vacia, ...(solicitudes ? { solicitudes } : {}) };
  const conPropuestos = conCuadrosPropuestos({ ...guardada, componentes: guardada.componentes ?? [] });
  return {
    componentes: vacia.componentes.map((c) => conPropuestos.componentes.find((g) => g.clave === c.clave) ?? c),
    resumen: guardada.resumen ?? vacia.resumen,
    ...(solicitudes ? { solicitudes } : {}),
  };
}

/** Para el historial: "Pickup in store - Lima: 17 filas, 51 ítems" */
function resumir(config: ConfiguracionG12): string[] {
  return config.componentes.map((c) => {
    const items = c.bloques.reduce((n, b) => n + b.items.length, 0);
    return `${definicionDe(c.clave).titulo}: ${c.filas.length} filas, ${items} ítems`;
  });
}
