import { Module } from '@nestjs/common';
import { RutasModule } from '../configuracion/rutas/rutas.module.js';
import { OplMasivoModule } from '../configuracion/tipo-servicio/opl-masivo/opl-masivo.module.js';
import { ReportesComunModule } from '../reportes/comun/reportes-comun.module.js';
import { RipleyModule } from '../ripley/ripley.module.js';
import { ActualizadorMapaRutasService } from './actualizador-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { ConsultaMapaRutasService } from './consulta-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import { EdicionMapaRutasService } from './edicion-mapa-rutas.service.js';
import { ExcelMapaRutasService } from './excel-mapa-rutas.service.js';
import { IdsMapaRutasService } from './ids-mapa-rutas.service.js';
import { LecturasMapaRutasService } from './lecturas-mapa-rutas.service.js';
import { MapaRutasController } from './mapa-rutas.controller.js';
import { RefrescoIdsMapaRutasService } from './refresco-ids-mapa-rutas.service.js';

/** Las rutas de despacho en el mapa: configuración por grupos, foto, su actualización a mano y la lectura de cada persona. */
@Module({
  imports: [RipleyModule, RutasModule, OplMasivoModule, ReportesComunModule],
  controllers: [MapaRutasController],
  providers: [
    LecturasMapaRutasService,
    DatosMapaRutasService,
    IdsMapaRutasService,
    ConfiguracionMapaRutasService,
    ActualizadorMapaRutasService,
    ConsultaMapaRutasService,
    RefrescoIdsMapaRutasService,
    ExcelMapaRutasService,
    EdicionMapaRutasService,
  ],
  exports: [ActualizadorMapaRutasService],
})
export class MapaRutasModule {}
