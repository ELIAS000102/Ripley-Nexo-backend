import { BadRequestException, Injectable } from '@nestjs/common';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { aFoto, ActualizadorMapaRutasService, type Leido } from './actualizador-mapa-rutas.service.js';
import { conIds, IdsMapaRutasService } from './ids-mapa-rutas.service.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import type { EventoConsultaMapa, OplMapa, RutaFoto } from './interfaces/mapa-rutas.interface.js';

/**
 * «Rutas por OPL»: lo que cada persona busca lo lee para ella sola, sin tocar la
 * foto compartida ni el turno del país. Así dos personas pueden buscar dos OPL a la
 * vez sin estorbarse, y nadie más ve la búsqueda de otra. Lo único compartido (y
 * en vivo) sigue siendo «Actualizar rutas» de las rutas guardadas.
 *
 * Lee todas las zonas del OPL (configurado o no), sus distritos, el servicio de
 * cada ruta y dónde cae cada distrito, y lo va contando: una zona por evento y,
 * al final, el resultado. Si quien pidió se va, deja de leer.
 */
@Injectable()
export class ConsultaMapaRutasService {
  constructor(
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly actualizador: ActualizadorMapaRutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly rutas: RutasService,
    private readonly ids: IdsMapaRutasService,
  ) {}

  async *consultar(pais: string, code: string, seFue: () => boolean): AsyncGenerator<EventoConsultaMapa> {
    code = code.trim();
    const configurado = (await this.configuracion.opls(pais)).find((o) => o.code === code);
    const base: OplMapa = configurado ?? { code, nombre: code, id: null, zonas: [], elegidas: null, color: null };
    yield { tipo: 'avance', hechas: 0, total: 0, actual: 'Leyendo sus zonas' };

    // Uno del mapa ya tiene sus zonas guardadas; los demás se buscan
    let opl = base;
    if (!base.idsEn)
      try {
        opl = conIds(base, await this.ids.buscar(pais, base));
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    const zonas = opl.zonas;
    const total = zonas.length;
    yield { tipo: 'avance', hechas: 0, total, actual: zonas[0]?.nombre ?? opl.nombre };

    // De dos en dos, contando cada zona según termina
    const fallidas: string[] = [];
    const rutas: RutaFoto[] = [];
    let hechas = 0;
    for (let i = 0; i < zonas.length && !seFue(); i += 2) {
      const tanda = zonas.slice(i, i + 2);
      const leidas = await enParalelo(tanda, 2, async (z) => {
        try {
          return (await this.rutas.listarRutas([z.mainZone], pais)).rutas.map((r) => aFoto(code, r));
        } catch {
          fallidas.push(z.mainZone);
          return [];
        }
      });
      rutas.push(...leidas.flat());
      hechas += tanda.length;
      yield { tipo: 'avance', hechas, total, actual: zonas[i + 2]?.nombre ?? 'Uniendo las rutas con sus servicios y lugares' };
    }
    if (seFue()) return;

    const avisos: string[] = [];
    const error = fallidas.length
      ? `${fallidas.length} de ${total} ${total === 1 ? 'zona falló' : 'zonas fallaron'}.`
      : null;
    const leido: Leido = { opl, zonas, rutas, fallidas, error };
    await this.actualizador.ponerServicios(pais, [leido], avisos);
    const lugares = await this.actualizador.lugares(pais, rutas, await this.datos.leerFoto(pais), avisos);
    if (error) avisos.unshift(`${code} ${opl.nombre}: ${error}`);

    yield {
      tipo: 'resultado',
      opl: {
        code,
        nombre: opl.nombre,
        color: configurado?.color ?? null,
        zonas,
        leidoEn: new Date().toISOString(),
        error,
        buscado: !configurado,
      },
      lugares,
      rutas,
      avisos,
    };
  }
}
