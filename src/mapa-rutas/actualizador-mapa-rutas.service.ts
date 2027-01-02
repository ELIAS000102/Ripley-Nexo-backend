import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { RutaDistrito } from '../configuracion/rutas/interfaces/rutas.interface.js';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { cancelarActualizacion, EstadoPorPais, LATIDO_MS } from '../reportes/comun/actualizaciones.js';
import { delUsuario, otrosReportesEnCurso, type OtroReporteEnCurso } from '../reportes/comun/turno-pais.js';
import {
  cambiosDeOpl,
  conIds,
  IdsMapaRutasService,
  resumir,
  SQL_IDS_MAPA,
  zonasQueSeVen,
} from './ids-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService, type ActualizacionMapa, type PasoMapa } from './datos-mapa-rutas.service.js';
import { LecturasMapaRutasService } from './lecturas-mapa-rutas.service.js';
import type { LugarIds, OplIds, RutaIds, RutasIds, ServicioRutaIds } from './interfaces/ids-mapa-rutas.interface.js';
import type {
  FotoMapaRutas,
  LugarRipley,
  OplFoto,
  OplMapa,
  RutaFoto,
  ZonaMapa,
} from './interfaces/mapa-rutas.interface.js';

/** Lo que el panel pregunta: barato, sin la foto */
export interface EstadoMapaRutas {
  enCurso: ActualizacionMapa | null;
  ultima: ActualizacionMapa | null;
  /** Cuándo se generó la foto guardada: si cambia, el panel la vuelve a pedir */
  version: string | null;
  /** Un reporte del mismo país que actualiza quien pregunta: mientras tanto no puede actualizar las rutas */
  otroReporte: OtroReporteEnCurso | null;
}

/** Lo del país, igual para todos: se guarda un momento */
export type EstadoPaisMapa = Omit<EstadoMapaRutas, 'otroReporte'> & { otros: OtroReporteEnCurso[] };

/** Lo leído de un OPL en una actualización */
export interface Leido {
  opl: OplMapa;
  zonas: ZonaMapa[];
  rutas: RutaFoto[];
  /** Zonas que fallaron: de ellas se conserva lo de la foto anterior */
  fallidas: string[];
  error: string | null;
  /** Los ids de sus rutas, para guardarlos (la lectura de una persona no los guarda) */
  ids?: { rutas: RutaIds[]; volumenes: RutasIds['volumenes'] };
  /** Sus ids y los de sus zonas, si hubo que buscarlos esta vez */
  buscados?: OplIds;
}

/**
 * «Actualizar rutas» del mapa: **solo a mano**, en segundo plano, como los
 * reportes. Quien pulsa recibe respuesta al momento y puede cerrar la pestaña;
 * el backend sigue con su token y, al terminar, publica la foto para todos.
 *
 * Lee solo los OPL de la configuración del mapa: los distritos de cada zona, el
 * servicio de cada ruta (si la activación masiva lo da con el mismo id) y, si
 * aparece un distrito que no se conocía, el árbol de regiones. Los ids del OPL,
 * de sus zonas y de la consulta de servicios son los guardados
 * (`IdsMapaRutasService`): solo se buscan la primera vez o si con ellos una zona
 * falla o se queda sin rutas. Puede ser todo el país o un solo OPL; un OPL o una
 * zona que falla conserva lo de la foto anterior y queda anotado.
 */
@Injectable()
export class ActualizadorMapaRutasService {
  private readonly logger = new Logger(ActualizadorMapaRutasService.name);
  private readonly enMarcha = new Map<string, { cancelar: string | null; corrida?: Promise<void> }>();
  /** Las zonas editadas desde el mapa mientras se actualiza: pudieron leerse antes del cambio */
  private retoques: { pais: string; mainZone: string; rutas: RutaDistrito[] }[] = [];
  /** La última escritura de la foto de cada país: la siguiente espera, para no pisarla */
  private readonly escrituras = new Map<string, Promise<unknown>>();
  /** Lo del país, igual para todos: muchos paneles preguntando a la vez son una sola lectura */
  private readonly estados = new EstadoPorPais<EstadoPaisMapa>(async (pais) => {
    const [enCurso, ultima, version, otros] = await Promise.all([
      this.datos.enCurso(pais),
      this.datos.ultima(pais),
      this.datos.versionFoto(pais),
      otrosReportesEnCurso(this.supabase.admin, pais, 'rutas'),
    ]);
    return { enCurso, ultima, version, otros };
  });

