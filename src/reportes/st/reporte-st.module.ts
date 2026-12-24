import { Module } from '@nestjs/common';
import { RipleyModule } from '../../ripley/ripley.module.js';
import { LeadTimeModule } from '../../lead_time/lead-time.module.js';
import { ReportesComunModule } from '../comun/reportes-comun.module.js';
import { SimulacionModule } from '../../simulacion/simulacion.module.js';
import { RecepcionModule } from '../../agendas/recepcion/recepcion.module.js';
import { TransferenciaAgendasModule } from '../../agendas/transferencia/transferencia-agendas.module.js';
import { PickingModule } from '../../agendas/picking/picking.module.js';
import { ActualizadorStService } from './actualizador-st.service.js';
import { ConfiguracionStService } from './configuracion-st.service.js';
import { ConsultaFechasStService } from './consulta-fechas-st.service.js';
import { DatosStService } from './datos-st.service.js';
import { ReporteStController } from './reporte-st.controller.js';
import { ReporteStService } from './reporte-st.service.js';

/**
 * Feature del Reporte ST: la recepción y la transferencia de las tiendas, la
 * malla y la fecha teórica de Lead time, y la fecha real del simulador. Se
 * actualiza en segundo plano y se guarda para todo el equipo, como el G12.
 */
import { PickingStService } from './picking-st.service.js';

@Module({
  imports: [
    RipleyModule,
    LeadTimeModule,
    ReportesComunModule,
    SimulacionModule,
    RecepcionModule,
    TransferenciaAgendasModule,
    PickingModule,
  ],
  controllers: [ReporteStController],
  providers: [
    ReporteStService,
    ConfiguracionStService,
    DatosStService,
    ActualizadorStService,
    PickingStService,
    ConsultaFechasStService,
  ],
})
export class ReporteStModule {}
