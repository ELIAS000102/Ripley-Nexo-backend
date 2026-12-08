import { Module } from '@nestjs/common';
import { PickingModule } from '../../agendas/picking/picking.module.js';
import { RipleyModule } from '../../ripley/ripley.module.js';
import { ReportesComunModule } from '../comun/reportes-comun.module.js';
import { ActualizadorCdsService } from './actualizador-cds.service.js';
import { CdsController } from './cds.controller.js';
import { CdsService } from './cds.service.js';
import { ConfiguracionCdsService } from './configuracion-cds.service.js';
import { DatosCdsService } from './datos-cds.service.js';
import { IdsCdsService } from './ids-cds.service.js';
import { PickingCdsService } from './picking-cds.service.js';

@Module({
  imports: [RipleyModule, ReportesComunModule, PickingModule],
  controllers: [CdsController],
  providers: [
    CdsService,
    ConfiguracionCdsService,
    DatosCdsService,
    IdsCdsService,
    ActualizadorCdsService,
    PickingCdsService,
  ],
  // La configuración de los CDs la usa también la agente: para reconocerlos y reasignar
  exports: [CdsService, ConfiguracionCdsService],
})
/** Feature de reportes: uso de capacidad de picking agregado por centro de distribución. */
export class CdsModule {}
