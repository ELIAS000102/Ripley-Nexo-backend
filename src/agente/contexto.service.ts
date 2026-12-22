import { Injectable } from '@nestjs/common';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import type { ContextoAgente } from './interfaces/agente.interface.js';

/**
 * La cabecera común de toda respuesta al agente: el país, que confirma cuál se
 * usó cuando no se indicó ninguno.
 */
@Injectable()
export class ContextoAgenteService {
  /**
   * La cabecera de una consulta cualquiera. No toca la base de datos.
   *
   * Sigue recibiendo el usuario porque quien llama ya lo tiene y mañana puede
   * volver a hacer falta; hoy no se usa para armar la respuesta.
   */
  armar(_usuario: UsuarioAutenticado, pais?: string): ContextoAgente {
    return { pais: (pais ?? 'PE').toUpperCase().trim() };
  }
}
