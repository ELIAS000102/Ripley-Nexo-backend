import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ContextoPeticion } from '../../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { hoyEnPais } from '../../nucleo/fechas.js';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { delUsuario, otrosReportesEnCurso, type OtroReporteEnCurso } from '../comun/turno-pais.js';
import { CdsService } from './cds.service.js';
import { ConfiguracionCdsService } from './configuracion-cds.service.js';
import { DatosCdsService, type ActualizacionCds, type PasoCds, type ResumenPeticionesCds } from './datos-cds.service.js';
import type { PeticionCds } from './interfaces/reporte-cds.interface.js';

/** Cada cuánto da señal de vida, también mientras espera a Ripley */
const LATIDO_MS = 30_000;
/** Cuánto vale el estado de un país antes de volver a leerlo */
const ESTADO_MS = 1000;
export const DIAS_POR_DEFECTO = 3;

/** Lo que el panel pregunta cada pocos segundos: barato, sin el reporte */
export interface EstadoCds {
  /** Una actualización o un cambio de días del picking (`tipo`): uno a la vez por país */
  enCurso: ActualizacionCds | null;
  ultima: ActualizacionCds | null;
  /** El último cambio de días del picking que terminó: con él se avisa cómo salió */
  cambio: ActualizacionCds | null;
  /** Cuándo se generó el reporte guardado: si cambia, el panel lo vuelve a pedir */
  version: string | null;
  /** Otro reporte del mismo país (el G12 o el ST) que actualiza quien pregunta: mientras tanto esa persona no puede actualizar este */
  otroReporte: OtroReporteEnCurso | null;
}

/** Lo del país, igual para todos: se guarda un momento */
export type EstadoPais = Omit<EstadoCds, 'otroReporte'> & { otros: OtroReporteEnCurso[] };

/**
 * Las actualizaciones del Reporte de CDs, como las del ST y el G12: **en el
 * backend, en segundo plano**. Quien pulsa «Actualizar» recibe respuesta al
 * momento y puede cerrar la pestaña o cambiar de país; el backend sigue con
 * el token de esa persona y, al terminar, guarda el reporte para todos.
 *
 * Una a la vez por país, y nadie actualiza este mientras actualiza otro reporte
 * del mismo país (otra persona sí puede). Perú y Chile se pueden actualizar a la vez.
 */
@Injectable()
export class ActualizadorCdsService {
  private readonly logger = new Logger(ActualizadorCdsService.name);
  /** Las que corren en este proceso, y quién pidió cancelarlas */
  private readonly enMarcha = new Map<string, { cancelar: string | null; corrida?: Promise<void> }>();
  private readonly estados = new Map<string, { hasta: number; promesa: Promise<EstadoPais> }>();

  constructor(
    private readonly cds: CdsService,
    private readonly configuracion: ConfiguracionCdsService,
    private readonly datos: DatosCdsService,
    private readonly contexto: ContextoPeticion,
    private readonly supabase: SupabaseService,
  ) {}

  /** Toma el turno del país y arma el reporte en segundo plano. Desde antes de hoy, desde hoy */
  async lanzar(
    usuario: UsuarioAutenticado,
    pais: string,
    o: { dias?: number; desde?: string } = {},
  ): Promise<ActualizacionCds> {
    const hoy = hoyEnPais(pais);
    const desde = o.desde && o.desde > hoy ? o.desde : hoy;
    const dias = o.dias ?? DIAS_POR_DEFECTO;
    if (!(await this.configuracion.cds(pais)).length)
      throw new BadRequestException(
        `No hay centros de distribución configurados para ${pais}: agrégalos en "Configurar CDs".`,
      );
    const a = await this.datos.crear(pais, usuario, { dias, desde });
    this.estados.delete(pais);
    const marcha: { cancelar: string | null; corrida?: Promise<void> } = { cancelar: null };
    this.enMarcha.set(a.id, marcha);
    marcha.corrida = this.correr(a, usuario, dias, desde);
    return a;
  }

