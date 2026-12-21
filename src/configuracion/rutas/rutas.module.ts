import { Module } from '@nestjs/common';
import { RipleyModule } from '../../ripley/ripley.module.js';
import { RutasController } from './rutas.controller.js';
import { RutasService } from './rutas.service.js';

/** Consulta de las rutas de despacho (distritos por zona) de cada OPL. */
@Module({
  imports: [RipleyModule],
  controllers: [RutasController],
  providers: [RutasService],
  exports: [RutasService],
})
export class RutasModule {}
