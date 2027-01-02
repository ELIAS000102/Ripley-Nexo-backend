import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { GuardarRutasDto } from '../configuracion/rutas/dto/rutas.dto.js';
import type { RutaDistrito } from '../configuracion/rutas/interfaces/rutas.interface.js';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { ActualizadorMapaRutasService } from './actualizador-mapa-rutas.service.js';

/**
 * Editar rutas desde el mapa: se guardan en Ripley como en «Configuración ›
 * Rutas» (la zona entera, releída justo antes) y, con la zona ya releída, se
 * ponen al día las rutas guardadas del mapa, para que todos vean lo nuevo sin
 * «Actualizar rutas». Un OPL que no está en la configuración solo cambia en Ripley.
 */
@Injectable()
export class EdicionMapaRutasService {
  private readonly logger = new Logger(EdicionMapaRutasService.name);

  constructor(
    private readonly rutas: RutasService,
    private readonly actualizador: ActualizadorMapaRutasService,
  ) {}

  /** Los cambios de una zona. Devuelve la zona releída; 409 (motivo 'ruta') si en Ripley ya no estaba como la veía el panel */
  async guardar(dto: GuardarRutasDto, usuarioEmail: string | null) {
    const pais = dto.pais ?? 'PE';
    try {
      const guardado = await this.rutas.guardarRutas(dto);
      await this.alMapa(pais, dto.mainZone, guardado.rutas, usuarioEmail);
      return guardado;
    } catch (e) {
      // Lo que se acaba de saber de la zona también le sirve al mapa
      const datos = e instanceof ConflictException ? (e.getResponse() as { rutas?: RutaDistrito[] }) : null;
      if (datos?.rutas) await this.alMapa(pais, dto.mainZone, datos.rutas, usuarioEmail);
      throw e;
    }
  }

  /** En Ripley ya está guardado: si falla el mapa, se anota y queda para la próxima actualización */
  private async alMapa(pais: string, mainZone: string, rutas: RutaDistrito[], usuarioEmail: string | null) {
    await this.actualizador
      .retocar(pais, mainZone, rutas, usuarioEmail)
      .catch((e: Error) => this.logger.warn(`Zona ${mainZone} en el mapa de ${pais}: ${e.message}`));
  }
}
