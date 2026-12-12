import { COMPONENTES_G12, type DefinicionComponente } from './g12.componentes.js';
import type { ComponenteG12, ConfiguracionG12, ItemG12 } from './interfaces/g12.interface.js';

/**
 * Site to store GV (SG), el site to store de gran volumen del CD Aldeas, se
 * configura en su propio apartado (decisión del usuario, 2026-12-11). Hasta que
 * una configuración guardada lo trae, sale **propuesto** con lo que ya hay:
 * "su indicador es la recepción SG que está guardada en la configuración de
 * Solicitudes y su simulación es idéntica a la de la ST".
 *
 * - **Filas**: las tiendas con recepción SG en Solicitudes, del clúster del
 *   cuadro, en el orden del cuadro ST (las que no están en él, al final).
 * - **Simulación**: el ítem ST de esa tienda en su cuadro ST (por el código del
 *   operador), igual, con el servicio SG.
 * - **Recepción**: la agenda SG de Solicitudes (código, servicio y agenda).
 *
 * Lo mismo el DD Courrier BT (2026-12-11), con sus filas por defecto
 * (`filasPorDefecto`, una por OPL) y sin ítems: los pone el usuario; y el
 * picking del CD Aldeas (2026-12-12), con sus dos jornadas ya configuradas
 * (`bloquesPorDefecto`: almacén 20096, servicios S y SG).
 *
 * Solo los cuadros con `semilla` o `filasPorDefecto` que **no están** en lo
 * guardado: uno guardado, aunque sea vacío, se queda como está.
 */
export const sePropone = (d: DefinicionComponente) => !!d.semilla || !!d.filasPorDefecto?.length;

export function conCuadrosPropuestos(guardada: ConfiguracionG12): ConfiguracionG12 {
  const faltan = COMPONENTES_G12.filter((d) => sePropone(d) && !guardada.componentes.some((c) => c.clave === d.clave));
  if (!faltan.length) return guardada;
  return { ...guardada, componentes: [...guardada.componentes, ...faltan.map((d) => proponer(d, guardada))] };
}

const codigoDe = (v: unknown) => String(v ?? '').trim();
const igual = (a: unknown, b: unknown) => codigoDe(a).toUpperCase() === codigoDe(b).toUpperCase();

/** El cuadro propuesto: sus filas por defecto, o (la SG) con la ST y las recepciones SG de Solicitudes */
export function proponer(def: DefinicionComponente, config: ConfiguracionG12): ComponenteG12 {
  if (!def.semilla)
    return {
      clave: def.clave,
      filas: (def.filasPorDefecto ?? []).map((nombre) => ({ nombre })),
      bloques: structuredClone(def.bloquesPorDefecto ?? []),
    };
  const { de, cluster, servicio } = def.semilla;
  const vacio: ComponenteG12 = { clave: def.clave, filas: [], bloques: [] };

  const recepciones = (config.solicitudes?.agendas ?? []).filter(
    (a) =>
      a.tipo === 'recepcion' &&
      a.cluster === cluster &&
      igual(a.campos.servicio, servicio) &&
      codigoDe(a.campos.codigo),
  );
  if (!recepciones.length) return vacio;

  const origen = config.componentes.find((c) => c.clave === de);
  const simulacionesSt = (origen?.bloques ?? [])
    .filter((b) => b.tipo === 'simulacion')
    .flatMap((b) => b.items)
    .filter((i) => igual(i.campos.servicio, 'ST'));
  const recepcionesSt = (origen?.bloques ?? []).filter((b) => b.tipo === 'recepcion').flatMap((b) => b.items);

  // El código de la tienda de cada fila del cuadro ST: el operador de su simulación o el de su recepción
  const codigoDeFila = new Map<string, string>();
  for (const i of [...simulacionesSt, ...recepcionesSt]) {
    const codigo = codigoDe(i.campos.operador ?? i.campos.codigo);
    if (codigo && !codigoDeFila.has(i.fila)) codigoDeFila.set(i.fila, codigo);
  }
  const ordenSt = (origen?.filas ?? []).map((f) => f.nombre);
  const posicion = (codigo: string) => {
    const k = ordenSt.findIndex((f) => codigoDeFila.get(f) === codigo);
    return k < 0 ? Number.MAX_SAFE_INTEGER : k;
  };

  const filas: string[] = [];
  const simulaciones: ItemG12[] = [];
  const agendas: ItemG12[] = [];
  const vistas = new Set<string>();
  const ordenadas = recepciones
    .map((a, k) => ({ a, k, codigo: codigoDe(a.campos.codigo) }))
    .sort((x, y) => posicion(x.codigo) - posicion(y.codigo) || x.k - y.k);

  for (const { a, codigo } of ordenadas) {
    // El nombre de la fila: el de la tienda en el cuadro ST; si no está, el de Solicitudes
    const enSt = ordenSt.find((f) => codigoDeFila.get(f) === codigo);
    let fila = enSt ?? a.nombre.trim();
    if (!fila) continue;
    if (vistas.has(fila.toUpperCase())) fila = `${fila} (${codigo})`;
    if (vistas.has(fila.toUpperCase())) continue;
    vistas.add(fila.toUpperCase());
    filas.push(fila);

    const st = simulacionesSt.find((i) => codigoDe(i.campos.operador) === codigo);
    if (st) simulaciones.push({ fila, campos: { ...st.campos, servicio } });
    agendas.push({
      fila,
      campos: {
        codigo,
        servicio,
        ...(codigoDe(a.campos.agenda) ? { agenda: codigoDe(a.campos.agenda) } : {}),
      },
    });
  }

  return {
    clave: def.clave,
    filas: filas.map((nombre) => ({ nombre })),
    bloques: [
      ...(simulaciones.length
        ? [{ tipo: 'simulacion' as const, nota: `${servicio}: la simulación ST de cada tienda`, items: simulaciones }]
        : []),
      { tipo: 'recepcion' as const, nota: `Recepción ${servicio} de Solicitudes`, items: agendas },
    ],
  };
}
