import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import {
  PickingService,
  type CambioDiaPicking,
  type ResultadoDiaPicking,
} from '../../agendas/picking/picking.service.js';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../../nucleo/lotes.util.js';
import type { CapacityByDay } from '../../ripley/interfaces/ripley.interface.js';
import { ConfiguracionCdsService } from './configuracion-cds.service.js';
import { DatosCdsService, MARCA_CAMBIO_CDS, type ActualizacionCds, type PasoCds } from './datos-cds.service.js';
import { IdsCdsService } from './ids-cds.service.js';
import type { AgendaIdsCd, Cd, IdsCd, RegistroReporte } from './interfaces/reporte-cds.interface.js';

/** Cuántos cambios caben de una vez (una columna entera de un CD cabe de sobra) */
export const CAMBIOS_MAXIMOS_CDS = 300;
/**
 * Cuántas jornadas (agendas) se cambian a la vez. Cada una es una lectura, un
 * PUT y otra lectura seguidos: con varias en marcha, el carril de Ripley (que
 * pone el freno de verdad) siempre tiene algo que mandar.
 */
const AGENDAS_A_LA_VEZ = 6;
/** Cuántos días con error se nombran al terminar; los demás se cuentan */
const ERRORES_NOMBRADOS = 8;
const LIMITE = 1_000_000;
const SE_CANCELO = 'No se mandó: se canceló.';

/**
 * Un día de una jornada de un CD. Va una sola cosa:
 * - `asignado`: la capacidad nueva (puede ser negativa);
 * - `sumar`: lo que se suma (o resta) a la capacidad que tiene en Ripley;
 * - `activa`: activar o desactivar el día;
 * - `reasignar`: pasar `cantidad` de esta jornada a otra del mismo CD y fecha.
 *
 * Si la capacidad queda por debajo de lo utilizado (en negativo), el día se
 * desactiva solo. Un día en negativo no se activa.
 */
export interface CambioPickingCds {
  cd: string;
  jornada: string;
  fecha: string;
  asignado?: number;
  sumar?: number;
  activa?: boolean;
  reasignar?: { jornada: string; cantidad: number };
}

export interface ResultadoCambioPickingCds {
  cd: string;
  jornada: string;
  fecha: string;
  ok: boolean;
  error?: string;
  /** Cómo quedan los días que se tocaron (dos en una reasignación) */
  dias?: { jornada: string; registro: Omit<RegistroReporte, 'agendaActiva'> }[];
}

export interface ResultadoEdicionPickingCds {
  cambiados: number;
  fallidos: number;
  /** Los que no se llegaron a mandar porque se canceló */
  omitidos: number;
  resultados: ResultadoCambioPickingCds[];
  generado: string | null;
}

const entero = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
const clave = (cd: string, jornada: string, fecha: string) => `${cd}|${jornada.toUpperCase()}|${fecha}`;
const nombreCd = (cd: Pick<Cd, 'code' | 'nombre' | 'alias'>) => cd.alias?.[0] || cd.nombre || cd.code;
const ddmm = (fecha: string) => `${fecha.slice(8)}/${fecha.slice(5, 7)}`;