  constructor(
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly rutas: RutasService,
    private readonly lecturas: LecturasMapaRutasService,
    private readonly ids: IdsMapaRutasService,
    private readonly contexto: ContextoPeticion,
    private readonly supabase: SupabaseService,
  ) {}

  /**
   * Toma el turno del país y actualiza en segundo plano las rutas guardadas: todos
   * los OPL de la configuración, los de unos grupos o uno solo. Lo que no se lee
   * queda como estaba en la foto. Un OPL que no está en la configuración no se lee
   * aquí: eso es la lectura de cada persona (`ConsultaMapaRutasService`).
   */
  async lanzar(
    usuario: UsuarioAutenticado,
    pais: string,
    que: { opl?: string; grupos?: string[] } = {},
  ): Promise<ActualizacionMapa> {
    const { grupos: todos, opls: configurados } = await this.configuracion.leer(pais);
    if (!configurados.length)
      throw new BadRequestException(`No hay OPL configurados en el mapa de ${pais}: agrégalos en «Configuración».`);
    const code = que.opl?.trim();
    let objetivo: OplMapa[];
    let grupos: { id: string; nombre: string }[] | null = null;
    if (code) {
      const configurado = configurados.find((o) => o.code === code);
      if (!configurado)
        throw new BadRequestException(
          `El OPL ${code} no está en la configuración del mapa: búscalo en «Rutas › Por OPL».`,
        );
      objetivo = [configurado];
    } else if (que.grupos?.length) {
      const elegidos = todos.filter((g) => que.grupos!.includes(g.id));
      if (elegidos.length < new Set(que.grupos).size)
        throw new BadRequestException('Algún grupo ya no está en la configuración: vuelve a abrir la pestaña.');
      objetivo = configurados.filter((o) => elegidos.some((g) => g.id === o.grupo));
      if (!objetivo.length) throw new BadRequestException('Esos grupos no tienen OPL todavía.');
      // Todos los grupos es lo mismo que todo el país
      if (elegidos.length < todos.length) grupos = elegidos.map((g) => ({ id: g.id, nombre: g.nombre }));
    } else objetivo = configurados;

    const pasos: PasoMapa[] = objetivo.map((o) => ({
      clave: o.code,
      titulo: o.nombre,
      total: o.elegidas?.length ?? o.zonas.length,
      hechas: 0,
      errores: 0,
    }));
    const a = await this.datos.crear(pais, usuario, { opl: code ? objetivo[0].code : null, grupos }, pasos);
    this.estados.olvidar(pais);
    const marcha: { cancelar: string | null; corrida?: Promise<void> } = { cancelar: null };
    this.enMarcha.set(a.id, marcha);
    marcha.corrida = this.correr(a, usuario, objetivo, pasos);
    return a;
  }

  /** La corrida de una actualización de este proceso, para esperarla (las pruebas) */
  terminado(id: string): Promise<void> | undefined {
    return this.enMarcha.get(id)?.corrida;
  }

  async cancelar(pais: string, id: string, usuario: UsuarioAutenticado) {
    const r = await cancelarActualizacion(this.datos, this.enMarcha, pais, id, usuario);
    this.estados.olvidar(pais);
    return r;
  }

  async estado(pais: string, usuarioId: string): Promise<EstadoMapaRutas> {
    const { otros, ...resto } = await this.estados.leer(pais);
    return { ...resto, otroReporte: delUsuario(otros, usuarioId) };
  }

  /** El del país leído ahora (sin la caché de 1 s): lo empuja «en vivo» */
  delPaisAhora(pais: string): Promise<EstadoPaisMapa> {
    return this.estados.leerAhora(pais);
  }

