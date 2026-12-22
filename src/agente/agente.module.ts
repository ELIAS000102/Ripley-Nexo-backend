import { Module } from '@nestjs/common';
import { DespachoModule } from '../agendas/despacho/despacho.module.js';
import { PickingModule } from '../agendas/picking/picking.module.js';
import { RecepcionModule } from '../agendas/recepcion/recepcion.module.js';
import { TransferenciaAgendasModule } from '../agendas/transferencia/transferencia-agendas.module.js';
import { OplMasivoModule } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.module.js';
import { OplModule } from '../configuracion/tipo-servicio/opl/opl.module.js';
import { TransfModule } from '../configuracion/transf-suc/transf.module.js';
import { CdsModule } from '../reportes/cds/cds.module.js';
import { SimulacionModule } from '../simulacion/simulacion.module.js';
import { ContextoAgenteService } from './contexto.service.js';
import { AlmacenesAgenteService } from './almacenes.service.js';

import { BusquedaMasivaAgenteService } from './consultas/busqueda-masiva/busqueda-masiva.service.js';
import { CapacidadAgenteService } from './consultas/capacidad/capacidad.service.js';
import { CapacidadTransferenciaAgenteService } from './consultas/capacidad-transferencia/capacidad-transferencia.service.js';
import { ReporteAgenteService } from './consultas/reporte/reporte.service.js';
import { AgendasDeAtajoService } from './edicion/capacidad/agendas-de-atajo.service.js';
import { SimulacionAgenteService } from './consultas/simulacion/simulacion.service.js';
import { TipoServicioAgenteService } from './consultas/tipo-servicio/tipo-servicio.service.js';
import { TransferenciaAgenteService } from './consultas/transferencia/transferencia.service.js';
import { ConsultasConIdsService } from './ids/consultas-con-ids.service.js';
import { IdsRipleyService } from './ids/ids-ripley.service.js';

import { EditarCapacidadAgenteService } from './edicion/capacidad/capacidad.service.js';
import { EditarCdAgenteService } from './edicion/cd/cd.service.js';
import { ReasignarCapacidadAgenteService } from './edicion/reasignar/reasignar.service.js';
import { EditarMasivoAgenteService } from './edicion/masivo/masivo.service.js';
import { EditarTipoServicioAgenteService } from './edicion/tipo-servicio/tipo-servicio.service.js';
import { EditarTransferenciaAgenteService } from './edicion/transferencia/transferencia.service.js';

import { ModoAgenteController } from '../seguridad/agente/modo.controller.js';
import { ModoAgenteService } from '../seguridad/agente/modo.service.js';
import { InterrupcionAgenteController } from '../seguridad/agente/interrupcion.controller.js';
import { InterrupcionAgenteService } from '../seguridad/agente/interrupcion.service.js';

/**
 * Lo que el agente de IA puede consultar y cambiar.
 *
 * - `consultas/` — lee y resume.
 * - `edicion/` — lo que puede cambiar, cada cosa con sus reglas.
 * - `seguridad/agente/` — el modo editor y el botón "Detener".
 *
 * **Las consultas y los cambios no tienen rutas**: los llaman la v3 del agente
 * (`agente-v3/`) y los atajos, en el mismo proceso. Las rutas que había eran las
 * herramientas del flujo de n8n, que se retiró el 2026-12-22. De aquí solo
 * salen al panel el modo editor y "Detener".
 *
 * Importa los módulos de negocio para reutilizar sus services: la lógica de
 * cómo se habla con Ripley vive en un solo sitio, y aquí solo se encadena y se
 * resume.
 */
@Module({
  imports: [
    PickingModule,
    DespachoModule,
    RecepcionModule,
    TransferenciaAgendasModule,
    CdsModule,
    TransfModule,
    OplModule,
    OplMasivoModule,
    SimulacionModule,
  ],
  controllers: [ModoAgenteController, InterrupcionAgenteController],
  providers: [
    ContextoAgenteService,
    AlmacenesAgenteService,

    // Consultas
    CapacidadAgenteService,
    CapacidadTransferenciaAgenteService,
    ReporteAgenteService,
    TransferenciaAgenteService,
    TipoServicioAgenteService,
    BusquedaMasivaAgenteService,
    SimulacionAgenteService,

    // Los ids de Ripley guardados (atajos, consultas y cambios de Silvana)
    IdsRipleyService,
    ConsultasConIdsService,

    // Edición
    EditarCapacidadAgenteService,
    AgendasDeAtajoService,
    EditarCdAgenteService,
    ReasignarCapacidadAgenteService,
    EditarTipoServicioAgenteService,
    EditarMasivoAgenteService,
    EditarTransferenciaAgenteService,

    // Seguridad
    ModoAgenteService,
    InterrupcionAgenteService,
  ],
  /*
   * Los services que ejecutan una operación los usan la v3 y el módulo de
   * atajos: reciben códigos visibles y resuelven la cadena de catálogos por
   * dentro, que es lo que un atajo puede guardar.
   */
  exports: [
    ModoAgenteService,
    InterrupcionAgenteService,

    CapacidadAgenteService,
    CapacidadTransferenciaAgenteService,
    ReporteAgenteService,
    TransferenciaAgenteService,
    TipoServicioAgenteService,
    BusquedaMasivaAgenteService,
    SimulacionAgenteService,

    // Los ids de Ripley guardados (atajos, consultas y cambios de Silvana)
    IdsRipleyService,
    ConsultasConIdsService,

    EditarCapacidadAgenteService,
    EditarTipoServicioAgenteService,
    EditarMasivoAgenteService,
    EditarTransferenciaAgenteService,
    // La v3 los usa para la vista previa de un cambio (siempre en simulacro)
    EditarCdAgenteService,
    ReasignarCapacidadAgenteService,
  ],
})
export class AgenteModule {}
