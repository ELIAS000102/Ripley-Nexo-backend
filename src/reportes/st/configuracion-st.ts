import { plano } from '../../nucleo/texto.js';
import type {
  BloqueoSt,
  ConfiguracionSt,
  GrupoCfgSt,
  IdsAgendaSt,
  SimulacionCfgSt,
  TablaPickingSt,
  TiendaCfgSt,
  TiendaPickingSt,
} from './interfaces/reporte-st.interface.js';

/*
 * La configuración del Reporte ST sin base de datos ni Ripley: cómo se
 * normaliza y comprueba (al guardar y al importar el Excel), cómo se pasa la
 * de antes (con los ids elegidos en el panel) a la de ahora (con códigos y
 * nombres, como el G12) y la firma de cada cosa cuyos ids se guardan.
 */

export const GRUPOS_MAXIMOS = 20;
export const TIENDAS_MAXIMAS = 100;
export const BLOQUEOS_MAXIMOS = 300;
export const SEMANAS_POR_DEFECTO = 4;
export const SEMANAS_MAXIMAS = 8;
export const DIAS_PICKING_POR_DEFECTO = 7;
export const DIAS_PICKING_MAXIMOS = 30;

const CODIGO = /^\d{3,6}$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** «22:00», «9:30» o «22:00:00» → «22:00»; null si va vacía; NaN si no es una hora */
export function horaDeCorte(v: unknown): string | null | number {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(t);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return NaN;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

export const configuracionVaciaSt = (): ConfiguracionSt => ({
  version: 4,
  grupoLeadtimeId: null,
  horaCorte: null,
  simulacion: null,
  bloqueos: [],
  grupos: [],
  pickingRt: [],
  pickingDt: [],
});

export const NOMBRE_PICKING: Record<TablaPickingSt, string> = { pickingRt: 'Picking RT', pickingDt: 'Picking DT' };

const texto = (v: unknown, max = 160) =>
  String(v ?? '')
    .trim()
    .slice(0, max);
const codigo = (v: unknown) =>
  String(v ?? '')
    .trim()
    .replace(/\.0+$/, '');
function entero(v: unknown, min: number, max: number): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
}

