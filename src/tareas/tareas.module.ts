import { Module } from '@nestjs/common';
import { TareasController } from './tareas.controller.js';
import { TareasService } from './tareas.service.js';

/** Tablero de tareas del equipo: tareas con responsable, prioridad, fecha límite y estado */
@Module({
  controllers: [TareasController],
  providers: [TareasService],
})
export class TareasModule {}
