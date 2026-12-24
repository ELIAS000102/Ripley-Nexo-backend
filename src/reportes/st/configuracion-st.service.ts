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
import type { FilaIdsSt } from './datos-st.service.js';
import type {
  ConfiguracionSt,
  IdsAgendaSt,
  IdsElegidosSt,
  TablaPickingSt,
  TablaSt,
  TiendaCfgSt,
} from './interfaces/reporte-st.interface.js';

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
    // Las agendas elegidas en el editor traen sus ids: se guardan y la actualización no las vuelve a buscar
    const { ids: elegidas, ...cuerpo } = (entrada && typeof entrada === 'object' ? entrada : {}) as {
      ids?: unknown;
    };
    const { configuracion, errores } = normalizarConfiguracionSt(cuerpo);
    // El general y el de cada grupo de tiendas
    const vinculados = [
      { id: configuracion.grupoLeadtimeId, donde: '' },
      ...configuracion.grupos.map((g) => ({ id: g.grupoLeadtimeId, donde: `${g.nombre}: ` })),
    ].filter((v) => v.id);
    if (vinculados.length) {
      const validos = new Set((await this.gruposDeMatrices(pais)).map((g) => g.id));
      for (const v of vinculados)
        if (!validos.has(v.id!))
          errores.push(
            `${v.donde}${v.donde ? 'el' : 'El'} grupo de Lead time no es de este país, no es de matrices o no tiene transferencia y recepción.`,
          );
    }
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
    const ahora = new Date().toISOString();
    const nuevos: FilaIdsSt[] = [...anterior.semillas].map(([firma, ids]) => ({
      firma,
      tipo: firma.startsWith('recepcion') ? 'recepcion' : 'transferencia',
      ids,
      consultadoEn: ahora,
    }));
    const deEditor = idsElegidos(configuracion, elegidas, ahora);
    const sinGuardar = await this.datos.guardarIds(pais, [...nuevos, ...deEditor]);
    return {
      pais,
      actualizadoEn,
      grupos: configuracion.grupos.length,
      tiendas: configuracion.grupos.reduce((n, g) => n + g.tiendas.length, 0),
      idsGuardados: sinGuardar ? 0 : deEditor.length,
      /** Por qué no se guardaron los ids (la configuración sí se guardó) */
      avisoIds: sinGuardar,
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
    return configuracionStAXlsx(configuracion, pais, new Map(grupos.map((g) => [g.id, g.nombre])), ids);
  }

  /** Un Excel exportado, leído y comprobado. No guarda nada: devuelve { configuracion, errores } para el editor */
  async importar(pais: string, contenido: Buffer) {
    const leido = await xlsxAConfiguracionSt(contenido);
    const errores = [...leido.errores];
    const deLeadtime = leido.grupoLeadtime.trim() || leido.grupos.some((g) => g.leadtime.trim());
    const disponibles = deLeadtime ? await this.gruposDeMatrices(pais) : [];
    /** En el Excel van por su nombre */
    const idDe = (nombre: string, donde: string): string | null => {
      if (!nombre.trim()) return null;
      const g = disponibles.find((x) => plano(x.nombre) === plano(nombre));
      if (!g)
        errores.push(
          `${donde}: no hay ningún grupo de Lead time de matrices (con transferencia y recepción) llamado "${nombre}" en ${pais}.`,
        );
      return g?.id ?? null;
    };
    const { configuracion, errores: deNormalizar } = normalizarConfiguracionSt({
      ...leido.entrada,
      grupoLeadtimeId: idDe(leido.grupoLeadtime, 'General'),
      grupos: leido.grupos.map(({ leadtime, ...g }) => ({
        ...g,
        grupoLeadtimeId: idDe(leadtime, `Grupos, ${g.nombre}`),
      })),
    });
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

/** Por cada cosa de una tienda del ST: true si sus ids están guardados, false si se consultan, null si no la tiene */
export interface IdsDeTiendaSt {
  recepcion: boolean;
  transferencia: boolean | null;
  simulacion: boolean | null;
}

/** Qué ids tiene ya guardados cada tienda, y cuántas tiendas se consultan en la próxima actualización */
export function resumenIds(c: ConfiguracionSt, ids: Map<string, unknown>) {
  const tiendas = c.grupos.flatMap((g) => g.tiendas);
  const porTienda: Record<string, IdsDeTiendaSt> = {};
  let items = 0;
  let guardados = 0;
  for (const t of tiendas) {
    const sim =
      !c.simulacion || !t.distrito || (!t.region && !esCodigoDistrito(t.distrito))
        ? null
        : ids.has(firmaSimulacion(t, c.simulacion.almacen));
    const de: IdsDeTiendaSt = {
      recepcion: ids.has(firmaRecepcion(t)),
      transferencia: t.agendaTransferencia ? ids.has(firmaTransferencia(t)) : null,
      simulacion: sim,
    };
    porTienda[t.codigo] = de;
    for (const v of Object.values(de))
      if (v !== null) {
        items++;
        if (v) guardados++;
      }
  }
  const conIds = Object.values(porTienda).filter((d) => Object.values(d).every((v) => v !== false)).length;
  // Los pickings: por tienda, si su agenda tiene los ids guardados
  const porPicking = {} as Record<TablaPickingSt, Record<string, boolean>>;
  for (const tabla of TABLAS_PICKING) {
    porPicking[tabla] = {};
    for (const t of c[tabla] ?? []) {
      const ok = ids.has(firmaPicking(t.codigo, SERVICIO[tabla], t.agenda));
      porPicking[tabla][t.codigo] = ok;
      items++;
      if (ok) guardados++;
    }
  }
  return {
    tiendas: tiendas.length,
    conIds,
    porConsultar: tiendas.length - conIds,
    items,
    guardados,
    porTienda,
    porPicking,
  };
}

const TABLAS: TablaSt[] = ['recepcion', 'transferencia', 'pickingRt', 'pickingDt'];
const TABLAS_PICKING: TablaPickingSt[] = ['pickingRt', 'pickingDt'];
const SERVICIO: Record<TablaPickingSt, 'RT' | 'DT'> = { pickingRt: 'RT', pickingDt: 'DT' };
const texto = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Los ids de las agendas elegidas en el editor, con la firma de la tienda tal
 * como quedó guardada. Solo valen si el nombre es el de la agenda configurada:
 * lo que no cuadra (o viene mal) se ignora y se consulta en la actualización.
 */
export function idsElegidos(c: ConfiguracionSt, entrada: unknown, ahora: string): FilaIdsSt[] {
  if (!Array.isArray(entrada)) return [];
  const tiendas = new Map(c.grupos.flatMap((g) => g.tiendas).map((t) => [t.codigo, t]));
  const deLaLista = (tabla: TablaPickingSt) => new Map((c[tabla] ?? []).map((t) => [t.codigo, t.agenda]));
  const pickings: Record<TablaPickingSt, Map<string, string>> = {
    pickingRt: deLaLista('pickingRt'),
    pickingDt: deLaLista('pickingDt'),
  };
  const filas = new Map<string, FilaIdsSt>();
  for (const e of entrada.slice(0, 500) as Partial<IdsElegidosSt>[]) {
    const cod = typeof e?.codigo === 'string' ? e.codigo.trim() : '';
    const tabla = TABLAS.find((x) => x === e?.tabla);
    const i = (e?.ids ?? {}) as Partial<IdsAgendaSt>;
    const scheduleId = texto(i.scheduleId, 80);
    const nombre = texto(i.nombre);
    if (!cod || !tabla || !scheduleId || !nombre) continue;
    const esPicking = tabla === 'pickingRt' || tabla === 'pickingDt';
    const t = tiendas.get(cod);
    const agenda = esPicking ? pickings[tabla].get(cod) : t && agendaDe(t, tabla);
    if (!agenda || plano(agenda) !== plano(nombre)) continue;
    const capacityId = esPicking ? scheduleId : texto(i.capacityId, 80);
    if (!capacityId) continue;
    const lado = (l: unknown) => {
      const x = l as { code?: unknown; nombre?: unknown } | null | undefined;
      return x && texto(x.nombre) ? { code: texto(x.code, 40), nombre: texto(x.nombre)! } : null;
    };
    const ids: IdsAgendaSt = {
      scheduleId,
      capacityId,
      nombre,
      servicio: texto(i.servicio, 20) ?? (tabla === 'pickingRt' ? 'RT' : tabla === 'pickingDt' ? 'DT' : null),
      ...(tabla === 'transferencia' ? { origen: lado(i.origen), destino: lado(i.destino) } : {}),
    };
    const firma = esPicking
      ? firmaPicking(cod, SERVICIO[tabla], agenda)
      : tabla === 'recepcion'
        ? firmaRecepcion(t!)
        : firmaTransferencia(t!);
    filas.set(firma, {
      firma,
      tipo: tabla.startsWith('picking') ? 'picking' : (tabla as 'recepcion' | 'transferencia'),
      ids,
      consultadoEn: ahora,
    });
  }
  return [...filas.values()];
}

const agendaDe = (t: TiendaCfgSt, tabla: 'recepcion' | 'transferencia') =>
  tabla === 'recepcion' ? t.agendaRecepcion : t.agendaTransferencia;