/** Lo que llega (del panel o de un Excel), limpio y comprobado. Los errores dicen dónde */
export function normalizarConfiguracionSt(entrada: unknown): { configuracion: ConfiguracionSt; errores: string[] } {
  const e = (entrada ?? {}) as Record<string, unknown>;
  const errores: string[] = [];

  const grupoLeadtimeId = texto(e.grupoLeadtimeId, 60) || null;
  if (grupoLeadtimeId && !UUID.test(grupoLeadtimeId))
    errores.push('El grupo de Lead time no es válido: elígelo de la lista.');
  const corte = horaDeCorte(e.horaCorte);
  if (typeof corte === 'number') errores.push('La hora de corte va en 24 horas, como 22:00.');
  const horaCorte = typeof corte === 'string' ? corte : null;

  let simulacion: SimulacionCfgSt | null = null;
  const s = e.simulacion as Record<string, unknown> | null | undefined;
  if (s && (texto(s.sku) || texto(s.almacen))) {
    simulacion = {
      almacen: codigo(s.almacen),
      sku: codigo(s.sku),
      metodo: texto(s.metodo, 10).toUpperCase() || 'RT',
      servicio: texto(s.servicio, 10).toUpperCase() || 'ST',
      canal: texto(s.canal, 10).toUpperCase() || 'TVI',
    };
    if (!CODIGO.test(simulacion.almacen)) errores.push('Simulación: el almacén es su código, de 3 a 6 cifras (10095).');
    if (!/^\d{4,20}$/.test(simulacion.sku)) errores.push('Simulación: el SKU son solo cifras.');
  }

  const grupos: GrupoCfgSt[] = [];
  const nombres = new Set<string>();
  const enGrupo = new Map<string, string>();
  for (const [gi, gEntrada] of ((e.grupos as unknown[]) ?? []).entries()) {
    const g = (gEntrada ?? {}) as Record<string, unknown>;
    const nombre = texto(g.nombre, 80);
    const donde = `Grupo ${gi + 1}${nombre ? ` (${nombre})` : ''}`;
    const suLeadtime = texto(g.grupoLeadtimeId, 60);
    if (suLeadtime && !UUID.test(suLeadtime))
      errores.push(`${donde}: su grupo de Lead time no es válido, elígelo de la lista.`);
    if (!nombre) errores.push(`${donde}: falta el nombre.`);
    else if (nombres.has(plano(nombre))) errores.push(`El grupo "${nombre}" está dos veces.`);
    nombres.add(plano(nombre));

    const tiendas: TiendaCfgSt[] = [];
    for (const [ti, tEntrada] of ((g.tiendas as unknown[]) ?? []).entries()) {
      const t = (tEntrada ?? {}) as Record<string, unknown>;
      const tienda: TiendaCfgSt = {
        codigo: codigo(t.codigo),
        nombre: texto(t.nombre),
        agendaRecepcion: texto(t.agendaRecepcion),
        origen: codigo(t.origen),
        agendaTransferencia: texto(t.agendaTransferencia),
        region: texto(t.region, 120),
        provincia: texto(t.provincia, 120),
        distrito: texto(t.distrito, 120),
      };
      const dondeT = `${nombre || donde}, tienda ${tienda.codigo || ti + 1}`;
      if (!CODIGO.test(tienda.codigo)) errores.push(`${dondeT}: el código son de 3 a 6 cifras.`);
      if (!tienda.nombre) errores.push(`${dondeT}: falta el nombre.`);
      if (!tienda.agendaRecepcion) errores.push(`${dondeT}: falta la agenda de recepción.`);
      // La transferencia es opcional; con agenda, hace falta de dónde sale
      if (tienda.agendaTransferencia && !CODIGO.test(tienda.origen))
        errores.push(`${dondeT}: el origen de la transferencia es el código de la sucursal (10095).`);
      if (tienda.distrito && !tienda.region && !esCodigoDistrito(tienda.distrito))
        errores.push(`${dondeT}: con el nombre del distrito hace falta la región (o escribe su código, como 08314).`);
      const otro = enGrupo.get(tienda.codigo);
      if (otro !== undefined)
        errores.push(`La tienda ${tienda.codigo} está en "${otro}" y en "${nombre}": solo puede estar en uno.`);
      else enGrupo.set(tienda.codigo, nombre);
      tiendas.push(tienda);
    }
    grupos.push({ nombre, ...(suLeadtime ? { grupoLeadtimeId: suLeadtime } : {}), tiendas });
  }
  if (grupos.length > GRUPOS_MAXIMOS) errores.push(`Son demasiados grupos: el máximo es ${GRUPOS_MAXIMOS}.`);
  if (enGrupo.size > TIENDAS_MAXIMAS) errores.push(`Son demasiadas tiendas: el máximo es ${TIENDAS_MAXIMAS}.`);

  // Los pickings van aparte. Una configuración de antes los traía en cada tienda (agendaRt, agendaDt)
  const deTiendas = (clave: 'agendaRt' | 'agendaDt') =>
    ((e.grupos as unknown[]) ?? []).flatMap((g) =>
      (((g as Record<string, unknown>)?.tiendas as unknown[]) ?? [])
        .map((t) => t as Record<string, unknown>)
        .filter((t) => texto(t?.[clave]))
        .map((t) => ({
          grupo: (g as Record<string, unknown>).nombre,
          codigo: t.codigo,
          nombre: t.nombre,
          agenda: t[clave],
        })),
    );
  const picking = (tabla: TablaPickingSt): TiendaPickingSt[] => {
    const lista = Array.isArray(e[tabla])
      ? (e[tabla] as unknown[])
      : deTiendas(tabla === 'pickingRt' ? 'agendaRt' : 'agendaDt');
    const vistos = new Set<string>();
    const r: TiendaPickingSt[] = [];
    for (const [i, x] of lista.entries()) {
      const t = (x ?? {}) as Record<string, unknown>;
      const tienda: TiendaPickingSt = {
        grupo: texto(t.grupo, 80),
        codigo: codigo(t.codigo),
        nombre: texto(t.nombre),
        agenda: texto(t.agenda),
      };
      const donde = `${NOMBRE_PICKING[tabla]}, tienda ${tienda.codigo || i + 1}`;
      if (!CODIGO.test(tienda.codigo)) errores.push(`${donde}: el código son de 3 a 6 cifras.`);
      if (!tienda.nombre) errores.push(`${donde}: falta el nombre.`);
      if (!tienda.agenda) errores.push(`${donde}: falta la agenda.`);
      if (vistos.has(tienda.codigo))
        errores.push(`${NOMBRE_PICKING[tabla]}: la tienda ${tienda.codigo} está dos veces.`);
      vistos.add(tienda.codigo);
      r.push(tienda);
    }
    if (r.length > TIENDAS_MAXIMAS)
      errores.push(`${NOMBRE_PICKING[tabla]}: son demasiadas tiendas, el máximo es ${TIENDAS_MAXIMAS}.`);
    return r;
  };
  const pickingRt = picking('pickingRt');
  const pickingDt = picking('pickingDt');

  const bloqueos: BloqueoSt[] = [];
  for (const [bi, bEntrada] of ((e.bloqueos as unknown[]) ?? []).entries()) {
    const b = (bEntrada ?? {}) as Record<string, unknown>;
    const tipo = plano(b.tipo) === 'feriado' ? 'feriado' : plano(b.tipo) === 'inventario' ? 'inventario' : null;
    const bloqueo: BloqueoSt = {
      codigo: codigo(b.codigo),
      tipo: tipo ?? 'inventario',
      desde: texto(b.desde, 10),
      hasta: texto(b.hasta, 10),
      nota: texto(b.nota, 120) || null,
    };
    const donde = `Inventarios y feriados, fila ${bi + 1}`;
    if (!CODIGO.test(bloqueo.codigo)) errores.push(`${donde}: el código de la tienda son de 3 a 6 cifras.`);
    if (!tipo) errores.push(`${donde}: el tipo es "inventario" o "feriado".`);
    if (!FECHA.test(bloqueo.desde) || !FECHA.test(bloqueo.hasta))
      errores.push(`${donde}: las fechas van como AAAA-MM-DD.`);
    else if (bloqueo.hasta < bloqueo.desde) errores.push(`${donde}: termina antes de empezar.`);
    bloqueos.push(bloqueo);
  }
  if (bloqueos.length > BLOQUEOS_MAXIMOS)
    errores.push(`Son demasiados inventarios y feriados: el máximo es ${BLOQUEOS_MAXIMOS}.`);

  return {
    configuracion: {
      version: 4,
      grupoLeadtimeId,
      horaCorte,
      simulacion,
      bloqueos,
      grupos,
      pickingRt,
      pickingDt,
    },
    errores,
  };
}

