import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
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
import { Auditar } from '../../auditoria/decorators/auditar.decorator.js';
import { Usuario } from '../../seguridad/sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { PaisDto } from '../../nucleo/dto/pais.dto.js';
import { hoyEnPais } from '../../nucleo/fechas.js';
import { ActualizadorStService } from './actualizador-st.service.js';
import { ConfiguracionStService } from './configuracion-st.service.js';
import { ConsultaFechasStService } from './consulta-fechas-st.service.js';
import { DatosStService } from './datos-st.service.js';
import { PickingStService } from './picking-st.service.js';
import {
  ConsultarFechasStDto,
  GuardarConfiguracionStQueryDto,
  LanzarActualizacionStDto,
  ListarActualizacionesStDto,
} from './dto/reporte-st.dto.js';

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TAMANO_MAXIMO = 1024 * 1024;
interface ArchivoSubido {
  originalname: string;
  buffer: Buffer;
}

/**
 * Reporte ST (site to store): la recepción y la transferencia de cada tienda,
 * cruzadas con la malla de Lead time, y la fecha teórica frente a la real.
 * Como el G12: se actualiza en segundo plano y lo ve igual todo el equipo.
 */
@Controller('reportes/st')
export class ReporteStController {
  constructor(
    private readonly actualizador: ActualizadorStService,
    private readonly configuracion: ConfiguracionStService,
    private readonly datos: DatosStService,
    private readonly picking: PickingStService,
    private readonly fechas: ConsultaFechasStService,
  ) {}

  /** GET /reportes/st?pais=CL → el último reporte del país (null si nunca se actualizó) */
  @Get()
  async ver(@Query() query: PaisDto) {
    return { reporte: await this.datos.leerReporte(query.pais ?? 'PE') };
  }

  /** GET /reportes/st/estado?pais=CL → si alguien actualiza (y cuánto lleva), la última y la versión del reporte */
  @Get('estado')
  async estado(@Query() query: PaisDto) {
    return this.actualizador.estado(query.pais ?? 'PE');
  }

  /**
   * POST /reportes/st/actualizaciones?pais=CL[&alcance=todo|st|picking][&semanas=4][&dias=7] →
   * toma el turno y actualiza en segundo plano; 409 si otra persona actualiza
   */
  @Auditar('reporte-st.actualizar')
  @Post('actualizaciones')
  @HttpCode(200)
  async lanzar(@Usuario() usuario: UsuarioAutenticado, @Query() query: LanzarActualizacionStDto) {
    return this.actualizador.lanzar(usuario, query.pais ?? 'PE', {
      alcance: query.alcance,
      semanas: query.semanas,
      dias: query.dias,
    });
  }

  /** POST /reportes/st/actualizaciones/:id/cancelar?pais=CL */
  @Post('actualizaciones/:id/cancelar')
  @HttpCode(200)
  async cancelar(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.actualizador.cancelar(query.pais ?? 'PE', id, usuario);
  }

  /** GET /reportes/st/actualizaciones?pais=CL[&dia=2026-12-01] — el historial (30 días), las últimas primero */
  @Get('actualizaciones')
  async historial(@Query() query: ListarActualizacionesStDto) {
    return this.datos.historial(query.pais ?? 'PE', { dia: query.dia, limite: query.limite });
  }

  /** GET /reportes/st/actualizaciones/:id — una actualización con cada petición a Ripley */
  @Get('actualizaciones/:id')
  async verActualizacion(@Param('id', ParseUUIDPipe) id: string) {
    return this.datos.actualizacion(id);
  }

  /**
   * POST /reportes/st/fechas?pais=CL — `{ buscar: 'transferencia', filas: [{ codigo, fecha }] }`:
   * la fecha de transferencia de cada recepción (o al revés, con `buscar:
   * 'recepcion'`) según la malla vinculada. Solo calcula: no llama a Ripley.
   */
  @Post('fechas')
  @HttpCode(200)
  async consultarFechas(@Query() query: PaisDto, @Body() body: ConsultarFechasStDto) {
    return this.fechas.consultar(query.pais ?? 'PE', body.buscar, body.filas);
  }

  /**
   * PUT /reportes/st/picking?pais=CL — cambia días de los pickings RT o DT en
   * Ripley: `{ tabla: 'pickingRt', cambios: [{ codigo, fecha, asignado?, activa? }] }`.
   * Corre en segundo plano como una actualización (toma el turno del país y se
   * ve su progreso en el estado): responde al momento con la fila en curso, y
   * cómo salió queda en ella al terminar. 409 si alguien actualiza el reporte o
   * cambia el picking.
   */
  @Auditar('reporte-st.editar-picking')
  @Put('picking')
  async editarPicking(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Body() body: Record<string, unknown>,
  ) {
    return this.picking.editar(query.pais ?? 'PE', body, usuario);
  }

  // ───────── Configuración ─────────

  /** GET /reportes/st/configuracion?pais=CL → la configuración, los grupos de Lead time y cuántos ids hay guardados */
  @Get('configuracion')
  async verConfiguracion(@Query() query: PaisDto) {
    return this.configuracion.leer(query.pais ?? 'PE');
  }

  /** PUT /reportes/st/configuracion?pais=CL[&version=…] → la reemplaza entera; 409 si otra persona guardó después o alguien actualiza */
  @Auditar('reporte-st.configurar')
  @Put('configuracion')
  async guardarConfiguracion(
    @Query() query: GuardarConfiguracionStQueryDto,
    @Body() body: Record<string, unknown>,
    @Usuario() usuario: UsuarioAutenticado,
  ) {
    const forzar = query.forzar === 'true' || query.forzar === '1';
    return this.configuracion.guardar(query.pais ?? 'PE', body, usuario, forzar ? undefined : query.version);
  }

  /** POST /reportes/st/configuracion/exportar?pais=CL (la configuración del editor en el cuerpo) → un .xlsx */
  @Post('configuracion/exportar')
  @HttpCode(200)
  async exportar(@Query() query: PaisDto, @Body() body: Record<string, unknown>, @Res() res: Response) {
    const pais = query.pais ?? 'PE';
    const contenido = await this.configuracion.exportar(pais, body);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="configuracion-reporte-st-${pais}-${hoyEnPais(pais)}.xlsx"`,
    );
    res.send(contenido);
  }

  /** POST /reportes/st/configuracion/importar?pais=CL (multipart, campo "archivo") → { configuracion, errores }; no guarda */
  @Post('configuracion/importar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: TAMANO_MAXIMO } }))
  async importar(@Query() query: PaisDto, @UploadedFile() archivo: ArchivoSubido | undefined) {
    if (!archivo?.buffer?.length) throw new BadRequestException('Falta el archivo: súbelo en el campo "archivo".');
    if (!/\.xlsx$/i.test(archivo.originalname))
      throw new BadRequestException(
        'El archivo tiene que ser un Excel .xlsx exportado desde la configuración del Reporte ST.',
      );
    return this.configuracion.importar(query.pais ?? 'PE', archivo.buffer);
  }

  /** POST /reportes/st/ids/olvidar?pais=CL → los ids guardados se vuelven a consultar en la próxima actualización */
  @Auditar('reporte-st.olvidar-ids')
  @Post('ids/olvidar')
  @HttpCode(200)
  async olvidarIds(@Query() query: PaisDto) {
    return this.configuracion.olvidarIds(query.pais ?? 'PE');
  }
}
