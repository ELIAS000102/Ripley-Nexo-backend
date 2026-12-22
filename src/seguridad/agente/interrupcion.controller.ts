import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Usuario } from '../sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../../nucleo/contexto/usuario.interface.js';
import { InterrumpirDto } from './dto/seguridad-agente.dto.js';
import { InterrupcionAgenteService } from './interrupcion.service.js';

/** El botón "Detener" del chat */
@Controller('agente')
export class InterrupcionAgenteController {
  constructor(private readonly interrupcion: InterrupcionAgenteService) {}

  /** POST /agente/interrumpir  { "peticion": "…" } — el agente no lee ni escribe nada más para esa petición */
  @Post('interrumpir')
  @HttpCode(200)
  interrumpir(@Usuario() usuario: UsuarioAutenticado, @Body() body: InterrumpirDto) {
    return this.interrupcion.interrumpir(body.peticion, usuario.id);
  }
}