/* ───────── El Lead time de cada grupo de tiendas ───────── */

/** Un grupo de Lead time (null: sin vincular) y los grupos de tiendas que lo usan */
export interface VinculoLeadtime {
  id: string | null;
  grupos: string[];
}

/**
 * Los grupos de Lead time que hacen falta, cada uno una vez: el de cada grupo
 * de tiendas o, si no tiene, el general (2026-12-24: Chile usa uno para todas;
 * Perú, uno para Lima y otro para provincia).
 */
export function vinculosDeLeadtime(c: Pick<ConfiguracionSt, 'grupoLeadtimeId' | 'grupos'>): VinculoLeadtime[] {
  const vinculos = new Map<string | null, string[]>();
  for (const g of c.grupos) {
    if (!g.tiendas.length) continue;
    const id = g.grupoLeadtimeId || c.grupoLeadtimeId || null;
    vinculos.set(id, [...(vinculos.get(id) ?? []), g.nombre]);
  }
  if (!vinculos.size) vinculos.set(c.grupoLeadtimeId || null, []);
  return [...vinculos].map(([id, grupos]) => ({ id, grupos }));
}

/* ───────── Las firmas: con qué se buscan los ids de cada cosa ───────── */

export const firmaRecepcion = (t: Pick<TiendaCfgSt, 'codigo' | 'agendaRecepcion'>) =>
  `recepcion|${t.codigo}|${plano(t.agendaRecepcion)}`;
/** El distrito escrito como su código de Ripley (el IDENTIFIER del Excel): "08314" */
export const esCodigoDistrito = (distrito: string) => /^\d{4,6}$/.test(distrito.trim());

export const firmaPicking = (codigo: string, servicio: 'RT' | 'DT', agenda: string) =>
  `picking|${servicio}|${codigo}|${plano(agenda)}`;