  /** La actualización en sí, con la identidad (y el token de Ripley) de quien la lanzó */
  private correr(a: ActualizacionMapa, usuario: UsuarioAutenticado, objetivo: OplMapa[], pasos: PasoMapa[]) {
    return this.contexto.ejecutar(async () => {
      this.contexto.identificarUsuario(usuario.id, usuario.email);
      const latido = setInterval(() => void this.datos.latir(a.id), LATIDO_MS);
      latido.unref?.();
      const cancelada = () => this.enMarcha.get(a.id)?.cancelar ?? null;
      let hechas = 0;
      const avisos: string[] = [];
      try {
        const leidos: Leido[] = [];
        const previa = await this.datos.leerFoto(a.pais);
        for (const [i, opl] of objetivo.entries()) {
          if (cancelada()) break;
          leidos.push(
            await this.leerOpl(a, opl, previa, avisos, pasos[i], () => {
              hechas++;
              return this.datos
                .latir(a.id, { hechas, total: pasos.reduce((n, p) => n + p.total, 0), actual: opl.nombre, pasos })
                .then((sigue) => {
                  this.estados.olvidar(a.pais);
                  return sigue && !cancelada();
                });
            }),
          );
        }

        const quien = cancelada();
        if (quien) {
          await this.datos.terminar(a.id, 'cancelada', `Cancelada por ${quien}.`);
          return;
        }

        await this.datos.latir(a.id, { actual: 'Uniendo las rutas con sus servicios y lugares' });
        const servicios = await this.ponerServicios(a.pais, leidos, avisos);
        const configurados = await this.configuracion.opls(a.pais);
        const { lugares: lugaresIds } = await this.ids.leer(a.pais, ['lugares']);

        const publicada = await this.escribiendo(a.pais, async () => {
          for (const l of leidos) this.conRetoques(a.pais, l);
          // La anterior, otra vez: pudieron editar una zona de un OPL que no se leyó ahora
          const anterior = this.retoques.length ? await this.datos.leerFoto(a.pais) : previa;
          const foto = await this.armarFoto(a, usuario, configurados, leidos, anterior, avisos, lugaresIds);

          // Si la dieron por abandonada (o la cancelaron desde otro servidor) mientras tanto, no pisa lo que haya
          if (!(await this.datos.latir(a.id))) return false;
          await this.guardarIds(a.pais, usuario, configurados, leidos, foto, servicios, lugaresIds).catch(
            (e: Error) => {
              this.logger.warn(`Ids del mapa de ${a.pais}: ${e.message}`);
              foto.avisos.push(`No se guardaron los ids: ${e.message}`);
            },
          );
          await this.datos.guardarFoto(foto);
          return true;
        });
        if (!publicada) return;
        const fallaron = leidos.filter((l) => l.error).length;
        await this.datos.terminar(
          a.id,
          'terminada',
          fallaron
            ? `${fallaron} ${fallaron === 1 ? 'OPL no se pudo leer entero' : 'OPL no se pudieron leer enteros'}.`
            : null,
        );
      } catch (e) {
        this.logger.error(`Rutas del mapa de ${a.pais}: ${(e as Error).message}`);
        await this.datos.terminar(a.id, 'fallida', (e as Error).message).catch(() => undefined);
      } finally {
        clearInterval(latido);
        this.enMarcha.delete(a.id);
        if (!this.enMarcha.size) this.retoques = [];
        this.estados.olvidar(a.pais);
      }
    });
  }

  /**
   * Una zona editada desde el mapa, ya releída de Ripley: cambia sus rutas en la foto
   * y sus ids, sin tocar lo demás ni cuándo se leyó todo. Si hay una actualización en
   * marcha, también en lo que ella publique.
   */
  async retocar(pais: string, mainZone: string, rutas: RutaDistrito[], usuarioEmail: string | null): Promise<void> {
    if (this.enMarcha.size)
      this.retoques = [...this.retoques.filter((r) => r.mainZone !== mainZone), { pais, mainZone, rutas }];
    await this.escribiendo(pais, async () => {
      const foto = await this.datos.leerFoto(pais);
      const suyas = foto?.rutas.filter((r) => r.mainZone === mainZone) ?? [];
      if (!foto || !suyas.length) return;
      const nuevas = [...new Set(suyas.map((r) => r.opl))].flatMap((opl) => enFoto(opl, rutas, suyas));
      const donde = foto.rutas.findIndex((r) => r.mainZone === mainZone);
      const demas = foto.rutas.filter((r) => r.mainZone !== mainZone);
      await this.datos.guardarFoto(
        { ...foto, rutas: [...demas.slice(0, donde), ...nuevas, ...demas.slice(donde)] },
        new Date().toISOString(),
      );
      this.estados.olvidar(pais);

      // Los ids de la última milla y los volúmenes van en los Excel
      const { rutas: ids, hayTabla } = await this.ids.leer(pais, ['rutas']);
      if (!hayTabla) return;
      const deZona = idsDeRutas(rutas);
      const porOpl = Object.fromEntries(
        Object.entries(ids.porOpl).map(([code, filas]) => [
          code,
          filas.some(([zona]) => zona === mainZone)
            ? [...filas.filter(([zona]) => zona !== mainZone), ...deZona.rutas]
            : filas,
        ]),
      );
      const conZona: RutasIds = { ...ids, porOpl, volumenes: { ...ids.volumenes, ...deZona.volumenes } };
      await this.ids.guardar(pais, { rutas: conZona, resumen: resumir(conZona) }, usuarioEmail);
    });
  }

