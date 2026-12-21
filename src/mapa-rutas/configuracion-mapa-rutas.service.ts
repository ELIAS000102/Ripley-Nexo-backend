import { BadRequestException, Injectable } from '@nestjs/common';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { ConfiguracionReportesService } from '../reportes/comun/configuracion-reportes.service.js';
import { CatalogosRipleyService } from '../ripley/catalogos.service.js';
import { DatosMapaRutasService, ocupado } from './datos-mapa-rutas.service.js';
import type { GuardarConfiguracionMapaRutasDto } from './dto/mapa-rutas.dto.js';
import type { ConfiguracionMapaRutas, OplMapa } from './interfaces/mapa-rutas.interface.js';

/**
 * Qué OPL ve el mapa de rutas en cada país, como la configuración del G12 o de
 * los CDs: el mapa nunca recorre el catálogo entero de Ripley, solo estos.
 *
 * Al guardar se resuelven los ids de Ripley de cada OPL nuevo (la oficina y sus
 * zonas) y se guardan con él, para no buscarlos en cada actualización. Un OPL
 * que ya estaba conserva los suyos.
 */
@Injectable()
export class ConfiguracionMapaRutasService {
  constructor(
    private readonly configuraciones: ConfiguracionReportesService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly rutas: RutasService,
    private readonly datos: DatosMapaRutasService,
    private readonly auditoria: ContextoPeticion,
  ) {}

  async leer(pais: string) {
    const fila = await this.configuraciones.leer<ConfiguracionMapaRutas>('mapa_rutas', pais);
    return {
      pais,
      actualizadoPor: fila.actualizadoPor,
      actualizadoEn: fila.actualizadoEn,
      opls: (fila.configuracion?.opls ?? []).map(completo),
    };
  }

  async opls(pais: string): Promise<OplMapa[]> {
    return (await this.leer(pais)).opls;
  }

  /** Guarda los OPL del país, enteros. 409 si otra persona guardó después o mientras se actualiza */
  async guardar(pais: string, dto: GuardarConfiguracionMapaRutasDto, usuario: UsuarioAutenticado) {
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso) throw ocupado(enCurso);

    const codigos = dto.opls.map((o) => o.code.trim());
    const repetidos = codigos.filter((c, i) => codigos.indexOf(c) !== i);
    if (repetidos.length) throw new BadRequestException(`El OPL ${repetidos[0]} está dos veces.`);

    const anterior = await this.leer(pais);
    const previos = new Map(anterior.opls.map((o) => [o.code, o]));
    const errores: string[] = [];

    const opls = await enParalelo(dto.opls, 2, async (o): Promise<OplMapa | null> => {
      const code = o.code.trim();
      let base = previos.get(code);
      if (!base?.id) {
        const oficina = await this.catalogos.oficinaExacta(code, pais, 'opl');
        if (!oficina) {
          errores.push(`No hay un OPL con código ${code} en Ripley ${pais}.`);
          return null;
        }
        const zonas = await this.rutas.listarZonas(oficina.id, pais);
        base = { code, nombre: oficina.name ?? code, id: oficina.id, zonas, elegidas: null, color: null };
      }
      const elegidas = o.zonas?.length ? [...new Set(o.zonas)] : null;
      const ajenas = (elegidas ?? []).filter((z) => !base.zonas.some((x) => x.mainZone === z));
      if (ajenas.length) errores.push(`${code}: ${ajenas.length === 1 ? 'una zona no es' : 'hay zonas que no son'} del OPL.`);
      return { ...base, elegidas, color: o.color ?? null };
    });
    if (errores.length) throw new BadRequestException(errores.join(' '));

    const configuracion: ConfiguracionMapaRutas = { opls: opls.filter((o): o is OplMapa => !!o) };
    const actualizadoEn = await this.configuraciones.guardar('mapa_rutas', pais, configuracion, usuario, {
      esperado: dto.forzar ? undefined : dto.version,
    });

    const resumen = (lista: OplMapa[]) =>
      lista.map((o) => `${o.code}${o.elegidas ? ` (${o.elegidas.length} zonas)` : ''}`);
    this.auditoria.registrarCambio(anterior.opls.length ? { pais, opls: resumen(anterior.opls) } : null, {
      pais,
      opls: resumen(configuracion.opls),
    });

    return { pais, actualizadoEn, opls: configuracion.opls };
  }

  /**
   * Las zonas al día de un OPL ya configurado, para la actualización: Ripley pudo
   * sumar o quitar zonas desde que se guardó. Van a la foto; la configuración no
   * se toca (cambiaría su versión mientras alguien la edita).
   */
  async refrescarZonas(pais: string, opl: OplMapa): Promise<OplMapa> {
    let id = opl.id;
    let nombre = opl.nombre;
    if (!id) {
      const oficina = await this.catalogos.oficinaExacta(opl.code, pais, 'opl');
      if (!oficina) throw new Error(`No hay un OPL con código ${opl.code} en Ripley ${pais}.`);
      id = oficina.id;
      nombre = oficina.name ?? nombre;
    }
    const zonas = await this.rutas.listarZonas(id, pais);
    return { ...opl, id, nombre, zonas };
  }
}

/** Un OPL con todos sus campos: lo guardado antes de un campo nuevo no lo trae */
function completo(o: Partial<OplMapa> & { code: string }): OplMapa {
  return {
    code: String(o.code).trim(),
    nombre: String(o.nombre ?? o.code).trim(),
    id: o.id ?? null,
    zonas: Array.isArray(o.zonas) ? o.zonas : [],
    elegidas: Array.isArray(o.elegidas) && o.elegidas.length ? o.elegidas : null,
    color: o.color ?? null,
  };
}
