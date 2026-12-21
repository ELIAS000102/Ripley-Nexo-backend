import { Body, Controller, Get, HttpCode, Logger, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SinMarcaSimulacro } from '../auditoria/simulacro.interceptor.js';
import { Auditar } from '../auditoria/decorators/auditar.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { PaisDto } from '../nucleo/dto/pais.dto.js';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import { ActualizadorMapaRutasService } from './actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { ConsultaMapaRutasService } from './consulta-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import { DiagnosticoMapaRutasService } from './diagnostico-mapa-rutas.service.js';
import { DiagnosticoMapaRutasDto } from './dto/diagnostico.dto.js';
import { ActualizarMapaRutasDto, ConsultarOplMapaDto, GuardarConfiguracionMapaRutasDto } from './dto/mapa-rutas.dto.js';

/**
 * Las rutas de despacho en el mapa (`docs/plan-mapa-rutas.md`): la configuración
 * (grupos de OPL), la foto de las rutas guardadas y su actualización, **solo a
 * mano** y en vivo para todos, y la lectura de un OPL que hace cada persona en
 * «Rutas por OPL», solo para ella.
 */
@Controller('mapa-rutas')
export class MapaRutasController {
  private readonly logger = new Logger(MapaRutasController.name);

  constructor(
    private readonly consultas: ConsultaMapaRutasService,
    private readonly diagnostico: DiagnosticoMapaRutasService,
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly actualizador: ActualizadorMapaRutasService,
    private readonly datos: DatosMapaRutasService,
  ) {}

  /** GET /mapa-rutas?pais=PE → la foto del país (null si nunca se actualizó) */
  @Get()
  async foto(@Query() query: PaisDto) {
    return { foto: await this.datos.leerFoto(query.pais ?? 'PE') };
  }

  /** GET /mapa-rutas/estado?pais=PE → si alguien actualiza (y cuánto lleva), la última y la versión de la foto */
  @Get('estado')
  async estado(@Usuario() usuario: UsuarioAutenticado, @Query() query: PaisDto) {
    return this.actualizador.estado(query.pais ?? 'PE', usuario.id);
  }

  /** GET /mapa-rutas/configuracion?pais=PE → los OPL del mapa */
  @Get('configuracion')
  async leerConfiguracion(@Query() query: PaisDto) {
    return this.configuracion.leer(query.pais ?? 'PE');
  }

  /** PUT /mapa-rutas/configuracion → los OPL del país, enteros (409 por versión o mientras se actualiza) */
  @Auditar('mapa-rutas.configuracion')
  @Put('configuracion')
  async guardarConfiguracion(@Usuario() usuario: UsuarioAutenticado, @Body() body: GuardarConfiguracionMapaRutasDto) {
    return this.configuracion.guardar(body.pais ?? 'PE', body, usuario);
  }

  /** POST /mapa-rutas/actualizaciones?pais=PE[&grupos=a,b | &opl=1130] → las rutas guardadas, a mano y en segundo plano */
  @Auditar('mapa-rutas.actualizar')
  @Post('actualizaciones')
  @HttpCode(200)
  async lanzar(@Usuario() usuario: UsuarioAutenticado, @Query() query: ActualizarMapaRutasDto) {
    return this.actualizador.lanzar(usuario, query.pais ?? 'PE', { opl: query.opl, grupos: query.grupos });
  }

  /**
   * POST /mapa-rutas/consultas {pais, opl} → lee un OPL solo para quien lo pide
   * («Rutas por OPL»), sin tocar la foto. Contesta un flujo NDJSON: el avance por
   * zona y, al final, el resultado (o un error). Si el panel se va, deja de leer.
   */
  @Post('consultas')
  @SinMarcaSimulacro()
  async consultar(@Body() body: ConsultarOplMapaDto, @Res() res: Response): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    let ido = false;
    res.on('close', () => {
      if (!res.writableEnded) ido = true;
    });
    try {
      for await (const evento of this.consultas.consultar(body.pais ?? 'PE', body.opl, () => ido))
        if (!ido) res.write(`${JSON.stringify(evento)}\n`);
    } catch (e) {
      this.logger.warn(`Rutas de ${body.opl} para el mapa: ${(e as Error).message}`);
      if (!ido) res.write(`${JSON.stringify({ tipo: 'error', mensaje: (e as Error).message || 'No se pudieron leer sus rutas' })}\n`);
    } finally {
      if (!ido) res.end();
    }
  }

  /** POST /mapa-rutas/actualizaciones/:id/cancelar?pais=PE */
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
   * GET /mapa-rutas/diagnostico?pais=PE&opl=1130&metodos=DP — solo lee.
   * La geografía de Ripley aplanada y, con un OPL, el cruce de sus rutas con
   * sus servicios. Tarda: lee el árbol de cada región.
   */
  @Get('diagnostico')
  async diagnosticar(@Query() query: DiagnosticoMapaRutasDto) {
    return this.diagnostico.diagnosticar(query.pais, query.opl, query.metodos?.length ? query.metodos : undefined);
  }
}
