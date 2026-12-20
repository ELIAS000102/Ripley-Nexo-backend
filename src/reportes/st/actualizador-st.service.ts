import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { ConfiguracionStService } from './configuracion-st.service.js';
import { DIAS_PICKING_POR_DEFECTO, NOMBRE_PICKING, SEMANAS_POR_DEFECTO } from './configuracion-st.js';
import { DatosStService, type ActualizacionSt, type ResumenPeticionesSt } from './datos-st.service.js';
import type { AlcanceSt, PasoSt, PeticionSt, ReporteSt } from './interfaces/reporte-st.interface.js';
import { alcanceEfectivo, ReporteStService, TIENDAS_A_LA_VEZ } from './reporte-st.service.js';

/** Cada cuánto da señal de vida una actualización, también mientras espera a Ripley */
const LATIDO_MS = 30_000;
/** Cuánto vale el estado de un país antes de volver a leerlo */
const ESTADO_MS = 1000;

/** Lo que el panel pregunta cada pocos segundos: barato, sin el reporte */
export interface EstadoSt {
  /** Una actualización o un cambio de días de RT o DT (`tipo`): uno a la vez por país */
  enCurso: ActualizacionSt | null;
  /** La última actualización que terminó (los cambios no cuentan) */
  ultima: ActualizacionSt | null;
  /** El último cambio de días de RT o DT que terminó: con él se avisa cómo salió */
  cambio: ActualizacionSt | null;
  /** Cuándo se generó el reporte guardado: si cambia, el panel lo vuelve a pedir */
  version: string | null;
}

/**
 * Las actualizaciones del Reporte ST, como las del G12: **en el backend, en
 * segundo plano**. Quien pulsa «Actualizar» recibe respuesta al momento y puede
 * cerrar la pestaña; el backend sigue tienda por tienda con el token de esa
 * persona y, al terminar, guarda el reporte para todos. Los paneles abiertos
 * ven el avance y, cuando cambia la versión, el reporte nuevo.
 *
 * Una a la vez por país. Si el backend se reinicia a mitad, deja de dar señal
 * de vida y a los 3 minutos se libera sola.
 */
@Injectable()
export class ActualizadorStService {
  private readonly logger = new Logger(ActualizadorStService.name);
  /** Las que corren en este proceso, y quién pidió cancelarlas */
  private readonly enMarcha = new Map<string, { cancelar: string | null; resumen?: ResumenPeticionesSt }>();
  private readonly estados = new Map<string, { hasta: number; promesa: Promise<EstadoSt> }>();

  constructor(
    private readonly configuracion: ConfiguracionStService,
    private readonly reporte: ReporteStService,
    private readonly datos: DatosStService,
    private readonly contexto: ContextoPeticion,
  ) {}

  /**
   * Toma el turno del país y actualiza. `alcance`: todo, solo las tiendas del
   * ST o solo los pickings (lo demás se queda como estaba). Sin semanas o días,
   * los del reporte guardado.
   */
  async lanzar(
    usuario: UsuarioAutenticado,
    pais: string,
    o: { alcance?: AlcanceSt; semanas?: number; dias?: number } = {},
  ): Promise<ActualizacionSt> {
    const [{ configuracion, semillas }, anterior] = await Promise.all([
      this.configuracion.actual(pais),
      this.datos.leerReporte(pais),
    ]);
    const alcance = alcanceEfectivo(o.alcance, anterior);
    const conSt = alcance !== 'picking';
    const conPicking = alcance !== 'st';
    const semanas = o.semanas ?? anterior?.parametros?.semanas ?? SEMANAS_POR_DEFECTO;
    const dias = o.dias ?? anterior?.picking?.dias ?? DIAS_PICKING_POR_DEFECTO;
    const grupos = conSt ? configuracion.grupos : [];
    const pickings = conPicking ? (['pickingRt', 'pickingDt'] as const).filter((t) => configuracion[t]?.length) : [];
    const total =
      grupos.reduce((n, g) => n + g.tiendas.length, 0) + pickings.reduce((n, t) => n + configuracion[t].length, 0);
    if (!total)
      throw new BadRequestException(
        alcance === 'picking'
          ? 'Los pickings RT y DT de este país todavía no tienen tiendas: agrégalas en "Configuración".'
          : alcance === 'st'
            ? 'El Reporte ST de este país todavía no tiene tiendas del ST: agrégalas en "Configuración", "Recepción".'
            : 'El Reporte ST de este país todavía no tiene tiendas: agrégalas en la pestaña "Configuración".',
      );
    // Un paso por grupo, y uno por picking: el panel enseña cuántas tiendas lleva cada uno
    const pasos: PasoSt[] = [
      ...grupos.map((g, i) => ({
        clave: `g${i}`,
        titulo: g.nombre,
        total: g.tiendas.length,
        hechas: 0,
        errores: 0,
      })),
      ...pickings.map((t) => ({
        clave: t,
        titulo: NOMBRE_PICKING[t],
        total: configuracion[t].length,
        hechas: 0,
        errores: 0,
      })),
    ];
    const a = await this.datos.crear(pais, usuario, total, pasos);
    this.estados.delete(pais);
    const resumen: ResumenPeticionesSt = { total: 0, error: 0, sinDatos: 0, omitidas: 0 };
    this.enMarcha.set(a.id, { cancelar: null, resumen });
    void this.correr(a, usuario, async () => {
      const r = await this.reporte.generar({
        pais,
        configuracion,
        semillas,
        alcance,
        semanas,
        dias,
        anterior,
        usuarioEmail: usuario.email ?? null,
        actualizacionId: a.id,
        avance: async ({ hechas, codigo, grupo, peticiones }) => {
          this.estados.delete(pais);
          sumar(resumen, peticiones);
          const paso = pasos.find((x) => x.titulo === grupo && x.hechas < x.total);
          if (paso) {
            paso.hechas++;
            paso.errores += peticiones.filter((x) => x.estado === 'error').length;
          }
          await this.datos.guardarPeticiones(a.id, peticiones);
          return (
            !this.enMarcha.get(a.id)?.cancelar && (await this.datos.latir(a.id, { hechas, actual: codigo, pasos }))
          );
        },
      });
      return r;
    });
    return { ...a, pasos };
  }

