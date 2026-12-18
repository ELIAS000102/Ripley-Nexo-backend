import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { PickingService } from '../../agendas/picking/picking.service.js';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../../nucleo/lotes.util.js';
import { ConfiguracionStService } from './configuracion-st.service.js';
import { firmaPicking } from './configuracion-st.js';
import { DatosStService, MARCA_CAMBIO, type ActualizacionSt } from './datos-st.service.js';
import type { DiaSt, IdsAgendaSt, PasoSt, ReporteSt, TablaPickingSt } from './interfaces/reporte-st.interface.js';
import { porFecha, totalizar } from './reporte-st.calculo.js';

/** Cuántos días se pueden cambiar de una vez (una columna entera cabe de sobra) */
export const CAMBIOS_MAXIMOS = 300;
/** Cuántos días con error se nombran al terminar; los demás se cuentan */
const ERRORES_NOMBRADOS = 8;
const SERVICIO: Record<TablaPickingSt, 'RT' | 'DT'> = { pickingRt: 'RT', pickingDt: 'DT' };
/**
 * Cuántas tiendas se cambian a la vez. Cada una es una lectura, un PUT y otra
 * lectura seguidos: con varias en marcha, el carril de Ripley (que pone el
 * freno de verdad) siempre tiene algo que mandar.
 */
const AGENDAS_A_LA_VEZ = 6;
const SE_CANCELO = 'No se mandó: se canceló.';

/** Un día de una tienda del picking: su asignado, si está activo, o los dos */
export interface CambioPickingSt {
  codigo: string;
  fecha: string;
  asignado?: number;
  activa?: boolean;
}

/** Cómo salió un cambio: lo que devuelve `terminado` (el panel lo ve en la fila del estado) */
export interface ResultadoEdicionPickingSt {
  tabla: TablaPickingSt;
  cambiados: number;
  fallidos: number;
  /** Los que no se llegaron a mandar porque se canceló */
  omitidos: number;
  resultados: ResultadoCambioPickingSt[];
  generado: string | null;
}

export interface ResultadoCambioPickingSt {
  codigo: string;
  fecha: string;
  ok: boolean;
  error?: string;
  /** El día como queda */
  dia?: DiaSt;
}