export const firmaTransferencia = (t: Pick<TiendaCfgSt, 'codigo' | 'origen' | 'agendaTransferencia'>) =>
  `transferencia|${t.origen}|${t.codigo}|${plano(t.agendaTransferencia)}`;
export const firmaSimulacion = (
  t: Pick<TiendaCfgSt, 'codigo' | 'region' | 'provincia' | 'distrito'>,
  almacen: string,
) => `simulacion|${t.codigo}|${plano(t.region)}|${plano(t.provincia)}|${plano(t.distrito)}|${almacen}`;

/* ───────── La configuración de antes (ids elegidos en el panel) ───────── */

interface AgendaV1 {
  scheduleId: string;
  capacityId: string;
  nombre: string;
  servicio?: string | null;
  origen?: { code: string | null; nombre: string } | null;
  destino?: { code: string | null; nombre: string };
}
interface TiendaV1 {
  codigo: string;
  nombre: string;
  recepcion: AgendaV1;
  transferencia: AgendaV1;
  lugar?: { region: string; comuna: string } | null;
  recepcionDesde?: number | null;
}
interface ConfiguracionV1 {
  grupos?: Array<{ nombre: string; recepcionDesde?: number | null; tiendas: TiendaV1[] }>;
  cd?: { codigo: string } | null;
  simulacion?: { sku: string; metodo: string; servicio: string; canal?: string } | null;
  bloqueos?: BloqueoSt[];
}

/**
 * La configuración guardada, en la forma de ahora. La de antes (el panel de
 * prueba elegía las agendas y guardaba sus ids) se pasa a códigos y nombres, y
 * sus ids salen como semillas: la primera actualización los guarda en `st_ids`
 * sin volver a buscarlos.
 */
export function aConfiguracionActual(guardada: unknown): {
  configuracion: ConfiguracionSt;
  semillas: Map<string, IdsAgendaSt>;
} {
  const semillas = new Map<string, IdsAgendaSt>();
  if (!guardada) return { configuracion: configuracionVaciaSt(), semillas };
  const version = (guardada as { version?: number }).version;
  if (version === 4) return { configuracion: guardada as ConfiguracionSt, semillas };
  // La v3 llevaba las semanas y el «recepción desde»; la v2, además, los pickings en cada tienda
  if (version === 2 || version === 3)
    return { configuracion: normalizarConfiguracionSt(guardada).configuracion, semillas };

  const v1 = guardada as ConfiguracionV1;
  const grupos: GrupoCfgSt[] = (v1.grupos ?? []).map((g) => ({
    nombre: g.nombre,
    tiendas: g.tiendas.map((t) => {
      const tienda: TiendaCfgSt = {
        codigo: t.codigo,
        nombre: t.nombre,
        agendaRecepcion: t.recepcion.nombre,
        origen: t.transferencia.origen?.code ?? v1.cd?.codigo ?? '',
        agendaTransferencia: t.transferencia.nombre,
        region: t.lugar?.region ?? '',
        provincia: '',
        distrito: t.lugar?.comuna ?? '',
      };
      const agenda = (a: AgendaV1): IdsAgendaSt => ({
        scheduleId: a.scheduleId,
        capacityId: a.capacityId,
        nombre: a.nombre,
        servicio: a.servicio ?? null,
        ...(a.origen !== undefined ? { origen: a.origen } : {}),
        ...(a.destino ? { destino: a.destino } : {}),
      });
      semillas.set(firmaRecepcion(tienda), agenda(t.recepcion));
      if (tienda.origen) semillas.set(firmaTransferencia(tienda), agenda(t.transferencia));
      return tienda;
    }),
  }));
  return {
    configuracion: {
      version: 4,
      grupoLeadtimeId: null,
      simulacion:
        v1.simulacion && v1.cd
          ? {
              almacen: v1.cd.codigo,
              sku: v1.simulacion.sku,
              metodo: v1.simulacion.metodo,
              servicio: v1.simulacion.servicio,
              canal: v1.simulacion.canal ?? 'TVI',
            }
          : null,
      bloqueos: v1.bloqueos ?? [],
      grupos,
      pickingRt: [],
      pickingDt: [],
    },
    semillas,
  };
}
