import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Auditar } from '../auditoria/decorators/auditar.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import { EditarTareaDto, FiltroTareasDto, MoverTareaDto, TareaDto } from './dto/tareas.dto.js';
import { TareasService } from './tareas.service.js';

/**
 * Tablero de tareas del equipo. Cualquier usuario con sesión ve el tablero
 * entero y puede crear, editar, mover y borrar tareas; cada cambio queda en el
 * registro de uso con su acción.
 */
@Controller('tareas')
export class TareasController {
  constructor(private readonly tareas: TareasService) {}

  /** GET /tareas[?responsable=<id>|sin] → las columnas con sus tareas, el equipo y el resumen */
  @Get()
  async tablero(@Query() query: FiltroTareasDto) {
    return this.tareas.tablero(query);
  }

  /** GET /tareas/equipo → los usuarios que pueden ser responsables */
  @Get('equipo')
  async equipo() {
    return this.tareas.equipo();
  }

  /** GET /tareas/:id */
  @Get(':id')
  async detalle(@Param('id', ParseUUIDPipe) id: string) {
    return this.tareas.detalle(id);
  }

  /** POST /tareas  { titulo, descripcion?, estado?, prioridad?, responsableId?, fechaLimite? } */
  @Auditar('tareas.crear')
  @Post()
  async crear(@Body() body: TareaDto, @Usuario() usuario: UsuarioAutenticado) {
    return this.tareas.crear(body, usuario);
  }

  /** PUT /tareas/:id  { titulo?, descripcion?, prioridad?, responsableId?, fechaLimite? } */
  @Auditar('tareas.editar')
  @Put(':id')
  async actualizar(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EditarTareaDto,
    @Usuario() usuario: UsuarioAutenticado,
  ) {
    return this.tareas.actualizar(id, body, usuario);
  }

  /** PUT /tareas/:id/estado  { estado } → la mueve de columna */
  @Auditar('tareas.mover')
  @Put(':id/estado')
  async mover(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: MoverTareaDto,
    @Usuario() usuario: UsuarioAutenticado,
  ) {
    return this.tareas.mover(id, body.estado, usuario);
  }

  /** DELETE /tareas/:id */
  @Auditar('tareas.borrar')
  @Delete(':id')
  async borrar(@Param('id', ParseUUIDPipe) id: string) {
    return this.tareas.borrar(id);
  }
}
