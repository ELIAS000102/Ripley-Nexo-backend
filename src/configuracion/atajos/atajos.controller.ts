import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Auditar } from '../../auditoria/decorators/auditar.decorator.js';
import { Usuario } from '../../seguridad/sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { EjecutorAtajoService } from './ejecutor.service.js';
import { AtajosService } from './atajos.service.js';
import { CrearAtajoDto, EditarAtajoDto, ListarAtajosDto } from './dto/atajos.dto.js';

/**
 * Atajos: tandas de consulta con sus datos ya puestos.
 *
 * Son compartidas —todo el equipo ve y ejecuta las mismas— y cada cambio queda
 * en el registro de uso. Vivían escritas en el código; están en Supabase porque
 * son datos de la operación, y una tienda nueva no puede necesitar un
 * despliegue.
 *
 * **Solo consultan.** Sirven para que el agente sepa a qué se refiere un nombre
 * de la casa: "BT LIMA" son cinco OPL con sus zonas, y el backend solo entiende
 * códigos. Guardado aquí, preguntar por el BT Lima funciona sin que esos cinco
 * códigos estén escritos en el prompt ni en el código.
 */
@Controller('configuracion/atajos')
export class AtajosController {
  constructor(
    private readonly atajos: AtajosService,
    private readonly ejecutor: EjecutorAtajoService,
  ) {}

  /** GET .../atajos?incluirInactivas=true */
  @Get()
  async listar(@Query() query: ListarAtajosDto) {
    return this.atajos.listar(query);
  }

  /** GET .../atajos/{id} */
  @Get(':id')
  async obtener(@Param('id') id: string) {
    return this.atajos.obtener(id);
  }

  /** POST .../atajos */
  @Auditar('atajo.crear')
  @Post()
  async crear(@Usuario() usuario: UsuarioAutenticado, @Body() body: CrearAtajoDto) {
    return this.atajos.crear(usuario, body);
  }

  /** PUT .../atajos/{id} */
  @Auditar('atajo.editar')
  @Put(':id')
  async editar(@Param('id') id: string, @Body() body: EditarAtajoDto) {
    return this.atajos.editar(id, body);
  }

  /**
   * DELETE .../atajos/{id}
   *
   * La apaga; no la borra. Puede estar nombrada en el historial de auditoría, y
   * perder el nombre deja el registro sin sentido.
   */
  @Auditar('atajo.retirar')
  @Delete(':id')
  async retirar(@Param('id') id: string) {
    return this.atajos.retirar(id);
  }

  /**
   * POST .../atajos/{id}/ejecutar
   *
   * Va por `POST` aunque haya atajos que solo consultan: los que
   * llevan bloques de edición **escriben en Ripley**, y eso no puede ir en un
   * verbo que cualquier cosa reintenta sola.
   *
   * Se audita siempre. Una que solo consulta deja una línea de más en el
   * historial, y es el lado bueno en el que equivocarse.
   */
  @Auditar('atajo.ejecutar')
  @Post(':id/ejecutar')
  async ejecutar(
    @Usuario() usuario: UsuarioAutenticado,
    @Param('id') id: string,
    @Query('soloPrimeras') soloPrimeras?: string,
  ) {
    const atajo = await this.atajos.obtener(id);

    return this.ejecutor.ejecutar(usuario, atajo, soloPrimeras ? Number(soloPrimeras) : undefined);
  }
}
