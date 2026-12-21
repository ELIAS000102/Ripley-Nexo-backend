import { Module } from '@nestjs/common';
import { RutasModule } from '../configuracion/rutas/rutas.module.js';
import { OplMasivoModule } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.module.js';
import { RipleyModule } from '../ripley/ripley.module.js';
import { DiagnosticoMapaRutasService } from './diagnostico-mapa-rutas.service.js';
import { MapaRutasController } from './mapa-rutas.controller.js';

/** Las rutas de despacho en el mapa: por ahora, el diagnóstico de la fase 0. */
@Module({
  imports: [RipleyModule, RutasModule, OplMasivoModule],
  controllers: [MapaRutasController],
  providers: [DiagnosticoMapaRutasService],
})
export class MapaRutasModule {}
