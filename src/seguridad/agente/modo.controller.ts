import { Body, Controller, Get, Put } from '@nestjs/common';
import { Auditar } from '../../auditoria/decorators/auditar.decorator.js';
import { Usuario } from '../sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { CambiarModoDto } from './dto/seguridad-agente.dto.js';
import { ModoAgenteService } from './modo.service.js';

/**
 * El interruptor que decide si el agente puede escribir.
 *
 * Lo mueve una persona desde el panel. El agente no tiene cómo llegar aquí: sus
 * herramientas son una lista cerrada (agente-v3/herramientas.ts), y ninguna
 * toca el modo.
 */
@Controller('agente/modo')
export class ModoAgenteController {
  constructor(private readonly modo: ModoAgenteService) {}

  /**
   * GET /agente/modo
   *
   * En qué modo está el agente para este usuario. Lo consulta el panel al abrir
   * el chat, para que el interruptor no mienta si el modo caducó mientras tanto.
   */
  @Get()
  estado(@Usuario() usuario: UsuarioAutenticado) {
    return this.modo.estado(usuario.id);
  }

  /**
   * PUT /agente/modo  { "modo": "editor" }
   *
   * Lo mueve una persona desde el panel, nunca el agente. Volver a "editor"
   * estando ya en editor renueva el tiempo.
   */
  @Auditar('agente.cambiarModo')
  @Put()
  cambiar(@Usuario() usuario: UsuarioAutenticado, @Body() body: CambiarModoDto) {
    return body.modo === 'editor' ? this.modo.activar(usuario.id) : this.modo.desactivar(usuario.id);
  }
}
