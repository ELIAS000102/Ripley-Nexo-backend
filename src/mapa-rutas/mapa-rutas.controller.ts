import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { SinMarcaSimulacro } from '../auditoria/simulacro.interceptor.js';
import { Auditar } from '../auditoria/decorators/auditar.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { hoyEnPais } from '../nucleo/fechas.js';
import { PaisDto } from '../nucleo/dto/pais.dto.js';
import { GuardarRutasDto } from '../configuracion/rutas/dto/rutas.dto.js';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import { ActualizadorMapaRutasService } from './actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { ConsultaMapaRutasService } from './consulta-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import {
  ActualizarIdsMapaDto,
  ActualizarMapaRutasDto,
  ConsultarOplMapaDto,
  ExportarConfiguracionMapaRutasDto,
  ExportarRutasLugarDto,
  GuardarConfiguracionMapaRutasDto,
} from './dto/mapa-rutas.dto.js';
import { EdicionMapaRutasService } from './edicion-mapa-rutas.service.js';
import { ExcelMapaRutasService } from './excel-mapa-rutas.service.js';
import { RefrescoIdsMapaRutasService } from './refresco-ids-mapa-rutas.service.js';

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Una configuración exportada lleva también las rutas leídas: más que las de los reportes */
const TAMANO_MAXIMO = 10 * 1024 * 1024;
interface ArchivoSubido {
  originalname: string;
  buffer: Buffer;
}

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
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly actualizador: ActualizadorMapaRutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly ids: RefrescoIdsMapaRutasService,
    private readonly excel: ExcelMapaRutasService,
    private readonly edicion: EdicionMapaRutasService,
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

  /** POST /mapa-rutas/configuracion/exportar?pais=PE (la del editor en el cuerpo) → un .xlsx con todos los ids guardados */
  @Post('configuracion/exportar')
  @HttpCode(200)
  async exportar(@Query() query: PaisDto, @Body() body: ExportarConfiguracionMapaRutasDto, @Res() res: Response) {
    const pais = query.pais ?? 'PE';
    const contenido = await this.excel.exportar(pais, body);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="configuracion-mapa-rutas-${pais}-${hoyEnPais(pais)}.xlsx"`,
    );
    res.send(contenido);
  }

  /** POST /mapa-rutas/rutas/exportar?pais=PE {tipo, nombre, distritos, opls} → un .xlsx con las rutas guardadas que llegan a ese lugar */
  @Post('rutas/exportar')
  @HttpCode(200)
  async exportarLugar(@Query() query: PaisDto, @Body() body: ExportarRutasLugarDto, @Res() res: Response) {
    const { archivo, contenido } = await this.excel.exportarLugar(query.pais ?? 'PE', body);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${archivo}"`);
    res.send(contenido);
  }

  /**
   * PUT /mapa-rutas/rutas {pais, mainZone, cambios} → guarda en Ripley los cambios de una zona y los pasa a las
   * rutas guardadas. El mismo cuerpo que PUT /configuracion/rutas; 409 (motivo 'ruta') si alguien cambió lo mismo
   */
  @Auditar('rutas.guardar')
  @Put('rutas')
  async guardarRutas(@Usuario() usuario: UsuarioAutenticado, @Body() body: GuardarRutasDto) {
    return this.edicion.guardar(body, usuario.email ?? null);
  }

  /** POST /mapa-rutas/configuracion/importar?pais=PE (multipart, campo "archivo") → { grupos, errores }; no guarda */
  @Post('configuracion/importar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: TAMANO_MAXIMO } }))
  async importar(@Query() query: PaisDto, @UploadedFile() archivo: ArchivoSubido | undefined) {
    if (!archivo?.buffer?.length) throw new BadRequestException('Falta el archivo: súbelo en el campo "archivo".');
    if (!/\.xlsx$/i.test(archivo.originalname))
      throw new BadRequestException('El archivo tiene que ser un Excel .xlsx exportado desde la configuración del mapa.');
    return this.excel.importar(query.pais ?? 'PE', archivo.buffer);
  }

  /** GET /mapa-rutas/ids?pais=PE → qué ids de Ripley hay guardados, por OPL y en total */
  @Get('ids')
  async resumenIds(@Query() query: PaisDto) {
    return this.ids.resumen(query.pais ?? 'PE');
  }

  /**
   * POST /mapa-rutas/ids/actualizar {pais, opl?} → vuelve a buscar en Ripley los ids
   * de todos los OPL del mapa (y los de servicios y regiones) o de uno. Flujo NDJSON
   * como el de las consultas.
   */
  @Auditar('mapa-rutas.actualizar-ids')
  @Post('ids/actualizar')
  @SinMarcaSimulacro()
  async actualizarIds(
    @Usuario() usuario: UsuarioAutenticado,
    @Body() body: ActualizarIdsMapaDto,
    @Res() res: Response,
  ): Promise<void> {
    const pais = body.pais ?? 'PE';
    const opls = await this.ids.preparar(pais, body.opl);
    await this.enFlujo(res, `Ids del mapa de ${pais}`, (seFue) =>
      this.ids.actualizar(pais, opls, !body.opl, usuario.email ?? null, seFue),
    );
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
    await this.enFlujo(res, `Rutas de ${body.opl} para el mapa`, (seFue) =>
      this.consultas.consultar(body.pais ?? 'PE', body.opl, seFue),
    );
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

  /** Contesta los eventos de un generador según salen, una línea NDJSON cada uno; un fallo es el último evento */
  private async enFlujo(res: Response, que: string, eventos: (seFue: () => boolean) => AsyncGenerator<unknown>) {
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
      for await (const evento of eventos(() => ido)) if (!ido) res.write(`${JSON.stringify(evento)}\n`);
    } catch (e) {
      this.logger.warn(`${que}: ${(e as Error).message}`);
      if (!ido)
        res.write(`${JSON.stringify({ tipo: 'error', mensaje: (e as Error).message || 'No se pudo leer de Ripley' })}\n`);
    } finally {
      if (!ido) res.end();
    }
  }
}
