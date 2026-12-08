import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Auditar } from '../../auditoria/decorators/auditar.decorator.js';
import { Usuario } from '../../seguridad/sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';
import { ActualizadorCdsService } from './actualizador-cds.service.js';
import { CdsService } from './cds.service.js';
import { ConfiguracionCdsService } from './configuracion-cds.service.js';
import { DatosCdsService } from './datos-cds.service.js';
import { GuardarConfiguracionCdsDto } from './dto/configuracion-cds.dto.js';
import { ListarActualizacionesCdsDto, OlvidarIdsCdsDto, ReporteCdsDto } from './dto/reporte-cds.dto.js';
import { IdsCdsService, idsVigentes } from './ids-cds.service.js';
import { PickingCdsService } from './picking-cds.service.js';

/**
 * Reporte pivote de uso de capacidad (CD × jornada × día) para un rango de
 * fechas. Como el ST y el G12: se actualiza en segundo plano, uno a la vez por
 * país, y todo el equipo ve el último. Perú y Chile van cada uno por su lado.
 */
@Controller('reportes/cds')
export class CdsController {
  constructor(
    private readonly cdsService: CdsService,
    private readonly configuracion: ConfiguracionCdsService,
    private readonly actualizador: ActualizadorCdsService,
    private readonly datos: DatosCdsService,
    private readonly ids: IdsCdsService,
    private readonly picking: PickingCdsService,
  ) {}

  /** GET /reportes/cds?pais=PE&dias=3 → el reporte al momento, sin guardarlo (lo que se usaba antes) */
  @Get()
  async reporte(@Query() query: ReporteCdsDto) {
    const { pais, dias, desde } = query;
    return this.cdsService.reporte(pais, dias, desde);
  }

  /** GET /reportes/cds/estado?pais=PE → si alguien actualiza (y cuánto lleva), la última, la versión y si quien pregunta actualiza otro reporte del país */
  @Get('estado')
  async estado(@Usuario() usuario: UsuarioAutenticado, @Query() query: PaisDto) {
    return this.actualizador.estado(query.pais ?? 'PE', usuario.id);
  }

  /** GET /reportes/cds/guardado?pais=PE → el último reporte del país (null si nunca se actualizó) */
  @Get('guardado')
  async guardado(@Query() query: PaisDto) {
    return { reporte: await this.datos.leerReporte(query.pais ?? 'PE') };
  }

  /** POST /reportes/cds/actualizaciones?pais=PE&dias=3[&desde=2026-12-03] → toma el turno y actualiza en segundo plano */
  @Auditar('reporte-cd.actualizar')
  @Post('actualizaciones')
  @HttpCode(200)
  async lanzar(@Usuario() usuario: UsuarioAutenticado, @Query() query: ReporteCdsDto) {
    return this.actualizador.lanzar(usuario, query.pais ?? 'PE', { dias: query.dias, desde: query.desde });
  }

  /** GET /reportes/cds/actualizaciones?pais=PE[&dia=2026-12-03] — el historial (30 días), las últimas primero */
  @Get('actualizaciones')
  async historial(@Query() query: ListarActualizacionesCdsDto) {
    return this.datos.historial(query.pais ?? 'PE', { dia: query.dia, limite: query.limite });
  }

  /** GET /reportes/cds/actualizaciones/:id?pais=PE — una actualización con cada petición a Ripley */
  @Get('actualizaciones/:id')
  async actualizacion(@Query() query: PaisDto, @Param('id', ParseUUIDPipe) id: string) {
    return this.datos.actualizacion(query.pais ?? 'PE', id);
  }

  /** POST /reportes/cds/actualizaciones/:id/cancelar?pais=PE */
  @Post('actualizaciones/:id/cancelar')
  @HttpCode(200)
  async cancelar(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.actualizador.cancelar(query.pais ?? 'PE', id, usuario);
  }

  /**
   * PUT /reportes/cds/picking?pais=CL — cambia días del picking de los CDs en
   * Ripley desde el reporte: `{ cambios: [{ cd, jornada, fecha, asignado? | sumar? | activa? | reasignar? }] }`.
   * Una capacidad que queda en negativo desactiva el día; un día en negativo no
   * se activa. Corre en segundo plano como una actualización (toma el turno del
   * país y se ve su progreso en el estado): responde al momento con la fila en
   * curso, y cómo salió queda en ella al terminar. 409 si alguien actualiza el
   * reporte o cambia el picking.
   */
  @Auditar('reporte-cd.editar-picking')
  @Put('picking')
  async editarPicking(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Body() body: Record<string, unknown>,
  ) {
    return this.picking.editar(query.pais ?? 'PE', body, usuario);
  }

  /** GET /reportes/cds/configuracion?pais=PE → qué CDs y qué jornadas forman el reporte */
  @Get('configuracion')
  async verConfiguracion(@Query() query: PaisDto) {
    return this.configuracion.configuracion(query.pais ?? 'PE');
  }

  /**
   * PUT /reportes/cds/configuracion?pais=PE → reemplaza los CDs del país, enteros,
   * y busca los ids de Ripley de los que no los tengan: la próxima
   * actualización ya va directo a los días de cada agenda.
   */
  @Auditar('reporte-cd.configurar')
  @Put('configuracion')
  async guardarConfiguracion(
    @Query() query: PaisDto,
    @Body() body: GuardarConfiguracionCdsDto,
    @Usuario() usuario: UsuarioAutenticado,
  ) {
    const pais = query.pais ?? 'PE';
    const r = await this.configuracion.guardar(pais, body, usuario);
    // Si Ripley no responde, la configuración queda guardada igual: los ids se buscan al actualizar
    const ids = await this.cdsService
      .asegurarIds(pais)
      .catch((e: Error) => ({ guardados: 0, buscados: 0, errores: [e.message] }));
    return { ...r, ids };
  }

  /** GET /reportes/cds/ids?pais=PE → los ids guardados de cada CD configurado, y si siguen valiendo */
  @Get('ids')
  async verIds(@Query() query: PaisDto) {
    const pais = query.pais ?? 'PE';
    const [cds, guardados] = await Promise.all([this.configuracion.cds(pais), this.ids.cargar(pais)]);
    return {
      cds: cds.map((cd) => {
        const g = guardados.get(cd.code);
        return {
          code: cd.code,
          guardados: !!g,
          vigentes: idsVigentes(g, cd),
          consultadoEn: g?.consultadoEn ?? null,
          agendas: g?.agendas.map((a) => ({ jornada: a.jornada, nombre: a.nombre, activa: a.activa })) ?? [],
          excluidas: g?.excluidas ?? [],
          sinCapacidad: g?.sinCapacidad ?? [],
          todas: g?.todas ?? [],
        };
      }),
    };
  }

  /** POST /reportes/cds/ids/olvidar?pais=PE { codes? } → se vuelven a buscar en la próxima actualización */
  @Auditar('reporte-cd.olvidar-ids')
  @Post('ids/olvidar')
  @HttpCode(200)
  async olvidarIds(@Query() query: PaisDto, @Body() body: OlvidarIdsCdsDto) {
    return { olvidados: await this.ids.olvidar(query.pais ?? 'PE', body?.codes) };
  }
}
