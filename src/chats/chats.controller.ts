import { Body, Controller, Delete, Get, Param, PayloadTooLargeException, Post, Put } from '@nestjs/common';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { ChatsService } from './chats.service.js';
import { AgregarMensajeDto, CrearChatDto, ReemplazarMensajeDto, RenombrarChatDto } from './dto/chats.dto.js';

/**
 * Conversaciones con el agente.
 *
 * Todas las rutas trabajan sobre los chats del usuario de la sesión: el id de
 * usuario nunca viaja en la URL, se toma del token. Así no hay forma de pedir
 * los chats de otro, ni por error ni a propósito.
 */
@Controller('chats')
export class ChatsController {
  constructor(private readonly chats: ChatsService) {}

  /** GET /chats — los míos, el más reciente primero */
  @Get()
  async listar(@Usuario() usuario: UsuarioAutenticado) {
    return this.chats.listar(usuario.id);
  }

  /** POST /chats — abre una conversación nueva */
  @Post()
  async crear(@Usuario() usuario: UsuarioAutenticado, @Body() body: CrearChatDto) {
    return this.chats.crear(usuario.id, body.titulo);
  }

  /** GET /chats/:id/mensajes — el historial de una conversación */
  @Get(':id/mensajes')
  async mensajes(@Usuario() usuario: UsuarioAutenticado, @Param('id') id: string) {
    return this.chats.mensajes(usuario.id, id);
  }

  /**
   * POST /chats/:id/mensajes — guarda un turno.
   *
   * Lo llama el panel dos veces por intercambio: la pregunta al enviarla y la
   * respuesta al recibirla del agente.
   */
  @Post(':id/mensajes')
  async agregar(@Usuario() usuario: UsuarioAutenticado, @Param('id') id: string, @Body() body: AgregarMensajeDto) {
    return this.chats.agregarMensaje(usuario.id, id, body.rol, body.texto, this.datosAcotados(body.datos));
  }

  /**
   * PUT /chats/:id/mensajes/:mensajeId — cambia el texto de una respuesta.
   *
   * Es el botón "Reintentar" del chat: la respuesta nueva ocupa el sitio de la
   * que falló —un token caducado, el modo consultor, un modelo saturado— en vez
   * de quedar las dos. Solo vale para respuestas del agente: lo que escribió
   * la persona no se reescribe.
   */
  @Put(':id/mensajes/:mensajeId')
  async reemplazar(
    @Usuario() usuario: UsuarioAutenticado,
    @Param('id') id: string,
    @Param('mensajeId') mensajeId: string,
    @Body() body: ReemplazarMensajeDto,
  ) {
    return this.chats.reemplazarMensaje(usuario.id, id, mensajeId, body.texto, this.datosAcotados(body.datos));
  }

  /** PUT /chats/:id — cambia el título */
  @Put(':id')
  async renombrar(@Usuario() usuario: UsuarioAutenticado, @Param('id') id: string, @Body() body: RenombrarChatDto) {
    return this.chats.renombrar(usuario.id, id, body.titulo);
  }

  /**
   * DELETE /chats/:id — borra la conversación y sus mensajes.
   *
   * No se audita: el registro de uso guarda lo que cambia en Ripley, y esto es
   * un dato del propio usuario sobre sí mismo.
   */
  @Delete(':id')
  async eliminar(@Usuario() usuario: UsuarioAutenticado, @Param('id') id: string) {
    return this.chats.eliminar(usuario.id, id);
  }

  /**
   * Los datos de una respuesta de la v3, con tope: tablas de un atajo grande caben
   * de sobra en 2 MB; más que eso es un error del cliente, no una respuesta.
   */
  private datosAcotados(datos?: Record<string, unknown>) {
    if (!datos) return undefined;
    if (JSON.stringify(datos).length > MAXIMO_DATOS) {
      throw new PayloadTooLargeException('Los datos de esta respuesta son demasiado grandes para guardarlos');
    }
    return datos;
  }
}

const MAXIMO_DATOS = 2_000_000;
