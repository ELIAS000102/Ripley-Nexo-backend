import { Controller, Get } from '@nestjs/common';
import { Publico } from '../seguridad/sesion/decorators/publico.decorator.js';

/**
 * Dice que el servidor ya atiende.
 *
 * Railway la llama al desplegar y no quita el servidor anterior hasta que
 * responde 200. Es pública porque Railway no tiene sesión, y no cuenta nada
 * del sistema. A propósito no consulta Supabase ni Ripley: una caída suya
 * no debe impedir publicar una versión nueva.
 */
@Controller('salud')
export class SaludController {
  /** GET /salud */
  @Publico()
  @Get()
  salud() {
    return { ok: true };
  }
}
