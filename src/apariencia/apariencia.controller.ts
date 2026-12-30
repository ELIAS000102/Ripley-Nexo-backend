import { Body, Controller, Get, Put } from '@nestjs/common';
import { Auditar } from '../auditoria/decorators/auditar.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { Publico } from '../seguridad/sesion/decorators/publico.decorator.js';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import { AparienciaService } from './apariencia.service.js';
import { AparienciaDto } from './dto/apariencia.dto.js';

/** La apariencia de Nexo para todos: la normal, una de temporada o la que toque por fecha */
@Controller('apariencia')
export class AparienciaController {
  constructor(private readonly apariencia: AparienciaService) {}

  /** GET /apariencia — pública: la pantalla de entrada también la lleva, y no cuenta nada más */
  @Publico()
  @Get()
  async leer() {
    return this.apariencia.leer();
  }

  /** PUT /apariencia  { apariencia } — solo un desarrollador */
  @Auditar('apariencia.cambiar')
  @Put()
  async cambiar(@Body() body: AparienciaDto, @Usuario() usuario: UsuarioAutenticado) {
    return this.apariencia.cambiar(body.apariencia, usuario);
  }
}
