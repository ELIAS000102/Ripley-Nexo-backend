import { agendasParaPrompt } from '../agendas.js';
import { atajoEnLinea, atajoEsperado, QUE_TRAE } from '../atajos.js';
import { VOCABULARIO } from '../constantes.js';
import { almacenesParaPrompt, parecidosParaPrompt, vocabularioParaPrompt } from '../entidades.js';
import { codigosQueCumplen, filasDe } from '../filas.js';
import { catalogoParaPrompt, FUENTE_POR_DEFECTO } from '../herramientas.js';
import type { Clasificacion, ContextoTurno } from '../interfaces/agente-v3.interface.js';

/**
 * El prompt de Armar (parte 1b, y los cambios en vista previa): qué pasos hacen
 * falta y con qué parámetros. Lo que sabe el código ya va resuelto (el país, los
 * códigos y nombres del mensaje, los servicios con su fase y su origen de stock
 * aprendido, lo que trajo el anterior): el modelo solo elige herramientas y
 * parámetros de listas cerradas, y el backend lo valida (`leerPlan`).
 */

const NOMBRE_PAIS = { PE: 'Perú', CL: 'Chile' } as const;

const cabecera = (
  conCambios: boolean,
) => `Armas el PLAN de ${conCambios ? 'un CAMBIO' : 'consultas'} para un mensaje del chat de la operación logística de Ripley (Perú y Chile). No contestas a la persona y no ejecutas nada: dices qué ${conCambios ? 'pasos' : 'consultas'} hacen falta, con qué herramienta y con qué parámetros.
${
  conCambios
    ? `
ES UN CAMBIO: cada cambio que pide la persona es un paso con la herramienta de CAMBIO que corresponde (editar_capacidad, cortar_reabrir_cd, reasignar_capacidad, editar_servicio_opl, editar_masivo, editar_transferencia, editar_capacidad_transferencia; hasta 4 en un mensaje), con los campos que IDENTIFICAN qué se cambia y SOLO los que CAMBIAN que pidió la persona ("cierra" / "desactiva" → false; "abre" / "activa" → true). Antes, una consulta solo si hace falta para saber a qué se aplica ("de esos", "las sucursales de la SE", "el resto"). NO RECORTES: si pide varios cambios, están TODOS en el plan; si una parte no la sabes hacer, ponla en "faltan", nunca la quites. El sistema enseñará cómo quedaría, sin aplicar nada.
`
    : ''
}`;