/** Comprueba lo que llega: la tabla y cada cambio. Lanza 400 con todos los errores */
export function normalizarCambiosPicking(entrada: unknown): { tabla: TablaPickingSt; cambios: CambioPickingSt[] } {
  const e = (entrada && typeof entrada === 'object' ? entrada : {}) as { tabla?: unknown; cambios?: unknown };
  const errores: string[] = [];
  const tabla = e.tabla === 'pickingRt' || e.tabla === 'pickingDt' ? e.tabla : null;
  if (!tabla) errores.push('La tabla va como "pickingRt" o "pickingDt".');
  const lista = Array.isArray(e.cambios) ? e.cambios : [];
  if (!lista.length) errores.push('Falta qué cambiar: "cambios" va con al menos un día.');
  if (lista.length > CAMBIOS_MAXIMOS) errores.push(`Van como mucho ${CAMBIOS_MAXIMOS} días de una vez.`);
  const vistos = new Set<string>();
  const cambios: CambioPickingSt[] = [];
  lista.slice(0, CAMBIOS_MAXIMOS).forEach((x: unknown, i) => {
    const c = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const n = i + 1;
    const codigo = String(c.codigo ?? '').trim();
    const fecha = String(c.fecha ?? '').trim();
    if (!codigo) errores.push(`Cambio ${n}: falta el código de la tienda.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) errores.push(`Cambio ${n}: la fecha va como 2026-12-02.`);
    const asignado = c.asignado === undefined || c.asignado === null ? undefined : Number(c.asignado);
    if (asignado !== undefined && (!Number.isInteger(asignado) || asignado < 0 || asignado > 1_000_000))
      errores.push(`Cambio ${n}: el asignado va como un entero desde 0.`);
    const activa = c.activa === undefined || c.activa === null ? undefined : c.activa;
    if (activa !== undefined && typeof activa !== 'boolean')
      errores.push(`Cambio ${n}: "activa" va como true o false.`);
    if (asignado === undefined && activa === undefined)
      errores.push(`Cambio ${n}: no dice qué cambiar (asignado o activa).`);
    const clave = `${codigo}|${fecha}`;
    if (vistos.has(clave)) errores.push(`Cambio ${n}: la tienda ${codigo} ya tiene un cambio el ${fecha}.`);
    vistos.add(clave);
    cambios.push({
      codigo,
      fecha,
      ...(asignado !== undefined ? { asignado } : {}),
      ...(typeof activa === 'boolean' ? { activa } : {}),
    });
  });
  if (errores.length) throw new BadRequestException(errores);
  return { tabla: tabla!, cambios };
}

/**
 * Los días de los pickings RT y DT, cambiados desde el reporte: el asignado o
 * si el día está activo, de una tienda o de todas en una fecha. Se cambian en
 * Ripley con la agenda de picking de cada tienda (sus ids guardados) y el
 * reporte guardado se corrige con lo que queda, sin volver a leerlo entero.
 *
 * Corre como una actualización: en segundo plano, en la misma fila de
 * `st_actualizaciones` (pasos con `MARCA_CAMBIO`). Así toma el turno del país
 * (nadie actualiza ni cambia otra cosa mientras tanto) y los paneles ven el
 * progreso, un paso por grupo de tiendas.
 */
@Injectable()
export class PickingStService {
  private readonly logger = new Logger(PickingStService.name);
  /** Los cambios que corren en este proceso, por id de la fila */
  private readonly enMarcha = new Map<string, Promise<ResultadoEdicionPickingSt>>();

  constructor(
    private readonly configuracion: ConfiguracionStService,
    private readonly datos: DatosStService,
    private readonly pickings: PickingService,
    private readonly contexto: ContextoPeticion,
  ) {}

  /**
   * Toma el turno del país y cambia los días en segundo plano. Responde al
   * momento con la fila en curso; cómo salió cada día queda en ella al
   * terminar (`resumen` y `error`). 409 si alguien actualiza o cambia algo.
   */
  async editar(pais: string, entrada: unknown, usuario: UsuarioAutenticado): Promise<ActualizacionSt> {
    const { tabla, cambios } = normalizarCambiosPicking(entrada);
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso)
      throw new ConflictException(
        `${enCurso.usuarioEmail ?? 'Otra persona'} está ${enCurso.tipo === 'cambio' ? 'cambiando el picking' : 'actualizando el Reporte ST'} de ${pais}. Cuando termine, podrás cambiar el picking.`,
      );
    const [{ configuracion, semillas }, guardados] = await Promise.all([
      this.configuracion.actual(pais),
      this.datos.cargarIds(pais),
    ]);
    const tiendas = new Map((configuracion[tabla] ?? []).map((t) => [t.codigo, t]));
    // Un paso por grupo, en el orden de la configuración; las que no están en el picking, al final
    const grupoDe = (codigo: string) => {
      const t = tiendas.get(codigo);
      return t ? t.grupo?.trim() || 'Sin grupo' : 'Fuera del picking';
    };
    const orden = [...new Set([...[...tiendas.values()].map((t) => grupoDe(t.codigo)), 'Fuera del picking'])];
    const pasos: PasoSt[] = orden
      .map((titulo) => ({ titulo, total: cambios.filter((c) => grupoDe(c.codigo) === titulo).length }))
      .filter((p) => p.total > 0)
      .map((p, i) => ({
        clave: `${MARCA_CAMBIO}${tabla}:${i}`,
        titulo: p.titulo,
        total: p.total,
        hechas: 0,
        errores: 0,
      }));

    const a = await this.datos.crear(pais, usuario, cambios.length, pasos);
    // Para el registro de cambios: lo que se pidió; cómo salió queda en la fila
    this.contexto.registrarCambio({ tabla, cambios }, { actualizacion: a.id });
    const corrida = this.contexto.ejecutar(async () => {
      this.contexto.identificarUsuario(usuario.id, usuario.email);
      return this.correr(a, tabla, cambios, { tiendas, semillas, guardados, pasos, grupoDe }, usuario.email ?? null);
    });
    this.enMarcha.set(a.id, corrida);
    void corrida.catch(() => undefined).finally(() => this.enMarcha.delete(a.id));
    return { ...a, pasos };
  }

  /** La corrida de un cambio de este proceso, para esperarla (los tests) */
  terminado(id: string): Promise<ResultadoEdicionPickingSt> | undefined {
    return this.enMarcha.get(id);
  }

  private async correr(
    a: ActualizacionSt,
    tabla: TablaPickingSt,
    cambios: CambioPickingSt[],
    o: {
      tiendas: Map<string, { codigo: string; agenda: string }>;
      semillas: Map<string, unknown>;
      guardados: Map<string, { ids: unknown }>;
      pasos: PasoSt[];
      grupoDe: (codigo: string) => string;
    },
    por: string | null,
  ): Promise<ResultadoEdicionPickingSt> {
    const servicio = SERVICIO[tabla];
    const resultados: (ResultadoCambioPickingSt | undefined)[] = cambios.map(() => undefined);
    let hechas = 0;
    let cancelada = false;
    /** El avance, como en una actualización: si ya no sigue en curso (la cancelaron), no se manda nada más */
    const avanzar = async (indices: number[]) => {
      for (const i of indices) {
        const paso = o.pasos.find((p) => p.titulo === o.grupoDe(cambios[i].codigo));
        if (paso) {
          paso.hechas++;
          if (!resultados[i]?.ok) paso.errores++;
        }
      }
      hechas += indices.length;
      if (!(await this.datos.latir(a.id, { hechas, actual: cambios[indices.at(-1)!].codigo, pasos: o.pasos })))
        cancelada = true;
    };
    try {
      // Los días van juntos por agenda: una lectura y un PUT por tienda, no por día
      const porAgenda = new Map<string, number[]>();
      const sinAgenda: number[] = [];
      cambios.forEach((c, i) => {
        const r = this.agenda(c.codigo, servicio, o);
        if ('error' in r) {
          resultados[i] = { codigo: c.codigo, fecha: c.fecha, ok: false, error: r.error };
          sinAgenda.push(i);
        } else porAgenda.set(r.scheduleId, [...(porAgenda.get(r.scheduleId) ?? []), i]);
      });
      if (sinAgenda.length) await avanzar(sinAgenda);
      await enParalelo([...porAgenda], AGENDAS_A_LA_VEZ, async ([scheduleId, indices]) => {
        if (cancelada) {
          for (const i of indices)
            resultados[i] = { codigo: cambios[i].codigo, fecha: cambios[i].fecha, ok: false, error: SE_CANCELO };
          return;
        }
        const hechos = await this.aplicar(
          scheduleId,
          indices.map((i) => cambios[i]),
          a.pais,
          servicio,
        );
        indices.forEach((i, k) => (resultados[i] = hechos[k]));
        await avanzar(indices);
      });
      const todos = resultados as ResultadoCambioPickingSt[];
      const hechos = todos.filter((x) => x.ok && x.dia);
      const generado = hechos.length ? await this.corregirReporte(a.pais, tabla, hechos, por) : null;
      const omitidos = todos.filter((x) => x.error === SE_CANCELO).length;
      const fallidos = todos.length - hechos.length - omitidos;
      const errores = todos.filter((x) => !x.ok && x.error !== SE_CANCELO);
      await this.datos.terminar(
        a.id,
        'terminada',
        errores.length
          ? `${errores.length === 1 ? 'Un día no se cambió' : `${errores.length} días no se cambiaron`}: ` +
              errores
                .slice(0, ERRORES_NOMBRADOS)
                .map((x) => `${x.codigo} el ${x.fecha.slice(8)}/${x.fecha.slice(5, 7)} (${x.error})`)
                .join('; ') +
              (errores.length > ERRORES_NOMBRADOS ? ` y ${errores.length - ERRORES_NOMBRADOS} más.` : '.')
          : null,
        { total: cambios.length, error: fallidos, sinDatos: 0, omitidas: omitidos },
      );
      return { tabla, cambiados: hechos.length, fallidos, omitidos, resultados: todos, generado };
    } catch (e) {
      this.logger.error(`Cambio del picking ${servicio} de ${a.pais}: ${(e as Error).message}`);
      await this.datos.terminar(a.id, 'fallida', (e as Error).message).catch(() => undefined);
      throw e;
    }
  }

  /** La agenda de picking de una tienda, de sus ids guardados */
  private agenda(
    codigo: string,
    servicio: 'RT' | 'DT',
    o: {
      tiendas: Map<string, { codigo: string; agenda: string }>;
      semillas: Map<string, unknown>;
      guardados: Map<string, { ids: unknown }>;
    },
  ): { scheduleId: string } | { error: string } {
    const t = o.tiendas.get(codigo);
    if (!t) return { error: `La tienda ${codigo} no está en el picking ${servicio}.` };
    const firma = firmaPicking(t.codigo, servicio, t.agenda);
    const ids = (o.guardados.get(firma)?.ids ?? o.semillas.get(firma)) as IdsAgendaSt | undefined;
    if (!ids?.scheduleId)
      return {
        error: `Todavía no se conoce la agenda de picking ${servicio} de ${codigo}: actualiza RT y DT y vuelve a intentarlo.`,
      };
    return { scheduleId: ids.scheduleId };
  }

  /**
   * Cambia en Ripley los días de una tienda (una agenda) de una vez y
   * devuelve cómo quedó cada uno. Nunca lanza: el error va en el resultado.
   *
   * Ripley no enciende un día en negativo (más utilizado que asignado): para
   * activarlo con un asignado nuevo, primero se guarda el asignado y después
   * se enciende, en dos pasos, que es lo que funciona a mano. Sin asignado
   * nuevo, un día en negativo no se manda: sale con su error.
   *
   * Que Ripley responda bien no basta: si el día no quedó como se pidió (no
   * se encendió, por ejemplo), sale con error.
   */
  private async aplicar(
    scheduleId: string,
    cambios: CambioPickingSt[],
    pais: string,
    servicio: 'RT' | 'DT',
  ): Promise<ResultadoCambioPickingSt[]> {
    const enDosPasos = (c: CambioPickingSt) => c.activa === true && c.asignado !== undefined;
    // 1. Todos de una vez; los de dos pasos, solo el asignado
    const primero = await this.pickings.cambiarDias(
      scheduleId,
      cambios.map((c) => ({
        dia: c.fecha,
        assigned: c.asignado,
        active: enDosPasos(c) ? undefined : c.activa,
        sinNegativo: true,
      })),
      pais,
    );
    const dias = [...primero.dias];
    // 2. Se encienden los de dos pasos que guardaron su asignado
    const encender = cambios.map((c, k) => k).filter((k) => enDosPasos(cambios[k]) && !dias[k].error);
    if (encender.length) {
      const segundo = await this.pickings.cambiarDias(
        scheduleId,
        encender.map((k) => ({ dia: cambios[k].fecha, active: true, sinNegativo: true })),
        pais,
        primero.leido,
      );
      encender.forEach((k, n) => (dias[k] = segundo.dias[n]));
    }
    return cambios.map((c, k) => {
      const base = { codigo: c.codigo, fecha: c.fecha };
      const d = dias[k];
      try {
        if (d.error) throw new Error(d.error);
        const dia = porFecha([d.quedo ?? d.pedido!]).get(c.fecha)!;
        if (c.activa !== undefined && dia.activa !== c.activa)
          throw new Error(
            `Ripley respondió bien, pero el día sigue ${dia.activa ? 'activo' : 'desactivado'}` +
              (dia.disponible < 0
                ? ` (está en negativo: ${dia.utilizado} utilizado y ${dia.asignado} asignado).`
                : '.'),
          );
        if (c.asignado !== undefined && dia.asignado !== c.asignado)
          throw new Error(`Ripley respondió bien, pero el asignado quedó en ${dia.asignado} y no en ${c.asignado}.`);
        return { ...base, ok: true, dia };
      } catch (e) {
        this.logger.warn(`Picking ${servicio} de ${c.codigo} el ${c.fecha}: ${(e as Error).message}`);
        return { ...base, ok: false, error: (e as Error).message };
      }
    });
  }

  /**
   * Pone los días cambiados en el reporte guardado y rehace los totales. Queda
   * anotado en `editado`, que cambia la versión: los paneles abiertos lo
   * vuelven a pedir.
   */
  private async corregirReporte(
    pais: string,
    tabla: TablaPickingSt,
    hechos: ResultadoCambioPickingSt[],
    por: string | null,
  ): Promise<string | null> {
    const r: ReporteSt | null = await this.datos.leerReporte(pais);
    const pk = r?.picking;
    if (!r || !pk || !('fechas' in pk) || !pk[tabla]) return null;
    const porTienda = new Map<string, ResultadoCambioPickingSt[]>();
    for (const h of hechos) porTienda.set(h.codigo, [...(porTienda.get(h.codigo) ?? []), h]);
    const seccion = pk[tabla];
    for (const g of seccion.grupos) {
      for (const t of g.tiendas) {
        for (const h of porTienda.get(t.codigo) ?? []) {
          const i = pk.fechas.indexOf(h.fecha);
          if (i >= 0 && h.dia) t.agenda.dias[i] = h.dia;
        }
      }
      g.totales = totalizar(
        pk.fechas,
        g.tiendas.map((t) => t.agenda.dias),
      );
    }
    seccion.totales = totalizar(
      pk.fechas,
      seccion.grupos.flatMap((g) => g.tiendas.map((t) => t.agenda.dias)),
    );
    r.editado = { en: new Date().toISOString(), por, tabla, dias: hechos.length };
    await this.datos.guardarReporte(pais, r);
    return r.editado.en;
  }
}
