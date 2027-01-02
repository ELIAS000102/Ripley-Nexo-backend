import { BadRequestException, Injectable } from '@nestjs/common';
import { enParalelo } from '../nucleo/lotes.util.js';
import { hoyEnPais } from '../nucleo/fechas.js';
import { plano, soloPalabras } from '../nucleo/texto.js';
import { configuracionMapaAXlsx, xlsxAConfiguracionMapa, zonasElegidas } from './configuracion-mapa-rutas-xlsx.js';
import { ConfiguracionMapaRutasService, MAXIMO_OPL } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService } from './datos-mapa-rutas.service.js';
import type { ExportarConfiguracionMapaRutasDto, ExportarRutasLugarDto } from './dto/mapa-rutas.dto.js';
import { conIds, IdsMapaRutasService, OplDesconocido } from './ids-mapa-rutas.service.js';
import type { GrupoMapa, OplMapa } from './interfaces/mapa-rutas.interface.js';
import { rutasDeLugarAXlsx, type OplDeRutas } from './rutas-mapa-xlsx.js';

/**
 * Los Excel del mapa: la configuración, que sale con todos los ids guardados y vuelve
 * al editor sin guardarse, y las rutas que llegan a un lugar.
 */
@Injectable()
export class ExcelMapaRutasService {
  constructor(
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly ids: IdsMapaRutasService,
    private readonly datos: DatosMapaRutasService,
  ) {}

  /** La del editor (puede tener cambios sin guardar), con los ids y las rutas de la última actualización */
  async exportar(pais: string, { grupos }: ExportarConfiguracionMapaRutasDto): Promise<Buffer> {
    const [ids, foto] = await Promise.all([
      this.ids.leer(pais, ['opls', 'consulta', 'lugares', 'rutas', 'resumen']),
      this.datos.leerFoto(pais),
    ]);
    const completos: GrupoMapa[] = grupos.map((g, i) => ({
      id: g.id ?? `grupo-${i + 1}`,
      nombre: g.nombre.trim(),
      opls: g.opls.map((o) => ({
        code: o.code,
        nombre: o.nombre ?? o.code,
        id: o.id ?? null,
        zonas: o.zonas ?? [],
        elegidas: o.elegidas?.length ? o.elegidas : null,
        color: o.color ?? null,
      })),
    }));
    return configuracionMapaAXlsx(completos, pais, ids, foto);
  }

  /**
   * Las rutas guardadas que llegan a un lugar del mapa, con sus ids. Qué distritos son y
   * qué OPL se ven lo dice el panel: el mapa (con Lima y el Callao juntos) es suyo.
   */
  async exportarLugar(pais: string, { tipo, nombre, distritos, opls }: ExportarRutasLugarDto) {
    const [ids, foto, { grupos }] = await Promise.all([
      this.ids.leer(pais, ['lugares', 'rutas']),
      this.datos.leerFoto(pais),
      this.configuracion.leer(pais),
    ]);
    const enLugar = new Set(distritos);
    const pedidos = new Set(opls);
    const rutas = (foto?.rutas ?? []).filter((r) => enLugar.has(r.distrito) && pedidos.has(r.opl));
    if (!foto || !rutas.length)
      throw new BadRequestException(`No hay rutas guardadas que lleguen a ${nombre}: recarga la página y vuelve a intentarlo.`);
    const configurados: OplDeRutas[] = grupos.flatMap((g) => g.opls.map((o) => ({ ...o, nombreGrupo: g.nombre })));
    // Uno que salió de la configuración sigue en la foto hasta la próxima actualización
    const sueltos = foto.opls
      .filter((o) => !configurados.some((c) => c.code === o.code))
      .map((o) => ({ code: o.code, nombre: o.nombre, id: null, zonas: o.zonas, nombreGrupo: '' }));
    return {
      archivo: `rutas-${tipo}-${soloPalabras(nombre).replaceAll(' ', '-')}-${pais}-${hoyEnPais(pais)}.xlsx`,
      contenido: await rutasDeLugarAXlsx(pais, { opls: [...configurados, ...sueltos], rutas, foto, ids }),
    };
  }

  /**
   * Un Excel exportado, leído y comprobado: { grupos, errores } para el editor. Los
   * OPL que ya están en el mapa salen con los ids guardados; los demás se buscan en
   * Ripley por su código.
   */
  async importar(pais: string, contenido: Buffer): Promise<{ grupos: GrupoMapa[]; errores: string[] }> {
    const { grupos: leidos, errores } = await xlsxAConfiguracionMapa(contenido);
    const codigos = leidos.flatMap((g) => g.opls.map((o) => o.code));
    if (codigos.length > MAXIMO_OPL) {
      errores.push(`Trae ${codigos.length} OPL: en el mapa caben ${MAXIMO_OPL} por país.`);
      return { grupos: [], errores };
    }
    const actual = await this.configuracion.leer(pais);
    const conocidos = new Map(actual.opls.map((o) => [o.code, o]));
    const nuevos = new Map<string, OplMapa>();
    await enParalelo(
      codigos.filter((c) => !conocidos.get(c)?.id),
      2,
      async (code) => {
        const nuevo: OplMapa = { code, nombre: code, id: null, zonas: [], elegidas: null, color: null };
        try {
          nuevos.set(code, conIds(nuevo, await this.ids.buscar(pais, nuevo)));
        } catch (e) {
          if (!(e instanceof OplDesconocido)) throw e;
          errores.push(e.message);
        }
      },
    );
    const grupos = leidos.map((g) => ({
      // El mismo grupo conserva su id: con él recuerda cada persona cuáles ve. Vacío, es nuevo
      id: actual.grupos.find((x) => plano(x.nombre) === plano(g.nombre))?.id ?? '',
      nombre: g.nombre,
      opls: g.opls.flatMap((leido) => {
        const base = nuevos.get(leido.code) ?? conocidos.get(leido.code);
        if (!base) return [];
        const { code, nombre, id, zonas } = base;
        return [{ code, nombre, id, zonas, elegidas: zonasElegidas(base, leido.zonas, errores), color: leido.color }];
      }),
    }));
    return { grupos, errores: errores.slice(0, 50) };
  }
}