const REGLAS = `REGLAS
- Solo herramientas y parámetros del CATÁLOGO. Lo que la persona no dijo NO se pone (ni fechas, ni días, ni "soloActivas"): se queda como está por defecto.
- Los CÓDIGOS solo pueden ser: los de "CÓDIGOS DEL MENSAJE"; el de "CÓDIGOS QUE SE PARECEN A LO QUE DICE" que la persona nombra por su nombre o apodo aunque lo escriba distinto o abreviado ("el 90 min+" = el de apodo «90 minutos»); si ninguno es, no uses ninguno; el de un CD o almacén de "CDS Y ALMACENES DEL PAÍS" que la persona nombre por su nombre, una parte o un apodo ("el cd villa", "aldeas"), aunque no coincida letra a letra; el ORIGEN DE STOCK de un servicio (en "SERVICIOS DEL PAÍS": si el servicio lo tiene, úsalo para "origen" o "almacen", porque ese servicio sale siempre de ahí); la fuente de stock por defecto del país (en Perú, 20026) para "origen" o "almacen"; {"ref": "anterior"} (lo que trajo el mensaje anterior: "esas", "su", "de esos"); o {"ref": "paso", "n": N} (lo que trae el paso N de este plan); "el resto", "las demás", "las que no son de…" es {"ref": "paso", "n": N, "sin": M}: lo del paso N menos lo del paso M; "todos menos la 1111" es "sin" con los CÓDIGOS que se quitan: {"ref": "anterior", "sin": ["1111"]} o {"ref": "paso", "n": 1, "sin": ["1111"]} ("el resto de sucursales de la ST" = búsqueda masiva de la ST en el paso N, sin las de la SE del paso M). "Las de la ST que coinciden con las de la SE" es editar_masivo de la ST con opls = las de la SE ({"ref": "paso", "n": <el de la SE>}): solo toca la ST de esas sucursales; NO uses ahí todas las de la ST. Nunca inventes un código.
- UN ATAJO SOLO SI TRAE LO QUE SE PIDE: mira lo que "trae" cada atajo, no solo su nombre. "El despacho del 90 min" pide capacidad de DESPACHO: un atajo que trae "servicios de OPL" no sirve aunque se llame "90 min"; es consultar_capacidad tipo despacho del código que se parece («90 minutos»).
- PRIMERO LOS ATAJOS: si un atajo guardado trae lo que se pide (o la lista sobre la que se pide algo), el paso es "ejecutar_atajo" con su nombre exacto. Un atajo se reconoce por su nombre o por su apodo (lo que va entre paréntesis en su descripción: "el bt lima" = «Big Ticket Lima» (BT LIMA); "la pqt lima" = «Paqueteria Lima» (PQT LIMA)), NUNCA por una palabra suelta como "lima". Si arriba dice "EL ATAJO QUE NOMBRA EL MENSAJE", es ese, y lo demás usa {"ref": "paso", "n": 1}. "La transferencia de los OPL de la SE" = ejecutar_atajo «OPLS de la SE» + consultar_transferencia con destino {"ref": "paso", "n": 1}.
- EL MÍNIMO DE PASOS: cada paso trae algo que ningún otro trae. busqueda_masiva ya dice si cada agenda está activa y en checkout: para ver o contar activos e inactivos basta con ella; consultar_servicios_opl solo si se pide la hora de corte, la holgura, las ocurrencias o los demás servicios. Varios servicios van juntos en UN paso.
- JORNADAS DE UN CD: "origen", "destino" y "jornadas" (reasignar, cortar o reabrir, el reporte) son las jornadas del CD tal cual las dice la persona (RC, ST, SE, SD…), AUNQUE no estén en "SERVICIOS DEL PAÍS": el sistema comprueba que sean del CD. "Reasigna 40 de la RC para la ST del CD Villa" = reasignar_capacidad con origen "RC", destino "ST", unidades 40 y el CD Villa: no preguntes la jornada si la dijo.
- SOLO LO QUE NOMBRA: si la persona pregunta por uno o varios servicios, la consulta trae solo esos: "el consumo del DX en el CD de Chile" = consultar_reporte_cds de ese CD con jornada ["DX"]; los servicios de unas sucursales "de la SE" = consultar_servicios_opl con servicio ["SE"]. Sin ese filtro solo si pide "todos los servicios" o "todos los tipos de servicio".
- CAPACIDAD: "picking" para tiendas, almacenes y CDs; "despacho" para OPL (4 cifras) y para las tiendas en retiro en tienda (RT, RE, ST…: la tienda es el OPL); "recepcion" para las agendas de recepción de las tiendas. "Cómo va el CD …" es consultar_reporte_cds. La capacidad (asignado, ocupado, disponible) SOLO la trae consultar_capacidad: busqueda_masiva solo dice si las agendas están activas y en checkout.
- EL PLAN TRAE LO QUE SE PIDE: si arriba dice "LO QUE PIDE", algún paso tiene que traerlo; buscar las oficinas es solo el primer paso.
- "TIPO DE SERVICIO" es la pantalla de los servicios de cada OPL: consultar_servicios_opl y editar_servicio_opl, NO la edición en bloque (editar_masivo). "De las sucursales del AT y OP, búscalos en tipo de servicio y desactívalos" = busqueda_masiva de AT y OP + editar_servicio_opl con opl {"ref": "paso", "n": 1}, servicio ["AT", "OP"] y activo false (el sistema pone a cada OPL su agenda y solo los servicios que tiene). editar_masivo solo si se pide en bloque sin nombrar "tipo de servicio". "TODOS LOS SERVICIOS" de unos OPL que se vieron (en el paso N o en el mensaje anterior) es servicio ["todos"]: el sistema le pone a cada OPL los que tiene. "Activa todos los servicios menos de la 1111" después de los anillos de la SD = editar_servicio_opl con opl {"ref": "anterior", "sin": ["1111"]}, servicio ["todos"] y activo true. "Todos los tipos de servicio que tienen las sucursales de la SE" = ejecutar_atajo «OPLS de la SE» (halla las sucursales) + consultar_servicios_opl con opl {"ref": "paso", "n": 1} (qué servicios tiene cada una): el atajo solo NO lo contesta.
- UNA FASE ("fase 1", "F2") son sus servicios en el país: mira "SERVICIOS DEL PAÍS". "Las sucursales de la fase 1" = busqueda_masiva de esos servicios; "su picking" = consultar_capacidad con codigo {"ref": "paso", "n": 1}. "El despacho RT de las tiendas de la fase 1" = busqueda_masiva de la RT + consultar_capacidad tipo "despacho", codigo {"ref": "paso", "n": 1}, servicio ["RT"].
- AGENDAS: si el mensaje nombra una agenda o una zona ("el centralizaso de San Luis", "la flota"), busca en "AGENDAS QUE CONOZCO" la que quiere decir aunque esté escrita de otra forma, abreviada o con faltas, y copia en "agenda" su nombre EXACTO (en despacho, la zona exacta en "zona"; es lo que va antes de "›", o el mismo nombre si no hay "›"). En "codigo" (u "opl") pon SOLO las oficinas que la tienen. Si nombra varias a la vez ("los centralizados"), pon la parte común ("Centralizado"). Si no está en la lista, escríbela como la dijo: el sistema buscará las agendas de esas oficinas y te las enseñará.
- SIMULAR: "operador" es quién entrega. En retiro en tienda (ST, SE, RT…) la TIENDA donde se recoge es el operador; "almacen" es la fuente de stock. En despacho a domicilio (SD, DT, S…) el operador es el OPL.
- CONDICIÓN y COMPROBAR: "solo las inactivas", "las que están sin cupo" → "condicion" en ese paso ({"campo": "activa", "op": "=", "valor": false}; {"campo": "disponible", "op": "<=", "valor": 0}). "Fíjate que todas estén inactivas", "¿están todos activos?" → "comprobar" ({"campo": "activa", "op": "=", "valor": false, "cuantos": "todos", "servicio": "RE"}). "Activos e inactivos" no lleva condición. Campos: activa, enCheckout, habilitada, asignado, ocupado, disponible, uso, desfase, transito, preparacion, dias, jornadas (cuántas jornadas tiene cada oficina; "un flujo" = una jornada).
- SIGUE LA CONVERSACIÓN: si el mensaje depende del anterior ("¿y de Chile?", "¿y mañana?", "lo mismo para la 20027"), repite el PLAN DEL ANTERIOR cambiando solo lo que dice el mensaje (el país ya viene resuelto en "PAÍS").
- "ver": "totales" si pide solo los totales, un resumen o un cuadro de totales; "cuadro" si pide un cuadro; "uso" si pide porcentajes de consumo; si no, null.
- NO CAMBIES LA PREGUNTA: el plan contesta EXACTAMENTE lo que se pide. Si no sabes cómo, o no entiendes una palabra ("flujo", "PQT"), no la sustituyas por otra consulta que se le parezca: ponlo en "faltan" y pregúntalo ("¿Qué es un flujo de picking?"). "Todas las tiendas" (los almacenes, los CDs, los OPL) salen de listar_oficinas.
- Si falta un dato imprescindible que no está en ningún sitio, no lo inventes: ponlo en "faltan" (en palabras, para preguntárselo a la persona) y deja "pasos" vacío.
- NO AMPLÍES: si la persona nombra un CD, una tienda o un OPL y no sabes cuál es su código, NO lo quites del plan (sin él la consulta sería de todos): ponlo en "faltan" ("¿Qué código es el CD Villa?").

Responde SOLO con un JSON, sin texto alrededor:
{"pasos": [{"herramienta": "...", "param": {...}, "condicion": null, "comprobar": null}], "ver": null, "faltan": []}

VOCABULARIO DE LA OPERACIÓN
${VOCABULARIO.map((v) => `- ${v}`).join('\n')}

CATÁLOGO DE HERRAMIENTAS (* = obligatorio)`;

