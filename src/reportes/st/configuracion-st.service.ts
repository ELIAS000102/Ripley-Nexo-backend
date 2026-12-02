import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { plano } from '../../nucleo/texto.js';
import { GruposLeadtimeService } from '../../lead_time/grupos.service.js';
import { ConfiguracionReportesService } from '../comun/configuracion-reportes.service.js';
import {
  aConfiguracionActual,
  esCodigoDistrito,
  firmaPicking,
  firmaRecepcion,
  firmaSimulacion,
  firmaTransferencia,
  normalizarConfiguracionSt,
} from './configuracion-st.js';
import { configuracionStAXlsx, xlsxAConfiguracionSt } from './configuracion-st-xlsx.js';
import { DatosStService } from './datos-st.service.js';
import type { ConfiguracionSt, IdsAgendaSt } from './interfaces/reporte-st.interface.js';

/**
 * La configuración del Reporte ST, una por país, en la tabla `reportes` (tipo
 * "st"). Como la del G12: se escribe con códigos y nombres, se guarda entera
 * (con aviso si otra persona guardó después de abrirla), se exporta e importa
 * en Excel, y los ids de Ripley van aparte, en `st_ids`.
 */
@Injectable()
export class ConfiguracionStService {
  constructor(
    private readonly configuraciones: ConfiguracionReportesService,
    private readonly auditoria: ContextoPeticion,
    private readonly datos: DatosStService,
    private readonly gruposLeadtime: GruposLeadtimeService,
  ) {}

  /** La configuración en la forma de ahora (la de antes se pasa al leerla) y sus semillas de ids */
  async actual(pais: string) {
    const fila = await this.configuraciones.leer<unknown>('st', pais);
    return {
      ...aConfiguracionActual(fila.configuracion),
      actualizadoPor: fila.actualizadoPor,
      actualizadoEn: fila.actualizadoEn,
    };
  }

  /** Para el editor: la configuración, los grupos de Lead time que se pueden vincular y cuántos ids hay guardados */
  async leer(pais: string) {
    const [{ configuracion, actualizadoPor, actualizadoEn }, grupos, ids] = await Promise.all([
      this.actual(pais),
      this.gruposDeMatrices(pais),
      this.datos.cargarIds(pais),
    ]);
    return {
      pais,
      configuracion,
      actualizadoPor,
      actualizadoEn,
      gruposLeadtime: grupos,
      ids: resumenIds(configuracion, ids),
    };
  }

  /** `version`: cuándo se guardó la que se abrió; si alguien guardó después, 409 (salvo sin ella) */
  async guardar(pais: string, entrada: unknown, usuario: UsuarioAutenticado, version?: string) {
    const { configuracion, errores } = normalizarConfiguracionSt(entrada);
    if (
      configuracion.grupoLeadtimeId &&
      !(await this.gruposDeMatrices(pais)).some((g) => g.id === configuracion.grupoLeadtimeId)
    )
      errores.push('El grupo de Lead time no es de este país o no es de matrices.');
    if (errores.length) throw new BadRequestException(errores.slice(0, 25).join(' '));

    // Con una actualización en curso, el reporte saldría de dos configuraciones distintas
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso)
      throw new ConflictException(
        `${enCurso.usuarioEmail ?? 'Otra persona'} está actualizando el Reporte ST de ${pais}: guarda cuando termine (tus cambios siguen en el editor).`,
      );

