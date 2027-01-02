import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { ConfiguracionMapaRutasService } from './configuracion-mapa-rutas.service.js';
import { DatosMapaRutasService, ocupado } from './datos-mapa-rutas.service.js';
import { cambiosDeOpl, conIds, IdsMapaRutasService, SQL_IDS_MAPA } from './ids-mapa-rutas.service.js';
import type { EventoIdsMapa, IdsMapaRutas, OplIds } from './interfaces/ids-mapa-rutas.interface.js';
import type { OplMapa } from './interfaces/mapa-rutas.interface.js';
import { LecturasMapaRutasService } from './lecturas-mapa-rutas.service.js';

/**
 * «Actualizar ids» de la configuración del mapa: vuelve a buscar en Ripley cada
 * OPL por su código, sus zonas y, si son todos, los ids de la consulta de
 * servicios y de las regiones. Las rutas no se leen: eso es «Actualizar rutas».
 *
 * Un OPL que falla conserva los ids que tenía. Si quien lo pidió se va, se guarda
 * lo que dio tiempo a leer.
 */
@Injectable()
export class RefrescoIdsMapaRutasService {
  constructor(
    private readonly configuracion: ConfiguracionMapaRutasService,
    private readonly ids: IdsMapaRutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly lecturas: LecturasMapaRutasService,
    private readonly contexto: ContextoPeticion,
  ) {}

  /** Lo que enseña el apartado de ids de la configuración */
  async resumen(pais: string) {
    const [opls, guardados] = await Promise.all([
      this.configuracion.opls(pais),
      this.ids.leer(pais, ['resumen', 'consulta', 'opls']),
    ]);
    const { resumen, consulta } = guardados;
    return {
      pais,
      actualizado: guardados.actualizado,
      /** Qué SQL falta ejecutar; null si los ids se pueden guardar */
      falta: guardados.hayTabla ? null : SQL_IDS_MAPA,
      rutas: resumen.rutas,
      distritos: resumen.distritos,
      servicios: resumen.servicios,
      consulta: consulta
        ? { metodo: consulta.metodo.code, servicios: consulta.metodo.typeOfServices.length, origenes: consulta.origenes.length }
        : null,
      opls: opls.map((o) => ({
        code: o.code,
        nombre: o.nombre,
        id: o.id,
        zonas: o.zonas.length,
        rutas: resumen.porOpl[o.code] ?? 0,
        leidoEn: guardados.opls[o.code]?.leidoEn ?? null,
      })),
    };
  }

  /** Los OPL cuyos ids se van a buscar (uno o todos), o por qué no se puede ahora */
  async preparar(pais: string, code?: string): Promise<OplMapa[]> {
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso) throw ocupado(enCurso);
    const { hayTabla } = await this.ids.leer(pais, []);
    if (!hayTabla) throw new ServiceUnavailableException(SQL_IDS_MAPA);
    const todos = await this.configuracion.opls(pais);
    if (!todos.length) throw new BadRequestException('Todavía no hay OPL guardados en el mapa.');
    if (!code) return todos;
    const opl = todos.find((o) => o.code === code.trim());
    if (!opl) throw new BadRequestException(`El OPL ${code} no está en la configuración guardada del mapa.`);
    return [opl];
  }

  async *actualizar(
    pais: string,
    opls: OplMapa[],
    conCatalogos: boolean,
    usuarioEmail: string | null,
    seFue: () => boolean,
  ): AsyncGenerator<EventoIdsMapa> {
    const total = opls.length + (conCatalogos ? 2 : 0);
    const leidos: Record<string, OplIds> = {};
    const cambios: string[] = [];
    const errores: string[] = [];
    yield { tipo: 'avance', hechas: 0, total, actual: opls[0].nombre };

    for (let i = 0; i < opls.length && !seFue(); i += 2) {
      const tanda = opls.slice(i, i + 2);
      await enParalelo(tanda, 2, async (o) => {
        try {
          // Por su código y no por el id guardado: pudo cambiar
          const ids = await this.ids.buscar(pais, { ...o, id: null });
          leidos[o.code] = ids;
          const cambio = cambiosDeOpl(o, conIds(o, ids));
          if (cambio) cambios.push(cambio);
        } catch (e) {
          errores.push(`${o.code} ${o.nombre}: ${(e as Error).message}`);
        }
      });
      const hechas = i + tanda.length;
      yield { tipo: 'avance', hechas, total, actual: opls[hechas]?.nombre ?? 'Guardando' };
    }

    // Ni uno: no es un OPL, es que Ripley no contesta (sin token, caído…)
    if (errores.length && !Object.keys(leidos).length) throw new Error(errores[0]);

    const otros: Partial<IdsMapaRutas> = {};
    if (conCatalogos && !seFue()) {
      yield { tipo: 'avance', hechas: opls.length, total, actual: 'Ids de los tipos de servicio' };
      try {
        otros.consulta = await this.lecturas.referenciasServicios(pais);
      } catch (e) {
        errores.push(`Tipos de servicio: ${(e as Error).message}`);
      }
      yield { tipo: 'avance', hechas: opls.length + 1, total, actual: 'Ids de regiones y distritos' };
      const foto = seFue() ? null : await this.datos.leerFoto(pais);
      if (foto)
        try {
          const deLaFoto = (await this.lecturas.geografiaGuardada(pais, true)).filter((d) => foto.lugares[d.id]);
          otros.lugares = Object.fromEntries(
            deLaFoto.map((d) => [d.id, { region: d.regionId, provincia: d.provinciaId, codigo: d.codigo }]),
          );
        } catch (e) {
          errores.push(`Regiones: ${(e as Error).message}`);
        }
    }

    const { opls: guardados } = await this.ids.leer(pais, ['opls']);
    await this.ids.guardar(pais, { ...otros, opls: { ...guardados, ...leidos } }, usuarioEmail);
    this.contexto.registrarCambio(null, { pais, opls: Object.keys(leidos), cambios });
    yield { tipo: 'resultado', opls: Object.keys(leidos).length, cambios, errores };
  }
}
