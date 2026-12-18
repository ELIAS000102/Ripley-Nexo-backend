import {
  Optional,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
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
import { ActualizadorG12Service } from './actualizador-g12.service.js';
import { CuadrosG12Service } from './cuadros-g12.service.js';
import { CLAVES_COMPONENTES } from './g12.componentes.js';
import { ConfiguracionG12Service } from './configuracion-g12.service.js';
import { nombreXlsxConfiguracion } from './configuracion-xlsx.js';
import {
  CrearActualizacionG12Dto,
  GuardarConfiguracionG12Dto,
  GuardarConfiguracionLeadTimeG12Dto,
  ListarActualizacionesG12Dto,
  OlvidarIdsG12Dto,
  ProbarG12Dto,
} from './dto/g12.dto.js';
import { HistorialG12Service } from './historial-g12.service.js';
import { LeadTimeG12Service } from './leadtime-g12.service.js';
import { MonitoreoG12Service } from './monitoreo-g12.service.js';
import { OracleG12Service } from './oracle-g12.service.js';
import { ReporteG12Service } from './reporte-g12.service.js';
import { SolicitudesG12Service } from './solicitudes-g12.service.js';
import { nombreXlsxSolicitudes, solicitudesAXlsx } from './solicitudes-xlsx.js';
import type { ClaveComponente } from './interfaces/g12.interface.js';

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Un Excel de configuración es pequeño: 1 MB sobra */
const TAMANO_MAXIMO = 1024 * 1024;

interface ArchivoSubido {
  originalname: string;
  buffer: Buffer;
  size: number;
}

/**
 * El reporte G12, uno por país y el mismo para todo el equipo (2026-11-11).
 * Leerlo no va a Ripley; actualizarlo sí, y de una en una por país.
 */
@Controller('reportes/g12')
export class G12Controller {
  constructor(
    private readonly reporte: ReporteG12Service,
    private readonly configuracion: ConfiguracionG12Service,
    private readonly historial: HistorialG12Service,
    private readonly actualizador: ActualizadorG12Service,
    private readonly oracle: OracleG12Service,
    private readonly solicitudes: SolicitudesG12Service,
    private readonly cuadros: CuadrosG12Service,
    @Optional() private readonly monitoreo?: MonitoreoG12Service,
    @Optional() private readonly leadTime?: LeadTimeG12Service,
  ) {}

  /**
   * GET /reportes/g12?pais=PE[&ligero=true] — lo último generado del país, el mismo
   * para todos. No va a Ripley. Ligero: sin las peticiones (lo que devolvió Ripley),
   * que se piden por cuadro con GET cuadros/:clave
   */
  @Get()
  async ver(@Query() query: PaisDto, @Query('ligero') ligero?: string) {
    return this.reporte.reporte(query.pais ?? 'PE', { ligero: ligero === 'true' || ligero === '1' });
  }

  /** GET /reportes/g12/cuadros/:clave?pais=PE — un cuadro guardado con sus peticiones: lo que enseña "Datos" */
  @Get('cuadros/:clave')
  async cuadro(@Query() query: PaisDto, @Param('clave') clave: string) {
    if (!(CLAVES_COMPONENTES as readonly string[]).includes(clave))
      throw new NotFoundException('Ese cuadro no existe.');
    const c = await this.cuadros.uno(query.pais ?? 'PE', clave as ClaveComponente);
    if (!c) throw new NotFoundException('Ese cuadro todavía no se ha generado.');
    return { clave: c.clave, hoy: c.hoy, generado: c.generado, peticiones: c.peticiones };
  }

  /**
   * GET /reportes/g12/lead-time?pais=PE — el apartado "Lead Time": la fecha del
   * simulador de cada fila contra la teórica de la matriz o malla del grupo
   * vinculado a su cuadro. Con lo guardado; no va a Ripley.
   */
  @Get('lead-time')
  async verLeadTime(@Query() query: PaisDto) {
    if (!this.leadTime) throw new NotFoundException('El apartado Lead Time no está disponible.');
    return this.leadTime.comparar(query.pais ?? 'PE');
  }

  /**
   * GET /reportes/g12/lead-time/configuracion?pais=PE — la configuración propia
   * del apartado (la hora de corte por cuadro o por fila) y los cuadros con
   * simulación y sus filas para elegir.
   */
  @Get('lead-time/configuracion')
  async verConfiguracionLeadTime(@Query() query: PaisDto) {
    if (!this.leadTime) throw new NotFoundException('El apartado Lead Time no está disponible.');
    return this.leadTime.leerConfiguracion(query.pais ?? 'PE');
  }

  /**
   * PUT /reportes/g12/lead-time/configuracion?pais=PE[&version=…] — la
   * reemplaza entera. La hora de una fila manda sobre la de su cuadro; sin
   * ninguna, la del simulador. Con `version`, 409 si otra persona guardó después.
   */
  @Auditar('reporte-g12.configurar-lead-time')
  @Put('lead-time/configuracion')
  async guardarConfiguracionLeadTime(
    @Query() query: PaisDto,
    @Body() body: GuardarConfiguracionLeadTimeG12Dto,
    @Usuario() usuario: UsuarioAutenticado,
    @Query('version') version?: string,
  ) {
    if (!this.leadTime) throw new NotFoundException('El apartado Lead Time no está disponible.');
    return this.leadTime.guardarConfiguracion(
      query.pais ?? 'PE',
      {
        cuadros: body.cuadros.map((c) => ({
          clave: c.clave as ClaveComponente,
          corte: c.corte ?? null,
          filas: c.filas ?? [],
        })),
      },
      usuario,
      version,
    );
  }

  /**
   * GET /reportes/g12/estado?pais=PE — si alguien está actualizando y por dónde
   * va, la última actualización y la versión de lo guardado. Es lo que el panel
   * pregunta cada pocos segundos: no trae los datos de las tablas.
   */
  @Get('estado')
  async estado(@Usuario() usuario: UsuarioAutenticado, @Query() query: PaisDto) {
    return this.actualizador.estado(query.pais ?? 'PE', usuario);
  }

  /**
   * GET /reportes/g12/monitoreo?pais=PE — solo el monitoreo de capacidad de DD
   * Lima: el estado, los módulos y las alertas de hoy. Lo pregunta Nexo cada
   * minuto desde cualquier página para avisar de una alerta sin estar en el G12.
   * Lee Supabase y nada más; null si el monitoreo todavía no está (falta su SQL).
   */
  @Get('monitoreo')
  async verMonitoreo(@Query() query: PaisDto) {
    return (await this.monitoreo?.leer(query.pais ?? 'PE')) ?? null;
  }

  /**
   * POST /reportes/g12/oracle/clave — una clave de carga nueva para quien la
   * pide (la anterior deja de valer). Se devuelve UNA vez: va en la tabla
   * CONFIG de su Excel de carga, que con ella atiende solo sus pedidos.
   */
  @Auditar('reporte-g12.clave-oracle')
  @Post('oracle/clave')
  @HttpCode(200)
  async claveOracle(@Usuario() usuario: UsuarioAutenticado) {
    return this.oracle.crearClave(usuario);
  }

  /**
   * POST /reportes/g12/oracle/excel?pais=PE&reemplazar=true — el Excel de carga de
   * quien lo pide, con su correo en el nombre y una clave nueva dentro (la de
   * antes deja de valer). 409 si ya tiene uno y no confirma `reemplazar`; 429
   * pasado el máximo de descargas del día. POST porque crea una clave.
   */
  @Auditar('reporte-g12.excel-oracle')
  @Post('oracle/excel')
  async excelOracle(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Query('reemplazar') reemplazar: string | undefined,
    @Res() res: Response,
  ) {
    const { nombre, contenido } = await this.oracle.descargarExcel(
      usuario,
      query.pais ?? 'PE',
      reemplazar === 'true' || reemplazar === '1',
    );
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${nombre}"; filename*=UTF-8''${encodeURIComponent(nombre)}`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(contenido);
  }

  // ───────── Actualizar (una a la vez por país) ─────────

  /**
   * POST /reportes/g12/actualizaciones?pais=PE  { tipo, claves? } — toma el
   * turno del país y actualiza en segundo plano. Responde al momento; 409 si
   * otra persona está actualizando.
   */
  @Post('actualizaciones')
  @HttpCode(200)
  async lanzar(
    @Usuario() usuario: UsuarioAutenticado,
    @Query() query: PaisDto,
    @Body() body: CrearActualizacionG12Dto,
  ) {
    return this.actualizador.lanzar(usuario, query.pais ?? 'PE', body.tipo, body.claves, {
      solicitudes: body.solicitudes,
    });
  }

  /** POST /reportes/g12/actualizaciones/:id/cancelar — solo quien la lanzó o un administrador */
  @Post('actualizaciones/:id/cancelar')
  @HttpCode(200)
  async cancelar(@Usuario() usuario: UsuarioAutenticado, @Param('id', ParseUUIDPipe) id: string) {
    return this.actualizador.cancelar(id, usuario);
  }

  /** GET /reportes/g12/actualizaciones?pais=PE[&dia=2026-11-10] — el historial, las últimas primero */
  @Get('actualizaciones')
  async listarActualizaciones(@Query() query: ListarActualizacionesG12Dto) {
    return this.historial.listar(query.pais ?? 'PE', { dia: query.dia, limite: query.limite });
  }

  /** GET /reportes/g12/actualizaciones/:id — una actualización con todas sus peticiones */
  @Get('actualizaciones/:id')
  async verActualizacion(@Param('id', ParseUUIDPipe) id: string) {
    return this.historial.obtener(id);
  }

  // ───────── Solicitudes (RS_SOLICITUDES del Excel) ─────────

  /** GET /reportes/g12/solicitudes?pais=PE — las últimas generadas del país, las mismas para todos (null: nunca). Se generan con POST actualizaciones { tipo: 'solicitudes' } */
  @Get('solicitudes')
  async verSolicitudes(@Query() query: PaisDto) {
    return { solicitudes: await this.solicitudes.leer(query.pais ?? 'PE') };
  }

  /** GET /reportes/g12/solicitudes/xlsx?pais=PE&llenos=true — en un Excel con el formato de la PLT: los días a solicitar (o solo los llenos) */
  @Get('solicitudes/xlsx')
  async exportarSolicitudes(
    @Query() query: PaisDto,
    @Query('llenos') llenos: string | undefined,
    @Res() res: Response,
  ) {
    const pais = query.pais ?? 'PE';
    const s = await this.solicitudes.leer(pais);
    if (!s)
      throw new BadRequestException('Todavía no hay Solicitudes de este país: genéralas con «Actualizar solicitudes».');
    const contenido = await solicitudesAXlsx(s, { soloLlenos: llenos === 'true' || llenos === '1' });
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nombreXlsxSolicitudes(pais)}"`);
    res.send(contenido);
  }

  /** GET /reportes/g12/actualizaciones/:id/xlsx — la actualización y sus peticiones en un Excel */
  @Get('actualizaciones/:id/xlsx')
  async exportarActualizacion(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { nombre, contenido } = await this.historial.xlsx(id);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
    res.send(contenido);
  }

  // ───────── Configuración ─────────

  /** GET /reportes/g12/configuracion?pais=PE */
  @Get('configuracion')
  async verConfiguracion(@Query() query: PaisDto) {
    return this.configuracion.leer(query.pais ?? 'PE');
  }

  /**
   * PUT /reportes/g12/configuracion?pais=PE[&version=…] — la reemplaza entera; 409
   * mientras alguien actualiza. Con `version` (el actualizadoEn que se leyó), 409
   * `motivo: 'version'` si otra persona guardó después; sin ella (o con
   * `forzar=true`), se guarda encima.
   */
  @Auditar('reporte-g12.configurar')
  @Put('configuracion')
  async guardarConfiguracion(
    @Query() query: PaisDto,
    @Body() body: GuardarConfiguracionG12Dto,
    @Usuario() usuario: UsuarioAutenticado,
    @Query('version') version?: string,
    @Query('forzar') forzar?: string,
  ) {
    const comprobar = forzar === 'true' || forzar === '1' ? undefined : version;
    return this.configuracion.guardar(query.pais ?? 'PE', body, usuario, comprobar);
  }

  /**
   * POST /reportes/g12/configuracion/exportar?pais=PE — la configuración que
   * llega (la del editor, guardada o no) en un Excel. Es un POST porque lleva
   * la configuración en el cuerpo.
   */
  @Post('configuracion/exportar')
  @HttpCode(200)
  async exportarConfiguracion(@Query() query: PaisDto, @Body() body: GuardarConfiguracionG12Dto, @Res() res: Response) {
    const pais = query.pais ?? 'PE';
    const contenido = await this.configuracion.exportar(body, pais);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nombreXlsxConfiguracion(pais)}"`);
    res.send(contenido);
  }

  /**
   * POST /reportes/g12/configuracion/importar  (multipart, campo "archivo") — un
   * Excel exportado, leído y comprobado con las reglas de guardar. No guarda
   * nada: devuelve { configuracion, errores } para el editor.
   */
  @Post('configuracion/importar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: TAMANO_MAXIMO } }))
  async importarConfiguracion(@Query() query: PaisDto, @UploadedFile() archivo: ArchivoSubido | undefined) {
    if (!archivo?.buffer?.length) throw new BadRequestException('Falta el archivo: súbelo en el campo "archivo".');
    if (!/\.xlsx$/i.test(archivo.originalname))
      throw new BadRequestException(
        'El archivo tiene que ser un Excel .xlsx exportado desde la configuración del G12.',
      );
    return this.configuracion.importar(archivo.buffer, query.pais ?? 'PE');
  }

  // ───────── Ids de Ripley guardados ─────────

  /** GET /reportes/g12/ids?pais=PE — cuántos ítems tienen sus ids guardados y cuántos se consultan en la próxima actualización */
  @Get('ids')
  async ids(@Query() query: PaisDto) {
    return this.configuracion.resumenIds(query.pais ?? 'PE');
  }

  /**
   * POST /reportes/g12/ids/olvidar?pais=PE  { claves? } — olvida los ids guardados
   * (de esos cuadros, o de todo el país): se consultan otra vez en la próxima
   * actualización. Para cuando en Ripley aparece una agenda nueva en una zona ya configurada.
   */
  @Auditar('reporte-g12.olvidar-ids')
  @Post('ids/olvidar')
  @HttpCode(200)
  async olvidarIds(@Query() query: PaisDto, @Body() body: OlvidarIdsG12Dto) {
    return this.configuracion.olvidarIds(query.pais ?? 'PE', body.claves as ClaveComponente[] | undefined);
  }

  /** POST /reportes/g12/probar?pais=PE — lo que daría un bloque del editor, sin guardarlo */
  @Post('probar')
  @HttpCode(200)
  async probar(@Query() query: PaisDto, @Body() body: ProbarG12Dto) {
    return this.reporte.probar(body, query.pais ?? 'PE');
  }
}
