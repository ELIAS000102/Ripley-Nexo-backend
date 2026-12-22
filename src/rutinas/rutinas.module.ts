import { Module } from '@nestjs/common';
import { RutinasController } from './rutinas.controller.js';
import { RutinasService } from './rutinas.service.js';

/**
 * Tareas guardadas para que el agente las haga solo. Nadie las ejecuta desde
 * que se retiró n8n (ver RutinasController).
 */
@Module({
  controllers: [RutinasController],
  providers: [RutinasService],
})
export class RutinasModule {}