  /** La corrida de una actualización de este proceso, para esperarla (los tests) */
  terminado(id: string): Promise<void> | undefined {
    return this.enMarcha.get(id)?.corrida;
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

  /**
   * Lo que está pasando en el país: lo pregunta cada panel abierto cada pocos
   * segundos. Lo del país se guarda un momento para todos; de los otros
   * reportes, a cada uno solo le toca lo que tiene en curso él mismo.
   */
  async estado(pais: string, usuarioId: string): Promise<EstadoCds> {
    const { otros, ...resto } = await this.estadoDelPais(pais);
    return { ...resto, otroReporte: delUsuario(otros, usuarioId) };
  }

  /** El del país leído ahora (sin la caché de 1 s), con quién actualiza otro reporte: lo empuja «en vivo» */
  delPaisAhora(pais: string): Promise<EstadoPais> {
    this.estados.delete(pais);
    return this.estadoDelPais(pais);
  }

  private estadoDelPais(pais: string): Promise<EstadoPais> {
    const guardado = this.estados.get(pais);
    if (guardado && guardado.hasta > Date.now()) return guardado.promesa;
    const promesa = (async () => {
      const [enCurso, { ultima, cambio }, version, otros] = await Promise.all([
        this.datos.enCurso(pais),
        this.datos.ultimas(pais),
        this.datos.versionReporte(pais),
        otrosReportesEnCurso(this.supabase.admin, pais, 'cds'),
      ]);
      return { enCurso, ultima, cambio, version, otros };
    })();
    this.estados.set(pais, { hasta: Date.now() + ESTADO_MS, promesa });
    promesa.catch(() => this.estados.delete(pais));
    return promesa;
  }

  /** La actualización en sí, con la identidad (y el token de Ripley) de quien la lanzó */
  private correr(a: ActualizacionCds, usuario: UsuarioAutenticado, dias: number, desde: string): Promise<void> {
    return this.contexto.ejecutar(async () => {
      this.contexto.identificarUsuario(usuario.id, usuario.email);
      const latido = setInterval(() => void this.datos.latir(a.id), LATIDO_MS);
      latido.unref?.();
      let pasos: PasoCds[] = [];
      let hechas = 0;
      const cancelada = () => this.enMarcha.get(a.id)?.cancelar ?? null;
      // Las peticiones a Ripley, para «Solicitudes»: se guardan según terminan las agendas
      const todas: PeticionCds[] = [];
      let pendientes: PeticionCds[] = [];
      const volcar = async () => {
        const lote = pendientes;
        pendientes = [];
        await this.datos.guardarPeticiones(a.id, lote).catch(() => undefined);
      };
      const resumen = (): ResumenPeticionesCds => ({
        total: todas.length,
        error: todas.filter((p) => p.estado === 'error').length,
        sinDatos: todas.filter((p) => p.estado === 'sin_datos').length,
        omitidas: todas.filter((p) => p.estado === 'omitida').length,
        consultados: todas.filter((p) => p.meta?.ids === 'consultados').length,
      });
      try {
        const r = await this.cds.reporte(a.pais, dias, desde, {
          peticion: (p) => {
            todas.push(p);
            pendientes.push(p);
          },
          // Un paso por CD, con sus agendas
          agendas: async (porCd) => {
            pasos = porCd.map(({ cd, total }) => ({
              clave: cd.code,
              titulo: cd.alias?.[0] || cd.nombre,
              total,
              hechas: 0,
              errores: 0,
            }));
            const total = pasos.reduce((n, p) => n + p.total, 0);
            await this.datos.latir(a.id, { total, hechas: 0, actual: null, pasos });
            await volcar();
          },
          agenda: async ({ cd, ok }) => {
            this.estados.delete(a.pais);
            hechas++;
            const paso = pasos.find((p) => p.clave === cd);
            if (paso) {
              paso.hechas++;
              if (!ok) paso.errores++;
            }
            const sigue = await this.datos.latir(a.id, { hechas, actual: paso?.titulo ?? cd, pasos });
            await volcar();
            return sigue && !cancelada();
          },
        });
        await volcar();
        const quien = cancelada();
        if (quien) {
          await this.datos.terminar(a.id, 'cancelada', `Cancelada por ${quien}.`, resumen());
          return;
        }
        // Si la dieron por abandonada (o la cancelaron desde otro servidor) mientras tanto, no pisa lo que haya
        if (!(await this.datos.latir(a.id))) return;
        await this.datos.guardarReporte(a.pais, {
          ...r,
          generado: new Date().toISOString(),
          usuarioEmail: usuario.email ?? null,
          actualizacionId: a.id,
        });
        const fallidas = r.cobertura.fallidas.length;
        await this.datos.terminar(
          a.id,
          'terminada',
          fallidas ? `${fallidas} ${fallidas === 1 ? 'agenda falló' : 'agendas fallaron'}.` : null,
          resumen(),
        );
      } catch (e) {
        this.logger.error(`Reporte de CDs de ${a.pais}: ${(e as Error).message}`);
        await volcar();
        await this.datos.terminar(a.id, 'fallida', (e as Error).message, resumen()).catch(() => undefined);
      } finally {
        clearInterval(latido);
        this.enMarcha.delete(a.id);
        this.estados.delete(a.pais);
      }
    });
  }
}
