import { Module } from '@nestjs/common';
import { EnVivoModule } from '../en-vivo/en-vivo.module.js';
import { AuthModule } from '../seguridad/sesion/auth.module.js';
import { AparienciaController } from './apariencia.controller.js';
import { AparienciaService } from './apariencia.service.js';

/** La apariencia de Nexo (normal o de temporada), que elige un desarrollador para todos */
@Module({
  imports: [AuthModule, EnVivoModule],
  controllers: [AparienciaController],
  providers: [AparienciaService],
})
export class AparienciaModule {}