/** Comprueba lo que llega. Lanza 400 con todos los errores */
export function normalizarCambiosPickingCds(entrada: unknown): CambioPickingCds[] {
  const e = (entrada && typeof entrada === 'object' ? entrada : {}) as { cambios?: unknown };
  const errores: string[] = [];
  const lista = Array.isArray(e.cambios) ? e.cambios : [];
  if (!lista.length) errores.push('Falta qué cambiar: "cambios" va con al menos un día.');
  if (lista.length > CAMBIOS_MAXIMOS_CDS) errores.push(`Van como mucho ${CAMBIOS_MAXIMOS_CDS} días de una vez.`);
  const vistos = new Set<string>();
  const usar = (k: string, n: number, que: string) => {
    if (vistos.has(k)) errores.push(`Cambio ${n}: ${que} ya tiene otro cambio en esta misma tanda.`);
    vistos.add(k);
  };
  const cambios: CambioPickingCds[] = [];
  lista.slice(0, CAMBIOS_MAXIMOS_CDS).forEach((x: unknown, i) => {
    const c = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const n = i + 1;
    const cd = String(c.cd ?? '').trim();
    const jornada = String(c.jornada ?? '').trim();
    const fecha = String(c.fecha ?? '').trim();
    if (!cd) errores.push(`Cambio ${n}: falta el código del CD.`);
    if (!jornada) errores.push(`Cambio ${n}: falta la jornada.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) errores.push(`Cambio ${n}: la fecha va como 2026-12-02.`);

    const asignado = entero(c.asignado);
    if (asignado !== undefined && (!Number.isInteger(asignado) || Math.abs(asignado) > LIMITE))
      errores.push(`Cambio ${n}: la capacidad va como un número entero (puede ser negativo).`);
    const sumar = entero(c.sumar);
    if (sumar !== undefined && (!Number.isInteger(sumar) || sumar === 0 || Math.abs(sumar) > LIMITE))
      errores.push(`Cambio ${n}: lo que se suma va como un número entero distinto de 0.`);
    const activa = c.activa === undefined || c.activa === null ? undefined : c.activa;
    if (activa !== undefined && typeof activa !== 'boolean')
      errores.push(`Cambio ${n}: "activa" va como true o false.`);
    let reasignar: CambioPickingCds['reasignar'];
    if (c.reasignar !== undefined && c.reasignar !== null) {
      const r = (typeof c.reasignar === 'object' ? c.reasignar : {}) as Record<string, unknown>;
      const destino = String(r.jornada ?? '').trim();
      const cantidad = entero(r.cantidad);
      if (!destino) errores.push(`Cambio ${n}: falta a qué jornada se reasigna.`);
      else if (destino.toUpperCase() === jornada.toUpperCase())
        errores.push(`Cambio ${n}: se reasigna a otra jornada, no a la misma.`);
      if (cantidad === undefined || !Number.isInteger(cantidad) || cantidad <= 0 || cantidad > LIMITE)
        errores.push(`Cambio ${n}: lo que se reasigna va como un número entero mayor que 0.`);
      reasignar = { jornada: destino, cantidad: cantidad ?? 0 };
    }

    const cuantos = [asignado, sumar, activa, reasignar].filter((v) => v !== undefined).length;
    if (!cuantos) errores.push(`Cambio ${n}: no dice qué cambiar (asignado, sumar, activa o reasignar).`);
    if (cuantos > 1) errores.push(`Cambio ${n}: va una sola cosa por día (asignado, sumar, activa o reasignar).`);

    usar(clave(cd, jornada, fecha), n, `${cd} ${jornada} el ${fecha}`);
    if (reasignar?.jornada) usar(clave(cd, reasignar.jornada, fecha), n, `${cd} ${reasignar.jornada} el ${fecha}`);
    cambios.push({
      cd,
      jornada,
      fecha,
      ...(asignado !== undefined ? { asignado } : {}),
      ...(sumar !== undefined ? { sumar } : {}),
      ...(typeof activa === 'boolean' ? { activa } : {}),
      ...(reasignar ? { reasignar } : {}),
    });
  });
  if (errores.length) throw new BadRequestException(errores);
  return cambios;
}

/** El día de Ripley como registro del reporte */
const registroDe = (
  cd: string,
  jornada: string,
  fecha: string,
  d: CapacityByDay,
): Omit<RegistroReporte, 'agendaActiva'> => {
  const asignado = Number(d.assigned ?? 0);
  const utilizado = Number(d.occupied ?? 0);
  return {
    cd,
    jornada,
    fecha,
    asignado,
    utilizado,
    porcentaje: asignado > 0 ? Math.round((utilizado / asignado) * 100) : 0,
    activo: !!d.active,
    sinDato: false,
  };
};

/**
 * Cómo quedó un día de `cambiarDias`. Que Ripley responda bien no basta: si el
 * día no quedó como se pidió, lanza con el motivo.
 */
function comprobar(d: ResultadoDiaPicking, conCapacidad: boolean): CapacityByDay {
  if (d.error) throw new Error(d.error);
  const pedido = d.pedido!;
  const dia = d.quedo ?? pedido;
  const asignado = Number(dia.assigned ?? 0);
  const utilizado = Number(dia.occupied ?? 0);
  if (!!dia.active !== !!pedido.active)
    throw new Error(
      `Ripley respondió bien, pero el día sigue ${dia.active ? 'activo' : 'desactivado'}` +
        (asignado < utilizado ? ` (está en negativo: ${utilizado} utilizado y ${asignado} asignado).` : '.'),
    );
  if (conCapacidad && asignado !== Number(pedido.assigned))
    throw new Error(`Ripley respondió bien, pero la capacidad quedó en ${asignado} y no en ${pedido.assigned}.`);
  return dia;
}

/**
 * Los días del picking de los CDs, cambiados desde el reporte (clic derecho):
 * la capacidad (fijarla, sumarle o reasignarla a otra jornada del mismo día) o
 * si el día está activo, de una jornada o de todas las de un CD en una fecha.
 * Se cambian en Ripley con las agendas guardadas de cada CD (`cds_ids`) y el
 * reporte guardado se corrige con lo que queda, sin volver a leerlo entero.
 *
 * Corre como una actualización: en segundo plano, en la misma fila de
 * `cds_actualizaciones` (pasos con `MARCA_CAMBIO_CDS`). Así toma el turno del
 * país (nadie actualiza ni cambia otra cosa mientras tanto) y los paneles ven
 * el progreso, un paso por CD.
 */
@Injectable()
export class PickingCdsService {
  private readonly logger = new Logger(PickingCdsService.name);
  /** Los cambios que corren en este proceso, por id de la fila */
  private readonly enMarcha = new Map<string, Promise<ResultadoEdicionPickingCds>>();

  constructor(
    private readonly configuracion: ConfiguracionCdsService,
    private readonly datos: DatosCdsService,
    private readonly ids: IdsCdsService,
    private readonly pickings: PickingService,
    private readonly contexto: ContextoPeticion,
  ) {}

  /**
   * Toma el turno del país y cambia los días en segundo plano. Responde al
   * momento con la fila en curso; cómo salió queda en ella al terminar
   * (`resumen` y `error`). 409 si alguien actualiza o cambia algo.
   */
  async editar(pais: string, entrada: unknown, usuario: UsuarioAutenticado): Promise<ActualizacionCds> {
    const cambios = normalizarCambiosPickingCds(entrada);
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso)
      throw new ConflictException(
        `${enCurso.usuarioEmail ?? 'Otra persona'} está ${enCurso.tipo === 'cambio' ? 'cambiando días del picking de los CDs' : 'actualizando el Reporte de CDs'} de ${pais}. Cuando termine, podrás cambiar el picking.`,
      );
    const [cds, guardados] = await Promise.all([this.configuracion.cds(pais), this.ids.cargar(pais)]);
    const porCodigo = new Map(cds.map((cd) => [cd.code, cd]));
    // Un paso por CD, en el orden de la configuración; los que no están, al final
    const orden = [...cds.map((cd) => cd.code), ...cambios.map((c) => c.cd).filter((c) => !porCodigo.has(c))];
    const pasos: PasoCds[] = [...new Set(orden)]
      .map((code) => ({ code, total: cambios.filter((c) => c.cd === code).length }))
      .filter((p) => p.total > 0)
      .map((p) => {
        const cd = porCodigo.get(p.code);
        return {
          clave: `${MARCA_CAMBIO_CDS}${p.code}`,
          titulo: cd ? nombreCd(cd) : p.code,
          total: p.total,
          hechas: 0,
          errores: 0,
        };
      });

    const a = await this.datos.crear(pais, usuario, null, { total: cambios.length, pasos });
    // Para el registro de cambios: lo que se pidió; cómo salió queda en la fila
    this.contexto.registrarCambio({ cambios }, { actualizacion: a.id });
    const corrida = this.contexto.ejecutar(async () => {
      this.contexto.identificarUsuario(usuario.id, usuario.email);
      return this.correr(a, cambios, { porCodigo, guardados, pasos }, usuario.email ?? null);
    });
    this.enMarcha.set(a.id, corrida);
    void corrida.catch(() => undefined).finally(() => this.enMarcha.delete(a.id));
    return { ...a, pasos };
  }

  /** La corrida de un cambio de este proceso, para esperarla (los tests) */
  terminado(id: string): Promise<ResultadoEdicionPickingCds> | undefined {
    return this.enMarcha.get(id);
  }

  private async correr(
    a: ActualizacionCds,
    cambios: CambioPickingCds[],
    o: { porCodigo: Map<string, Cd>; guardados: Map<string, IdsCd>; pasos: PasoCds[] },
    por: string | null,
  ): Promise<ResultadoEdicionPickingCds> {
    const resultados: (ResultadoCambioPickingCds | undefined)[] = cambios.map(() => undefined);
    const base = (i: number) => ({ cd: cambios[i].cd, jornada: cambios[i].jornada, fecha: cambios[i].fecha });
    const fallo = (i: number, e: unknown): ResultadoCambioPickingCds => {
      const c = cambios[i];
      this.logger.warn(`Picking de ${c.cd} ${c.jornada} el ${c.fecha}: ${(e as Error).message}`);
      return { ...base(i), ok: false, error: (e as Error).message };
    };
    let hechas = 0;
    let cancelada = false;
    /** El avance, como en una actualización: si ya no sigue en curso (la cancelaron), no se manda nada más */
    const avanzar = async (indices: number[]) => {
      for (const i of indices) {
        const paso = o.pasos.find((p) => p.clave === `${MARCA_CAMBIO_CDS}${cambios[i].cd}`);
        if (paso) {
          paso.hechas++;
          if (!resultados[i]?.ok) paso.errores++;
        }
      }
      hechas += indices.length;
      const ultimo = cambios[indices.at(-1)!];
      const paso = o.pasos.find((p) => p.clave === `${MARCA_CAMBIO_CDS}${ultimo.cd}`);
      if (
        !(await this.datos.latir(a.id, {
          hechas,
          actual: `${paso?.titulo ?? ultimo.cd} ${ultimo.jornada}`,
          pasos: o.pasos,
        }))
      )
        cancelada = true;
    };
    try {
      // Ronda 1, junta por agenda (una lectura y un PUT por jornada, no por día):
      // los cambios de un día y lo que se descuenta en las reasignaciones
      const ronda1 = new Map<string, { i: number; agenda: AgendaIdsCd; cambio: CambioDiaPicking }[]>();
      const destinos = new Map<number, AgendaIdsCd>();
      const sinAgenda: number[] = [];
      cambios.forEach((c, i) => {
        try {
          const agenda = this.agenda(c.cd, c.jornada, o);
          // El destino de una reasignación se busca antes de descontar nada
          if (c.reasignar) destinos.set(i, this.agenda(c.cd, c.reasignar.jornada, o));
          const cambio = c.reasignar
            ? { sumar: -c.reasignar.cantidad }
            : { assigned: c.asignado, sumar: c.sumar, active: c.activa };
          const conCapacidad = cambio.assigned !== undefined || cambio.sumar !== undefined;
          ronda1.set(agenda.scheduleId, [
            ...(ronda1.get(agenda.scheduleId) ?? []),
            { i, agenda, cambio: { dia: c.fecha, ...cambio, sinNegativo: true, desactivarEnNegativo: conCapacidad } },
          ]);
        } catch (e) {
          resultados[i] = fallo(i, e);
          sinAgenda.push(i);
        }
      });
      if (sinAgenda.length) await avanzar(sinAgenda);

      const descontados = new Map<number, { agenda: AgendaIdsCd; antes: CapacityByDay; dia: CapacityByDay }>();
      await enParalelo([...ronda1], AGENDAS_A_LA_VEZ, async ([scheduleId, ops]) => {
        if (cancelada) {
          for (const op of ops) resultados[op.i] = { ...base(op.i), ok: false, error: SE_CANCELO };
          return;
        }
        const { dias } = await this.pickings.cambiarDias(
          scheduleId,
          ops.map((op) => op.cambio),
          a.pais,
        );
        const listos: number[] = [];
        ops.forEach((op, k) => {
          const c = cambios[op.i];
          try {
            const dia = comprobar(dias[k], op.cambio.sumar !== undefined || op.cambio.assigned !== undefined);
            if (c.reasignar) return void descontados.set(op.i, { agenda: op.agenda, antes: dias[k].antes!, dia });
            resultados[op.i] = {
              ...base(op.i),
              ok: true,
              dias: [{ jornada: op.agenda.jornada, registro: registroDe(c.cd, op.agenda.jornada, c.fecha, dia) }],
            };
          } catch (e) {
            resultados[op.i] = fallo(op.i, e);
          }
          listos.push(op.i);
        });
        if (listos.length) await avanzar(listos);
      });

      // Ronda 2: se suma a la otra jornada lo que se descontó. Ya no se cancela:
      // una reasignación no se deja a medias
      const ronda2 = new Map<string, number[]>();
      for (const i of descontados.keys()) {
        const id = destinos.get(i)!.scheduleId;
        ronda2.set(id, [...(ronda2.get(id) ?? []), i]);
      }
      await enParalelo([...ronda2], AGENDAS_A_LA_VEZ, async ([scheduleId, indices]) => {
        const { dias } = await this.pickings.cambiarDias(
          scheduleId,
          indices.map((i) => ({
            dia: cambios[i].fecha,
            sumar: cambios[i].reasignar!.cantidad,
            sinNegativo: true,
            desactivarEnNegativo: true,
          })),
          a.pais,
        );
        for (const [k, i] of indices.entries()) {
          const c = cambios[i];
          const origen = descontados.get(i)!;
          const destino = destinos.get(i)!;
          try {
            const dia = comprobar(dias[k], true);
            resultados[i] = {
              ...base(i),
              ok: true,
              dias: [
                {
                  jornada: origen.agenda.jornada,
                  registro: registroDe(c.cd, origen.agenda.jornada, c.fecha, origen.dia),
                },
                { jornada: destino.jornada, registro: registroDe(c.cd, destino.jornada, c.fecha, dia) },
              ],
            };
          } catch (e) {
            resultados[i] = await this.devolver(c, origen, destino, (e as Error).message, a.pais);
          }
        }
        await avanzar(indices);
      });

      const todos = resultados as ResultadoCambioPickingCds[];
      // También los días de una reasignación que quedó a medias: el reporte enseña cómo quedaron
      const tocados = todos.flatMap((x) => x.dias ?? []);
      const generado = tocados.length ? await this.corregirReporte(a.pais, tocados, por) : null;
      const omitidos = todos.filter((x) => x.error === SE_CANCELO).length;
      const cambiados = todos.filter((x) => x.ok).length;
      const fallidos = todos.length - cambiados - omitidos;
      const errores = todos.filter((x) => !x.ok && x.error !== SE_CANCELO);
      const nombre = (x: ResultadoCambioPickingCds) => {
        const cd = o.porCodigo.get(x.cd);
        return `${cd ? nombreCd(cd) : x.cd} ${x.jornada} el ${ddmm(x.fecha)}`;
      };
      await this.datos.terminar(
        a.id,
        'terminada',
        errores.length
          ? `${errores.length === 1 ? 'Un día no se cambió' : `${errores.length} días no se cambiaron`}: ` +
              errores
                .slice(0, ERRORES_NOMBRADOS)
                .map((x) => `${nombre(x)} (${x.error})`)
                .join('; ') +
              (errores.length > ERRORES_NOMBRADOS ? ` y ${errores.length - ERRORES_NOMBRADOS} más.` : '.')
          : null,
        { total: cambios.length, error: fallidos, sinDatos: 0, omitidas: omitidos, consultados: 0 },
      );
      return { cambiados, fallidos, omitidos, resultados: todos, generado };
    } catch (e) {
      this.logger.error(`Cambio del picking de los CDs de ${a.pais}: ${(e as Error).message}`);
      await this.datos.terminar(a.id, 'fallida', (e as Error).message).catch(() => undefined);
      throw e;
    }
  }

  /** No llegó a la otra jornada: se devuelve lo descontado, como estaba */
  private async devolver(
    c: CambioPickingCds,
    origen: { agenda: AgendaIdsCd; antes: CapacityByDay; dia: CapacityByDay },
    destino: AgendaIdsCd,
    motivo: string,
    pais: string,
  ): Promise<ResultadoCambioPickingCds> {
    const base = { cd: c.cd, jornada: c.jornada, fecha: c.fecha };
    const cantidad = c.reasignar!.cantidad;
    this.logger.warn(`Reasignación de ${c.cd} ${c.jornada} a ${destino.jornada} el ${c.fecha}: ${motivo}`);
    try {
      const vuelta = await this.pickings.cambiarDia(
        origen.agenda.scheduleId,
        c.fecha,
        { assigned: Number(origen.antes.assigned ?? 0), active: !!origen.antes.active },
        pais,
      );
      return {
        ...base,
        ok: false,
        error: `no se pudo sumar a ${destino.jornada} (${motivo}); se devolvió lo descontado a ${origen.agenda.jornada}`,
        dias: [
          {
            jornada: origen.agenda.jornada,
            registro: registroDe(c.cd, origen.agenda.jornada, c.fecha, vuelta.despues),
          },
        ],
      };
    } catch {
      return {
        ...base,
        ok: false,
        error: `se descontaron ${cantidad} de ${origen.agenda.jornada} pero no se pudieron sumar a ${destino.jornada} (${motivo}) ni devolver: revísalo en Ripley`,
        dias: [
          { jornada: origen.agenda.jornada, registro: registroDe(c.cd, origen.agenda.jornada, c.fecha, origen.dia) },
        ],
      };
    }
  }

  /** La agenda de una jornada de un CD, de sus ids guardados (si hay dos, la activa) */
  private agenda(code: string, jornada: string, o: { porCodigo: Map<string, Cd>; guardados: Map<string, IdsCd> }) {
    const cd = o.porCodigo.get(code);
    if (!cd) throw new Error(`El CD ${code} no está en el reporte.`);
    const ids = o.guardados.get(code);
    if (!ids)
      throw new Error(
        `Todavía no se conocen las agendas de ${nombreCd(cd)}: actualiza el reporte y vuelve a intentarlo.`,
      );
    const deLaJornada = ids.agendas.filter((x) => x.jornada.toUpperCase() === jornada.toUpperCase());
    const agenda: AgendaIdsCd | undefined = deLaJornada.find((x) => x.activa) ?? deLaJornada[0];
    if (!agenda) throw new Error(`${nombreCd(cd)} no tiene agenda de picking para la jornada ${jornada}.`);
    return agenda;
  }

  /**
   * Pone los días cambiados en el reporte guardado. Queda anotado en
   * `editado`, que cambia la versión: los paneles abiertos lo vuelven a pedir.
   */
  private async corregirReporte(
    pais: string,
    dias: { jornada: string; registro: Omit<RegistroReporte, 'agendaActiva'> }[],
    por: string | null,
  ): Promise<string | null> {
    const r = await this.datos.leerReporte(pais);
    if (!r) return null;
    const indice = new Map(r.registros.map((x, i) => [clave(x.cd, x.jornada, x.fecha), i]));
    let puestos = 0;
    for (const { registro } of dias) {
      const i = indice.get(clave(registro.cd, registro.jornada, registro.fecha));
      if (i === undefined) continue;
      r.registros[i] = { ...r.registros[i], ...registro };
      puestos++;
    }
    if (!puestos) return null;
    r.editado = { en: new Date().toISOString(), por, dias: puestos };
    await this.datos.guardarReporte(pais, r);
    return r.editado.en;
  }
}
