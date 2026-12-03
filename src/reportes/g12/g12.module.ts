import { Module } from '@nestjs/common';
import { AgenteModule } from '../../agente/agente.module.js';
import { AuthModule } from '../../seguridad/sesion/auth.module.js';
import { DespachoModule } from '../../agendas/despacho/despacho.module.js';
import { PickingModule } from '../../agendas/picking/picking.module.js';
import { RecepcionModule } from '../../agendas/recepcion/recepcion.module.js';
import { RipleyModule } from '../../ripley/ripley.module.js';
import { SimulacionModule } from '../../simulacion/simulacion.module.js';
import { ReportesComunModule } from '../comun/reportes-comun.module.js';
import { LeadTimeModule } from '../../lead_time/lead-time.module.js';
import { LeadTimeG12Service } from './leadtime-g12.service.js';
import { ActualizadorG12Service } from './actualizador-g12.service.js';
import { CuadrosG12Service } from './cuadros-g12.service.js';
import { ConfiguracionG12Service } from './configuracion-g12.service.js';
import { EjecutorG12Service } from './ejecutor-g12.service.js';
import { G12Controller } from './g12.controller.js';
import { HistorialG12Service } from './historial-g12.service.js';
import { IdsG12Service } from './ids-g12.service.js';
import { SolicitudesG12Service } from './solicitudes-g12.service.js';
import { MonitoreoG12Service } from './monitoreo-g12.service.js';
import { OracleG12Service } from './oracle-g12.service.js';
import { ReporteG12Service } from './reporte-g12.service.js';

/**
 * El reporte G12: la plantilla del Excel "REPORTE - G12 - PE" en la
 * plataforma. Su configuración es suya —no pasa por los atajos—; de los demás
 * módulos usa el simulador y la consulta de capacidad, que ya resuelven códigos
 * y nombres.
 */
@Module({
  imports: [
    AuthModule,
    RipleyModule,
    ReportesComunModule,
    SimulacionModule,
    AgenteModule,
    PickingModule,
    RecepcionModule,
    DespachoModule,
    // El apartado Lead Time compara las simulaciones con las matrices y mallas de un grupo
    LeadTimeModule,
  ],
  controllers: [G12Controller],
  providers: [
    ReporteG12Service,
    ConfiguracionG12Service,
    EjecutorG12Service,
    CuadrosG12Service,
    HistorialG12Service,
    ActualizadorG12Service,
    OracleG12Service,
    MonitoreoG12Service,
    IdsG12Service,
    SolicitudesG12Service,
    LeadTimeG12Service,
  ],
})
export class G12Module {}