  async cancelar(pais: string, id: string, usuario: UsuarioAutenticado) {
    const a = await this.datos.enCurso(pais);
    if (!a || a.id !== id) throw new BadRequestException('Esa actualización ya no está en curso.');
    const propia = this.enMarcha.get(id);
    if (!propia) {
      // Corre en otro proceso (o se perdió): se da por cancelada; si sigue viva, su latido lo verá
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

  /** El del país leído ahora (sin la caché de 1 s): lo empuja «en vivo» a los paneles */
  estadoAhora(pais: string): Promise<EstadoSt> {
    this.estados.delete(pais);
    return this.estado(pais);
  }

  /** Lo que está pasando en el país: lo lee el panel al abrir el reporte (después le llega «en vivo») */
  estado(pais: string): Promise<EstadoSt> {
    const guardado = this.estados.get(pais);
    if (guardado && guardado.hasta > Date.now()) return guardado.promesa;
    const promesa = (async () => {
      const [enCurso, { ultima, cambio }, version] = await Promise.all([
        this.datos.enCurso(pais),
        this.datos.ultimas(pais),
        this.datos.versionReporte(pais),
      ]);
      return { enCurso, ultima, cambio, version };
    })();
    this.estados.set(pais, { hasta: Date.now() + ESTADO_MS, promesa });
    promesa.catch(() => this.estados.delete(pais));
    return promesa;
  }

  /** La actualización en sí, con la identidad (y el token de Ripley) de quien la lanzó */
  private async correr(a: ActualizacionSt, usuario: UsuarioAutenticado, generar: () => Promise<ReporteSt>) {
    await this.contexto.ejecutar(async () => {
      this.contexto.identificarUsuario(usuario.id, usuario.email);
      this.contexto.activarSecuencial({ aLaVez: TIENDAS_A_LA_VEZ * 2 });
      const latido = setInterval(() => void this.datos.latir(a.id), LATIDO_MS);
      latido.unref?.();
      try {
        const r = await generar();
        const { cancelar: cancelada, resumen } = this.enMarcha.get(a.id) ?? { cancelar: null };
        if (cancelada) {
          await this.datos.terminar(a.id, 'cancelada', `Cancelada por ${cancelada}.`, resumen);
          return;
        }
        // Si la dieron por abandonada mientras tanto, no pisa lo que haya
        if (!(await this.datos.latir(a.id))) return;
        await this.datos.guardarReporte(a.pais, r);
        await this.datos.terminar(
          a.id,
          'terminada',
          r.cobertura.fallidas.length ? `${r.cobertura.fallidas.length} lecturas fallaron.` : null,
          resumen,
        );
      } catch (e) {
        this.logger.error(`Reporte ST de ${a.pais}: ${(e as Error).message}`);
        await this.datos
          .terminar(a.id, 'fallida', (e as Error).message, this.enMarcha.get(a.id)?.resumen)
          .catch(() => undefined);
      } finally {
        clearInterval(latido);
        this.enMarcha.delete(a.id);
        this.estados.delete(a.pais);
      }
    });
  }
}

/** Cuenta las peticiones de una tienda en el resumen de la actualización */
function sumar(r: ResumenPeticionesSt, peticiones: PeticionSt[]) {
  for (const p of peticiones) {
    r.total++;
    if (p.estado === 'error') r.error++;
    else if (p.estado === 'sin_datos') r.sinDatos++;
    else if (p.estado === 'omitida') r.omitidas++;
  }
}
