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
import { ReporteCdsDto } from './dto/reporte-cds.dto.js';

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
  ) {}

  /** GET /reportes/cds?pais=PE&dias=3 → el reporte al momento, sin guardarlo (lo que se usaba antes) */
  @Get()
  async reporte(@Query() query: ReporteCdsDto) {
    const { pais, dias, desde } = query;
    return this.cdsService.reporte(pais, dias, desde);
  }

  /** GET /reportes/cds/estado?pais=PE → si alguien actualiza (y cuánto lleva), la última, la versión y si otro reporte del país está en curso */
  @Get('estado')
  async estado(@Query() query: PaisDto) {
    return this.actualizador.estado(query.pais ?? 'PE');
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

  /** GET /reportes/cds/configuracion?pais=PE → qué CDs y qué jornadas forman el reporte */
  @Get('configuracion')
  async verConfiguracion(@Query() query: PaisDto) {
    return this.configuracion.configuracion(query.pais ?? 'PE');
  }

  /** PUT /reportes/cds/configuracion?pais=PE → reemplaza los CDs del país, enteros */
  @Auditar('reporte-cd.configurar')
  @Put('configuracion')
  async guardarConfiguracion(
    @Query() query: PaisDto,
    @Body() body: GuardarConfiguracionCdsDto,
    @Usuario() usuario: UsuarioAutenticado,
  ) {
    return this.configuracion.guardar(query.pais ?? 'PE', body, usuario);
  }
}
