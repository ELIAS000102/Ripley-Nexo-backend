import { Module } from '@nestjs/common';
import { RutasModule } from '../configuracion/rutas/rutas.module.js';
import { OplMasivoModule } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.module.js';
import { ReportesComunModule } from '../reportes/comun/reportes-comun.module.js';
import { RipleyModule } from '../ripley/ripley.module.js';
import { ActualizadorMapaRutasService } from './actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import { DiagnosticoMapaRutasService } from './diagnostico-mapa-rutas.service.js';
import { MapaRutasController } from './mapa-rutas.controller.js';

/** Las rutas de despacho en el mapa: configuración, foto y su actualización a mano. */
@Module({
  imports: [RipleyModule, RutasModule, OplMasivoModule, ReportesComunModule],
  controllers: [MapaRutasController],
  providers: [
    DiagnosticoMapaRutasService,
    DatosMapaRutasService,
    ConfiguracionMapaRutasService,
    ActualizadorMapaRutasService,
  ],
  exports: [ActualizadorMapaRutasService],
})
export class MapaRutasModule {}
