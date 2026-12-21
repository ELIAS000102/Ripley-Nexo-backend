import { Controller, Get, Query } from '@nestjs/common';
import { DiagnosticoMapaRutasService } from './diagnostico-mapa-rutas.service.js';
import { DiagnosticoMapaRutasDto } from './dto/diagnostico.dto.js';

/** Las rutas de despacho en el mapa (`docs/plan-mapa-rutas.md`). Por ahora, la fase 0. */
@Controller('mapa-rutas')
export class MapaRutasController {
  constructor(private readonly diagnostico: DiagnosticoMapaRutasService) {}

  /**
   * GET /mapa-rutas/diagnostico?pais=PE&opl=1130&metodos=DP — solo lee.
   * La geografía de Ripley aplanada y, con un OPL, el cruce de sus rutas con
   * sus servicios. Tarda: lee el árbol de cada región.
   */
  @Get('diagnostico')
  async diagnosticar(@Query() query: DiagnosticoMapaRutasDto) {
    return this.diagnostico.diagnosticar(query.pais, query.opl, query.metodos?.length ? query.metodos : undefined);
  }
}
