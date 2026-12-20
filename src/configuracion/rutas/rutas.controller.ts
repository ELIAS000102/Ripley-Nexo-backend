import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { Auditar } from '../../auditoria/decorators/auditar.decorator.js';
import { BuscarDto, PaisDto } from '../../nucleo/dto/pais.dto.js';
import { ListarZonasDto } from '../tipo-servicio/opl/dto/buscar-opl.dto.js';
import { GuardarRutasDto, ListarRutasDto } from './dto/rutas.dto.js';
import { RutasService } from './rutas.service.js';

/** Rutas de despacho de un OPL: catálogos → OPL → zona(s) → distritos, y guardar los de una zona. */
@Controller('configuracion/rutas')
export class RutasController {
  constructor(private readonly rutas: RutasService) {}

  /** GET .../catalogos?pais=PE — tamaños de bulto y formatos de última milla */
  @Get('catalogos')
  async catalogos(@Query() query: PaisDto) {
    return this.rutas.listarCatalogos(query.pais);
  }

  /** GET .../buscar?q=1130&pais=PE — solo OPL */
  @Get('buscar')
  async buscar(@Query() query: BuscarDto) {
    return this.rutas.buscarOpl(query.q, query.pais);
  }

  /** GET .../zonas?courier=...&pais=PE */
  @Get('zonas')
  async zonas(@Query() query: ListarZonasDto) {
    return this.rutas.listarZonas(query.courier, query.pais);
  }

  /** GET .../?zonas=a,b&pais=PE — una fila por distrito de cada zona */
  @Get()
  async listar(@Query() query: ListarRutasDto) {
    return this.rutas.listarRutas(query.zonas, query.pais);
  }

  /** PUT .../ — los cambios de una zona; devuelve la zona releída */
  @Auditar('rutas.guardar')
  @Put()
  async guardar(@Body() body: GuardarRutasDto) {
    return this.rutas.guardarRutas(body);
  }
}