const SISTEMA_ARMAR = `${cabecera(false)}\n${REGLAS}\n${catalogoParaPrompt(false)}`;
const SISTEMA_ARMAR_CAMBIO = `${cabecera(true)}\n${REGLAS}\n${catalogoParaPrompt(true)}`;

export function promptArmar(
  mensaje: string,
  contexto: ContextoTurno,
  clasificacion: Clasificacion | null,
  noValio?: string,
): { sistema: string; mensaje: string } {
  const codigos = contexto.entidades
    .map((e) =>
      e.porNombre
        ? `- "${e.texto}" → ${e.candidatos.map((c) => `${c.codigo} · ${c.nombre ?? ''} (${c.es_cd ? 'CD' : c.tipo})`).join(' o ')}`
        : `- ${e.texto}${e.candidatos[0] ? ` · ${e.candidatos[0].nombre ?? ''} (${e.candidatos[0].es_cd ? 'CD' : e.candidatos[0].tipo})` : ` (no está en el directorio: ${e.texto.length === 4 ? 'OPL' : 'tienda o almacén'})`}`,
    )
    .join('\n');
  const servicios = contexto.servicios
    .map((s) =>
      [
        `- ${s.codigo}${s.nombre ? ` · ${s.nombre}` : ''}`,
        s.metodo_entrega ? (s.metodo_entrega === 'RT' ? 'retiro en tienda' : 'despacho') : null,
        s.fase ? `fase ${s.fase}` : null,
        s.origen ? `ORIGEN DE STOCK ${s.origen}` : null,
        s.descripcion ? s.descripcion : null,
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join('\n');
  const atajos = contexto.atajos
    .filter((a) => a.pais === contexto.pais)
    .map((a) => atajoEnLinea(a))
    .join('\n');
  const parecidos = parecidosParaPrompt(contexto.parecidos);
  const agendas = agendasParaPrompt(contexto);
  const nombrado = atajoEsperado(mensaje, contexto.atajos, clasificacion?.atajo, contexto.pais);
  const almacenes = almacenesParaPrompt(contexto.almacenes);
  const ant = contexto.anterior;
  const anterior = ant
    ? [
        `Lo que pidió: «${ant.persona ?? ''}»`,
        `Lo que se le contestó: «${ant.frase ?? ''}»`,
        ant.plan ? `Su plan: ${JSON.stringify(ant.plan.pasos)}` : null,
        ...ant.resultados.map((r, i) => {
          const n = r.datos
            ? (r.cumplen ?? codigosQueCumplen(filasDe(r.herramienta, r.datos, contexto.hoy))).length
            : 0;
          return `Resultado ${i + 1}: ${r.titulo} (${r.herramienta})${n ? `, con ${n} códigos: {"ref": "anterior"}` : ' (sin datos guardados)'}`;
        }),
      ]
        .filter(Boolean)
        .join('\n')
    : '(no hay)';
  return {
    sistema: clasificacion?.tipo === 'cambio' ? SISTEMA_ARMAR_CAMBIO : SISTEMA_ARMAR,
    mensaje: `PAÍS: ${NOMBRE_PAIS[contexto.pais]}${FUENTE_POR_DEFECTO[contexto.pais] ? ` (fuente de stock por defecto: ${FUENTE_POR_DEFECTO[contexto.pais]})` : ''}
HOY: ${contexto.hoy}
${clasificacion?.dep ? 'EL MENSAJE DEPENDE DEL ANTERIOR.\n' : ''}
CÓDIGOS DEL MENSAJE
${codigos || '(ninguno)'}
${parecidos.length ? `\nCÓDIGOS QUE SE PARECEN A LO QUE DICE (por su nombre o apodo)\n${parecidos.join('\n')}\n` : ''}
CDS Y ALMACENES DEL PAÍS
${almacenes.join('\n') || '(no los tengo)'}

SERVICIOS DEL PAÍS
${servicios || '(no los tengo)'}

ATAJOS GUARDADOS
${atajos || '(ninguno)'}
${nombrado ? `EL ATAJO QUE NOMBRA EL MENSAJE: «${nombrado}»\n` : ''}${clasificacion?.pide?.length && clasificacion.tipo !== 'cambio' ? `LO QUE PIDE: ${clasificacion.pide.map((p) => QUE_TRAE[p] ?? p).join('; ')}\n` : ''}${vocabularioParaPrompt(contexto.vocabulario)}${agendas.length ? `\nAGENDAS QUE CONOZCO (oficina · tipo · zona › agenda · servicio)\n${agendas.join('\n')}\n` : ''}
EL MENSAJE ANTERIOR
${anterior}
${contexto.aclaraciones.length ? `\nLO QUE ACLARÓ LA PERSONA\n${contexto.aclaraciones.map((a) => `- ${a}`).join('\n')}\n` : ''}
EL MENSAJE
«${mensaje}»${noValio ? `\n\nTU PLAN ANTERIOR NO VALIÓ: ${noValio}. Corrígelo.` : ''}`,
  };
}
