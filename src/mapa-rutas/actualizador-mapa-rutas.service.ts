import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { RutaDistrito } from '../configuracion/rutas/interfaces/rutas.interface.js';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { delUsuario, otrosReportesEnCurso, type OtroReporteEnCurso } from '../reportes/comun/turno-pais.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService, type ActualizacionMapa, type PasoMapa } from './datos-mapa-rutas.service.js';
import { DiagnosticoMapaRutasService } from './diagnostico-mapa-rutas.service.js';
import type {
  FotoMapaRutas,
  LugarRipley,
  OplFoto,
  OplMapa,
  RutaFoto,
  ZonaMapa,
} from './interfaces/mapa-rutas.interface.js';

/** Cada cuánto da señal de vida, también mientras espera a Ripley */
const LATIDO_MS = 30_000;
/** Cuánto vale el estado de un país antes de volver a leerlo */
const ESTADO_MS = 1000;
/** Los métodos de entrega cuyos servicios se cruzan con las rutas */
const METODOS_SERVICIOS = ['DP'];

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
}

/**
 * «Actualizar rutas» del mapa: **solo a mano**, en segundo plano, como los
 * reportes. Quien pulsa recibe respuesta al momento y puede cerrar la pestaña;
 * el backend sigue con su token y, al terminar, publica la foto para todos.
 *
 * Lee solo los OPL de la configuración del mapa: sus zonas, los distritos de
 * cada zona, el servicio de cada ruta (si la activación masiva lo da con el
 * mismo id) y, si aparece un distrito que la foto no conocía, el árbol de
 * regiones. Puede ser todo el país o un solo OPL; un OPL o una zona que falla
 * conserva lo de la foto anterior y queda anotado.
 */
@Injectable()
export class ActualizadorMapaRutasService {
  private readonly logger = new Logger(ActualizadorMapaRutasService.name);
  private readonly enMarcha = new Map<string, { cancelar: string | null; corrida?: Promise<void> }>();
  private readonly estados = new Map<string, { hasta: number; promesa: Promise<EstadoPaisMapa> }>();

  constructor(
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly rutas: RutasService,
    private readonly diagnostico: DiagnosticoMapaRutasService,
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
        throw new BadRequestException(`El OPL ${code} no está en la configuración del mapa: búscalo en «Rutas por OPL».`);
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
    this.estados.delete(pais);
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
    const a = await this.datos.enCurso(pais);
    if (!a || a.id !== id) throw new BadRequestException('Esa actualización ya no está en curso.');
    const propia = this.enMarcha.get(id);
    if (!propia) {
      if (
        a.usuarioEmail &&
        a.usuarioEmail !== usuario.email &&
        Date.now() - new Date(a.latido ?? a.inicio).getTime() < LATIDO_MS * 2
      )
        throw new ForbiddenException('La está corriendo otro servidor: espera a que termine.');
      await this.datos.terminar(id, 'cancelada', `Cancelada por ${usuario.email ?? 'alguien'}.`);
    } else propia.cancelar = usuario.email ?? 'alguien';
    this.estados.delete(pais);
    return { cancelada: true };
  }

  async estado(pais: string, usuarioId: string): Promise<EstadoMapaRutas> {
    const { otros, ...resto } = await this.estadoDelPais(pais);
    return { ...resto, otroReporte: delUsuario(otros, usuarioId) };
  }

  /** El del país leído ahora (sin la caché de 1 s): lo empuja «en vivo» */
  delPaisAhora(pais: string): Promise<EstadoPaisMapa> {
    this.estados.delete(pais);
    return this.estadoDelPais(pais);
  }