    const anterior = await this.actual(pais);
    const actualizadoEn = await this.configuraciones.guardar<ConfiguracionSt>('st', pais, configuracion, usuario, {
      esperado: version,
    });
    const resumen = (c: ConfiguracionSt) =>
      c.grupos.map((g) => `${g.nombre}: ${g.tiendas.map((t) => t.codigo).join(', ') || '—'}`);
    this.auditoria.registrarCambio(anterior.actualizadoEn ? { pais, grupos: resumen(anterior.configuracion) } : null, {
      pais,
      grupos: resumen(configuracion),
    });
    // Lo que venía de la configuración de antes queda guardado como ids: no se vuelve a consultar
    if (anterior.semillas.size) {
      const ahora = new Date().toISOString();
      await this.datos.guardarIds(
        pais,
        [...anterior.semillas].map(([firma, ids]) => ({
          firma,
          tipo: firma.startsWith('recepcion') ? 'recepcion' : 'transferencia',
          ids,
          consultadoEn: ahora,
        })),
      );
    }
    return {
      pais,
      actualizadoEn,
      grupos: configuracion.grupos.length,
      tiendas: configuracion.grupos.reduce((n, g) => n + g.tiendas.length, 0),
    };
  }

  /** La configuración que llega (la del editor, guardada o no) en un Excel, con los ids guardados en gris */
  async exportar(pais: string, entrada: unknown): Promise<Buffer> {
    const { configuracion } = normalizarConfiguracionSt(entrada);
    const [grupos, filas, { semillas }] = await Promise.all([
      this.gruposDeMatrices(pais),
      this.datos.cargarIds(pais),
      this.actual(pais),
    ]);
    const ids = new Map<string, IdsAgendaSt>(semillas);
    for (const [firma, f] of filas) if (f.tipo !== 'simulacion') ids.set(firma, f.ids as IdsAgendaSt);
    const grupo = grupos.find((g) => g.id === configuracion.grupoLeadtimeId)?.nombre ?? null;
    return configuracionStAXlsx(configuracion, pais, grupo, ids);
  }

  /** Un Excel exportado, leído y comprobado. No guarda nada: devuelve { configuracion, errores } para el editor */
  async importar(pais: string, contenido: Buffer) {
    const leido = await xlsxAConfiguracionSt(contenido);
    const errores = [...leido.errores];
    let grupoLeadtimeId: string | null = null;
    if (leido.grupoLeadtime.trim()) {
      const g = (await this.gruposDeMatrices(pais)).find((x) => plano(x.nombre) === plano(leido.grupoLeadtime));
      if (g) grupoLeadtimeId = g.id;
      else
        errores.push(
          `General: no hay ningún grupo de Lead time de matrices llamado "${leido.grupoLeadtime}" en ${pais}.`,
        );
    }
    const { configuracion, errores: deNormalizar } = normalizarConfiguracionSt({ ...leido.entrada, grupoLeadtimeId });
    return { configuracion, errores: [...errores, ...deNormalizar].slice(0, 50) };
  }

  /** Olvida los ids guardados del país: se vuelven a consultar en la próxima actualización */
  async olvidarIds(pais: string) {
    return { olvidados: await this.datos.olvidarIds(pais) };
  }

  private async gruposDeMatrices(pais: string) {
    return (await this.gruposLeadtime.gruposDeMatrices(pais).catch(() => [])).map((g) => ({
      id: g.id,
      nombre: g.nombre,
    }));
  }
}

/** Cuántas tiendas tienen ya sus ids, y cuántas se consultan en la próxima actualización */
function resumenIds(c: ConfiguracionSt, ids: Map<string, unknown>) {
  const tiendas = c.grupos.flatMap((g) => g.tiendas);
  const conIds = tiendas.filter(
    (t) =>
      ids.has(firmaRecepcion(t)) &&
      (!t.agendaTransferencia || ids.has(firmaTransferencia(t))) &&
      (!t.agendaRt || ids.has(firmaPicking(t.codigo, 'RT', t.agendaRt))) &&
      (!t.agendaDt || ids.has(firmaPicking(t.codigo, 'DT', t.agendaDt))) &&
      (!c.simulacion ||
        !t.distrito ||
        (!t.region && !esCodigoDistrito(t.distrito)) ||
        ids.has(firmaSimulacion(t, c.simulacion.almacen))),
  ).length;
  return { tiendas: tiendas.length, conIds, porConsultar: tiendas.length - conIds };
}