  /** Lo leído de un OPL, con las zonas que se editaron desde entonces */
  private conRetoques(pais: string, l: Leido) {
    for (const r of this.retoques) {
      const suyas = l.rutas.filter((x) => x.mainZone === r.mainZone);
      if (r.pais !== pais || !suyas.length) continue;
      const ids = idsDeRutas(r.rutas);
      l.rutas = [...l.rutas.filter((x) => x.mainZone !== r.mainZone), ...enFoto(l.opl.code, r.rutas, suyas)];
      l.ids = {
        rutas: [...(l.ids?.rutas ?? []).filter(([zona]) => zona !== r.mainZone), ...ids.rutas],
        volumenes: { ...l.ids?.volumenes, ...ids.volumenes },
      };
    }
  }

  /** De una en una por país: lo que lee y escribe la foto no se cruza con otra escritura */
  private async escribiendo<T>(pais: string, fn: () => Promise<T>): Promise<T> {
    const esta = (this.escrituras.get(pais) ?? Promise.resolve()).then(fn);
    this.escrituras.set(
      pais,
      esta.catch(() => undefined),
    );
    return esta;
  }

  /**
   * Los distritos de cada zona de un OPL, con los ids guardados. Sin ellos los busca
   * antes. Y si con ellos una zona falla, o se queda sin las rutas que tenía en la
   * foto, mira si en Ripley cambiaron las zonas del OPL y lee las nuevas.
   */
  private async leerOpl(
    a: ActualizacionMapa,
    guardado: OplMapa,
    previa: FotoMapaRutas | null,
    avisos: string[],
    paso: PasoMapa,
    avanzar: () => Promise<boolean>,
  ): Promise<Leido> {
    let opl = guardado;
    let buscados: OplIds | undefined;
    if (!guardado.idsEn)
      try {
        buscados = await this.ids.buscar(a.pais, guardado);
        opl = conIds(guardado, buscados);
      } catch (e) {
        paso.errores = paso.total || 1;
        return {
          opl: guardado,
          zonas: guardado.zonas,
          rutas: [],
          fallidas: guardado.zonas.map((z) => z.mainZone),
          error: (e as Error).message,
        };
      }
    let zonas = zonasQueSeVen(opl);
    paso.total = zonas.length;
    paso.titulo = opl.nombre;

    let { rutas, fallidas } = await this.leerZonas(a.pais, zonas, paso, avanzar);
    const teniaRutas = new Set(previa?.rutas.filter((r) => r.opl === opl.code).map((r) => r.mainZone));
    const conRutas = new Set(rutas.map((r) => r.mainZone));
    if (guardado.idsEn && (!zonas.length || fallidas.length || zonas.some((z) => teniaRutas.has(z.mainZone) && !conRutas.has(z.mainZone))))
      try {
        const nuevos = await this.ids.buscar(a.pais, guardado);
        const alDia = conIds(guardado, nuevos);
        buscados = nuevos;
        const cambio = cambiosDeOpl(guardado, alDia);
        if (cambio) {
          avisos.push(cambio);
          const leidas = new Set(zonas.map((z) => z.mainZone));
          opl = alDia;
          zonas = zonasQueSeVen(alDia);
          const faltan = zonas.filter((z) => !leidas.has(z.mainZone));
          paso.total = paso.hechas + faltan.length;
          const otras = await this.leerZonas(a.pais, faltan, paso, avanzar);
          const siguen = new Set(zonas.map((z) => z.mainZone));
          rutas = [...rutas.filter((r) => siguen.has(r.mainZone)), ...otras.rutas];
          fallidas = [...fallidas.filter((z) => siguen.has(z)), ...otras.fallidas];
        }
      } catch {
        // Queda lo leído con los ids guardados, con sus zonas fallidas anotadas
      }

    return {
      opl,
      zonas,
      rutas: rutas.map((r) => aFoto(opl.code, r)),
      fallidas,
      error: fallidas.length
        ? `${fallidas.length} de ${zonas.length} ${zonas.length === 1 ? 'zona falló' : 'zonas fallaron'}.`
        : null,
      ids: idsDeRutas(rutas),
      buscados,
    };
  }