  private estadoDelPais(pais: string): Promise<EstadoPaisMapa> {
    const guardado = this.estados.get(pais);
    if (guardado && guardado.hasta > Date.now()) return guardado.promesa;
    const promesa = (async () => {
      const [enCurso, ultima, version, otros] = await Promise.all([
        this.datos.enCurso(pais),
        this.datos.ultima(pais),
        this.datos.versionFoto(pais),
        otrosReportesEnCurso(this.supabase.admin, pais, 'rutas'),
      ]);
      return { enCurso, ultima, version, otros };
    })();
    this.estados.set(pais, { hasta: Date.now() + ESTADO_MS, promesa });
    promesa.catch(() => this.estados.delete(pais));
    return promesa;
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
        for (const [i, opl] of objetivo.entries()) {
          if (cancelada()) break;
          leidos.push(
            await this.leerOpl(a, opl, pasos, i, () => {
              hechas++;
              return this.datos
                .latir(a.id, { hechas, total: pasos.reduce((n, p) => n + p.total, 0), actual: opl.nombre, pasos })
                .then((sigue) => {
                  this.estados.delete(a.pais);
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
        const previa = await this.datos.leerFoto(a.pais);
        await this.ponerServicios(a.pais, leidos, avisos);
        const configurados = await this.configuracion.opls(a.pais);
        const foto = await this.armarFoto(a, usuario, configurados, leidos, previa, avisos);

        // Si la dieron por abandonada (o la cancelaron desde otro servidor) mientras tanto, no pisa lo que haya
        if (!(await this.datos.latir(a.id))) return;
        await this.datos.guardarFoto(foto);
        const fallaron = leidos.filter((l) => l.error).length;
        await this.datos.terminar(
          a.id,
          'terminada',
          fallaron ? `${fallaron} ${fallaron === 1 ? 'OPL no se pudo leer entero' : 'OPL no se pudieron leer enteros'}.` : null,
        );
      } catch (e) {
        this.logger.error(`Rutas del mapa de ${a.pais}: ${(e as Error).message}`);
        await this.datos.terminar(a.id, 'fallida', (e as Error).message).catch(() => undefined);
      } finally {
        clearInterval(latido);
        this.enMarcha.delete(a.id);
        this.estados.delete(a.pais);
      }
    });
  }

  /** Las zonas al día de un OPL y los distritos de cada una, de dos en dos */
  private async leerOpl(
    a: ActualizacionMapa,
    opl: OplMapa,
    pasos: PasoMapa[],
    indice: number,
    avanzar: () => Promise<boolean>,
  ): Promise<Leido> {
    const paso = pasos[indice];
    let fresco: OplMapa;
    try {
      fresco = await this.configuracion.refrescarZonas(a.pais, opl);
    } catch (e) {
      paso.errores = paso.total || 1;
      return { opl, zonas: opl.zonas, rutas: [], fallidas: opl.zonas.map((z) => z.mainZone), error: (e as Error).message };
    }
    const zonas = opl.elegidas ? fresco.zonas.filter((z) => opl.elegidas!.includes(z.mainZone)) : fresco.zonas;
    paso.total = zonas.length;
    paso.titulo = fresco.nombre;

    const fallidas: string[] = [];
    const porZona = await enParalelo(zonas, 2, async (z) => {
      try {
        const { rutas } = await this.rutas.listarRutas([z.mainZone], a.pais);
        return rutas.map((r) => aFoto(opl.code, r));
      } catch {
        fallidas.push(z.mainZone);
        paso.errores++;
        return [];
      } finally {
        paso.hechas++;
        await avanzar();
      }
    });
    return {
      opl: fresco,
      zonas,
      rutas: porZona.flat(),
      fallidas,
      error: fallidas.length
        ? `${fallidas.length} de ${zonas.length} ${zonas.length === 1 ? 'zona falló' : 'zonas fallaron'}.`
        : null,
    };
  }

  /** El servicio (SE, ST…) de cada ruta, si la activación masiva lo da con el mismo id (también para la lectura de una persona) */
  async ponerServicios(pais: string, leidos: Leido[], avisos: string[]) {
    const couriers = leidos.map((l) => l.opl.id).filter((id): id is string => !!id);
    if (!couriers.length || !leidos.some((l) => l.rutas.length)) return;
    try {
      const { filas, consultas } = await this.diagnostico.servicios(couriers, pais, METODOS_SERVICIOS);
      const porRuta = new Map<string, Set<string>>();
      for (const f of filas) {
        if (!porRuta.has(f.id)) porRuta.set(f.id, new Set());
        porRuta.get(f.id)!.add(f.typeOfService);
      }
      for (const l of leidos)
        for (const r of l.rutas) r.servicios = [...(porRuta.get(r.mainRoute) ?? [])].sort();
      const fallidas = consultas.filter((c) => c.error).length;
      if (fallidas) avisos.push(`No se pudieron leer los servicios de ${fallidas} de ${consultas.length} tipos de servicio.`);
    } catch (e) {
      avisos.push(`No se pudieron leer los tipos de servicio: ${(e as Error).message}`);
    }
  }

  /** La foto nueva: lo leído, y de la anterior lo que no se leyó esta vez (o falló) */
  private async armarFoto(
    a: ActualizacionMapa,
    usuario: UsuarioAutenticado,
    configurados: OplMapa[],
    leidos: Leido[],
    previa: FotoMapaRutas | null,
    avisos: string[],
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

    const lugares = await this.lugares(a.pais, rutas, previa, avisos);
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
   */
  async lugares(
    pais: string,
    rutas: RutaFoto[],
    previa: FotoMapaRutas | null,
    avisos: string[],
  ): Promise<Record<string, LugarRipley>> {
    const ids = [...new Set(rutas.map((r) => r.distrito).filter(Boolean))];
    let conocidos: Record<string, LugarRipley> = previa?.lugares ?? {};
    for (const fresca of [false, true]) {
      if (!ids.some((id) => !conocidos[id])) break;
      const geografia = await this.diagnostico.geografiaGuardada(pais, fresca);
      conocidos = {
        ...conocidos,
        ...Object.fromEntries(
          geografia.map((d) => [d.id, { region: d.region, provincia: d.provincia, distrito: d.distrito, identifier: d.identifier }]),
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
  zonas: o.elegidas ? o.zonas.filter((z) => o.elegidas!.includes(z.mainZone)) : o.zonas,
  leidoEn: null,
  error: null,
  buscado: false,
});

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