  /** Los distritos de unas zonas, de dos en dos; las que fallan, aparte */
  private async leerZonas(pais: string, zonas: ZonaMapa[], paso: PasoMapa, avanzar: () => Promise<boolean>) {
    const fallidas: string[] = [];
    const porZona = await enParalelo(zonas, 2, async (z) => {
      try {
        return (await this.rutas.listarRutas([z.mainZone], pais)).rutas;
      } catch {
        fallidas.push(z.mainZone);
        paso.errores++;
        return [];
      } finally {
        paso.hechas++;
        await avanzar();
      }
    });
    return { rutas: porZona.flat(), fallidas };
  }

  /**
   * El servicio (SE, ST…) de cada ruta, si la activación masiva lo da con el mismo id (también para la lectura
   * de una persona). Devuelve los ids de esos servicios por ruta; null si no se pudieron leer todos.
   */
  async ponerServicios(pais: string, leidos: Leido[], avisos: string[]): Promise<RutasIds['servicios'] | null> {
    const couriers = leidos.map((l) => l.opl.id).filter((id): id is string => !!id);
    if (!couriers.length || !leidos.some((l) => l.rutas.length)) return null;
    try {
      const { filas, consultas } = await this.leerServicios(couriers, pais);
      const porRuta = new Map<string, Set<string>>();
      const ids: Record<string, Map<string, ServicioRutaIds>> = {};
      for (const f of filas) {
        if (!porRuta.has(f.id)) porRuta.set(f.id, new Set());
        porRuta.get(f.id)!.add(f.typeOfService);
        (ids[f.id] ??= new Map()).set(f.idService, [f.typeOfService, f.mainSchedule, f.idService]);
      }
      for (const l of leidos) for (const r of l.rutas) r.servicios = [...(porRuta.get(r.mainRoute) ?? [])].sort();
      const fallidas = consultas.filter((c) => c.error).length;
      if (fallidas)
        avisos.push(`No se pudieron leer los servicios de ${fallidas} de ${consultas.length} tipos de servicio.`);
      return fallidas ? null : Object.fromEntries(Object.entries(ids).map(([ruta, s]) => [ruta, [...s.values()]]));
    } catch (e) {
      avisos.push(`No se pudieron leer los tipos de servicio: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Los servicios de las rutas con los ids guardados del método, sus tipos y los
   * orígenes de stock. Si no los hay, o con ellos no llega nada, se buscan en los
   * catálogos de Ripley y se guardan.
   */
  private async leerServicios(couriers: string[], pais: string) {
    const { consulta } = await this.ids.leer(pais, ['consulta']);
    if (consulta) {
      const r = await this.lecturas.servicios(couriers, pais, consulta);
      if (r.consultas.some((c) => c.total)) return r;
    }
    const nuevas = await this.lecturas.referenciasServicios(pais);
    const r = await this.lecturas.servicios(couriers, pais, nuevas);
    await this.ids
      .guardar(pais, { consulta: nuevas }, null)
      .catch((e: Error) => this.logger.warn(`Ids de la consulta de servicios de ${pais}: ${e.message}`));
    return r;
  }

  /**
   * Los ids de esta actualización: los de los OPL que hubo que buscar, los de las
   * rutas leídas (de lo que no se leyó o falló, los de antes) y los de sus lugares.
   */
  private async guardarIds(
    pais: string,
    usuario: UsuarioAutenticado,
    configurados: OplMapa[],
    leidos: Leido[],
    foto: FotoMapaRutas,
    servicios: RutasIds['servicios'] | null,
    lugares: Record<string, LugarIds>,
  ) {
    const previos = await this.ids.leer(pais, ['opls', 'rutas']);
    if (!previos.hayTabla) {
      foto.avisos.push(`Los ids no se guardan. ${SQL_IDS_MAPA}`);
      return;
    }
    const buscados = Object.fromEntries(leidos.flatMap((l) => (l.buscados ? [[l.opl.code, l.buscados]] : [])));
    const opls = { ...previos.opls, ...buscados };
    const leidoDe = new Map(leidos.map((l) => [l.opl.code, l]));
    const porOpl: RutasIds['porOpl'] = {};
    for (const { code } of configurados) {
      const antes = previos.rutas.porOpl[code] ?? [];
      const l = leidoDe.get(code);
      porOpl[code] = l ? [...(l.ids?.rutas ?? []), ...antes.filter(([zona]) => l.fallidas.includes(zona))] : antes;
    }
    const usadas = new Set(Object.values(porOpl).flatMap((filas) => filas.map(([, ruta]) => ruta)));
    const leidas = new Set(leidos.flatMap((l) => l.rutas.map((r) => r.mainRoute)));
    const rutas: RutasIds = {
      porOpl,
      // De una ruta leída, los servicios de ahora (aunque sean ninguno); de las demás, los de antes
      servicios: Object.fromEntries(
        [...usadas].flatMap((ruta) => {
          const suyos = servicios && leidas.has(ruta) ? servicios[ruta] : previos.rutas.servicios[ruta];
          return suyos?.length ? [[ruta, suyos]] : [];
        }),
      ),
      volumenes: Object.assign({}, previos.rutas.volumenes, ...leidos.map((l) => l.ids?.volumenes ?? {})),
    };
    await this.ids.guardar(
      pais,
      {
        opls: Object.fromEntries(Object.entries(opls).filter(([code]) => code in porOpl)),
        rutas,
        lugares: Object.fromEntries(
          Object.keys(foto.lugares).flatMap((id) => (lugares[id] ? [[id, lugares[id]]] : [])),
        ),
        resumen: resumir(rutas),
      },
      usuario.email ?? null,
    );
  }

  /** La foto nueva: lo leído, y de la anterior lo que no se leyó esta vez (o falló) */
  private async armarFoto(
    a: ActualizacionMapa,
    usuario: UsuarioAutenticado,
    configurados: OplMapa[],
    leidos: Leido[],
    previa: FotoMapaRutas | null,
    avisos: string[],
    lugaresIds: Record<string, LugarIds>,
  ): Promise<FotoMapaRutas> {
    const ahora = new Date().toISOString();
    const leidoDe = new Map(leidos.map((l) => [l.opl.code, l]));
    const opls: OplFoto[] = [];
    const rutas: RutaFoto[] = [];

    // Solo los configurados: lo que alguien buscó en «Rutas por OPL» nunca entra en la foto
    // (y lo que entró antes, cuando se guardaba, sale ahora)
    const buscado = false;
    for (const o of configurados) {
      const l = leidoDe.get(o.code);
      const antes = previa?.opls.find((p) => p.code === o.code) ?? null;
      const rutasAntes = (previa?.rutas ?? []).filter((r) => r.opl === o.code);
      if (!l) {
        // No se leyó esta vez (se actualizaron otros grupos u otro OPL): queda como estaba
        opls.push(antes ? { ...antes, nombre: o.nombre, color: o.color, buscado } : sinLeer(o));
        rutas.push(...rutasAntes.filter((r) => !o.elegidas || o.elegidas.includes(r.mainZone)));
        continue;
      }
      if (l.error) avisos.push(`${o.code} ${l.opl.nombre}: ${l.error}`);
      opls.push({
        code: o.code,
        nombre: l.opl.nombre,
        color: o.color,
        zonas: l.zonas,
        leidoEn: l.rutas.length || !l.fallidas.length ? ahora : (antes?.leidoEn ?? null),
        error: l.error,
        buscado,
      });
      rutas.push(...l.rutas, ...rutasAntes.filter((r) => l.fallidas.includes(r.mainZone)));
    }

    const lugares = await this.lugares(a.pais, rutas, previa, avisos, lugaresIds);
    return {
      pais: a.pais,
      generado: ahora,
      usuarioEmail: usuario.email ?? null,
      actualizacionId: a.id,
      opls,
      lugares,
      rutas,
      avisos,
    };
  }

  /**
   * Dónde cae cada distrito: de la foto anterior si ya los conocía todos; si no, del
   * árbol de regiones (guardado unas horas; si aun así falta alguno, se lee de nuevo).
   * Con `lugaresIds` (los ids de región y provincia ya guardados), suma ahí los que falten.
   */
  async lugares(
    pais: string,
    rutas: RutaFoto[],
    previa: FotoMapaRutas | null,
    avisos: string[],
    lugaresIds?: Record<string, LugarIds>,
  ): Promise<Record<string, LugarRipley>> {
    const ids = [...new Set(rutas.map((r) => r.distrito).filter(Boolean))];
    let conocidos: Record<string, LugarRipley> = previa?.lugares ?? {};
    for (const fresca of [false, true]) {
      // Los ids de región y provincia no valen una segunda lectura: el distrito puede no estar en el árbol
      if (!ids.some((id) => !conocidos[id] || (!fresca && lugaresIds && !lugaresIds[id]))) break;
      const geografia = await this.lecturas.geografiaGuardada(pais, fresca);
      if (lugaresIds)
        for (const d of geografia)
          lugaresIds[d.id] = { region: d.regionId, provincia: d.provinciaId, codigo: d.codigo };
      conocidos = {
        ...conocidos,
        ...Object.fromEntries(
          geografia.map((d) => [
            d.id,
            { region: d.region, provincia: d.provincia, distrito: d.distrito, identifier: d.identifier },
          ]),
        ),
      };
    }
    const sinLugar = ids.filter((id) => !conocidos[id]);
    if (sinLugar.length)
      avisos.push(
        `${sinLugar.length} ${sinLugar.length === 1 ? 'distrito de las rutas no está' : 'distritos de las rutas no están'} en el árbol de regiones de Ripley.`,
      );
    return Object.fromEntries(ids.filter((id) => conocidos[id]).map((id) => [id, conocidos[id]]));
  }
}

const sinLeer = (o: OplMapa): OplFoto => ({
  code: o.code,
  nombre: o.nombre,
  color: o.color,
  zonas: zonasQueSeVen(o),
  leidoEn: null,
  error: null,
  buscado: false,
});

/** Los ids de unas rutas, y el nombre y código de sus volúmenes */
function idsDeRutas(rutas: RutaDistrito[]): NonNullable<Leido['ids']> {
  const volumenes: RutasIds['volumenes'] = {};
  for (const r of rutas)
    for (const v of [r.volumenMin, r.volumenMax]) if (v) volumenes[v.id] = { nombre: v.nombre, code: v.code };
  return {
    rutas: rutas.map((r) => [
      r.mainZone,
      r.mainRoute,
      r.distrito.id,
      r.formato?.id ?? null,
      r.volumenMin?.id ?? null,
      r.volumenMax?.id ?? null,
    ]),
    volumenes,
  };
}

/** Las rutas de una zona releída, con los servicios que ya se sabían de cada una */
function enFoto(opl: string, rutas: RutaDistrito[], antes: RutaFoto[]): RutaFoto[] {
  const servicios = new Map(antes.map((r) => [r.mainRoute, r.servicios]));
  return rutas.map((r) => ({ ...aFoto(opl, r), servicios: servicios.get(r.mainRoute) ?? [] }));
}

/** Una fila de rutas de despacho, como queda en la foto */
export function aFoto(opl: string, r: RutaDistrito): RutaFoto {
  return {
    opl,
    mainZone: r.mainZone,
    mainRoute: r.mainRoute,
    distrito: r.distrito.id,
    nombre: r.distrito.nombre,
    activa: r.activa,
    frecuencia: r.frecuencia,
    ultimaMilla: r.ultimaMilla,
    formato: r.formato?.nombre ?? null,
    volumenMin: r.volumenMin?.nombre ?? null,
    volumenMax: r.volumenMax?.nombre ?? null,
    servicios: [],
  };
}
