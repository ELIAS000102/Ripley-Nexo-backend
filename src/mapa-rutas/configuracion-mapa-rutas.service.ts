import { BadRequestException, Injectable } from '@nestjs/common';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { enParalelo } from '../nucleo/lotes.util.js';
import { ConfiguracionReportesService } from '../reportes/comun/configuracion-reportes.service.js';
import { CatalogosRipleyService } from '../ripley/catalogos.service.js';
import { DatosMapaRutasService, ocupado } from './datos-mapa-rutas.service.js';
import type { GuardarConfiguracionMapaRutasDto } from './dto/mapa-rutas.dto.js';
import type { ConfiguracionMapaRutas, GrupoMapa, OplMapa } from './interfaces/mapa-rutas.interface.js';

/** Como mucho, OPL en el mapa de un país (entre todos sus grupos) */
const MAXIMO_OPL = 60;

/**
 * Qué OPL ve el mapa de rutas en cada país, como la configuración del G12 o de
 * los CDs: el mapa nunca recorre el catálogo entero de Ripley, solo estos. Van
 * en **grupos** que se agregan poco a poco; en «OPL por rutas» cada persona elige
 * qué grupos ve, y «Actualizar rutas» puede leer solo unos grupos.
 *
 * Al guardar se resuelven los ids de Ripley de cada OPL nuevo (la oficina y sus
 * zonas) y se guardan con él, para no buscarlos en cada actualización. Un OPL
 * que ya estaba (en cualquier grupo) conserva los suyos.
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
    const grupos = aGrupos(fila.configuracion);
    return {
      pais,
      actualizadoPor: fila.actualizadoPor,
      actualizadoEn: fila.actualizadoEn,
      grupos,
      /** Todos los OPL, en orden, cada uno con su grupo */
      opls: grupos.flatMap((g) => g.opls.map((o) => ({ ...o, grupo: g.id }))),
    };
  }

  async opls(pais: string): Promise<OplMapa[]> {
    return (await this.leer(pais)).opls;
  }

  /** Guarda los grupos del país, enteros. 409 si otra persona guardó después o mientras se actualiza */
  async guardar(pais: string, dto: GuardarConfiguracionMapaRutasDto, usuario: UsuarioAutenticado) {
    const enCurso = await this.datos.enCurso(pais);
    if (enCurso) throw ocupado(enCurso);

    const codigos = dto.grupos.flatMap((g) => g.opls.map((o) => o.code.trim()));
    const repetidos = codigos.filter((c, i) => codigos.indexOf(c) !== i);
    if (repetidos.length) throw new BadRequestException(`El OPL ${repetidos[0]} está dos veces (cada OPL va en un solo grupo).`);
    if (codigos.length > MAXIMO_OPL) throw new BadRequestException(`Como mucho ${MAXIMO_OPL} OPL en el mapa.`);
    const nombres = dto.grupos.map((g) => g.nombre.trim().toLocaleLowerCase('es'));
    const nombreRepetido = dto.grupos.find((_g, i) => nombres.indexOf(nombres[i]) !== i);
    if (nombreRepetido) throw new BadRequestException(`Hay dos grupos «${nombreRepetido.nombre.trim()}».`);

    const anterior = await this.leer(pais);
    const previos = new Map(anterior.opls.map((o) => [o.code, o]));
    const errores: string[] = [];

    const resolver = async (o: GuardarConfiguracionMapaRutasDto['grupos'][number]['opls'][number]): Promise<OplMapa | null> => {
      const code = o.code.trim();
      let base: OplMapa | undefined = previos.get(code);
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
      const { grupo: _grupo, ...sinGrupo } = base;
      return { ...sinGrupo, elegidas, color: o.color ?? null };
    };

    const usados = new Set<string>();
    const grupos: GrupoMapa[] = [];
    for (const g of dto.grupos) {
      const opls = await enParalelo(g.opls, 2, resolver);
      grupos.push({ id: idDeGrupo(g.id, g.nombre, usados), nombre: g.nombre.trim(), opls: opls.filter((o): o is OplMapa => !!o) });
    }
    if (errores.length) throw new BadRequestException(errores.join(' '));

    const configuracion: ConfiguracionMapaRutas = { grupos };
    const actualizadoEn = await this.configuraciones.guardar('mapa_rutas', pais, configuracion, usuario, {
      esperado: dto.forzar ? undefined : dto.version,
    });

    const resumen = (lista: GrupoMapa[]) =>
      lista.map((g) => ({ grupo: g.nombre, opls: g.opls.map((o) => `${o.code}${o.elegidas ? ` (${o.elegidas.length} zonas)` : ''}`) }));
    this.auditoria.registrarCambio(anterior.grupos.length ? { pais, grupos: resumen(anterior.grupos) } : null, {
      pais,
      grupos: resumen(grupos),
    });

    return { pais, actualizadoEn, grupos, opls: grupos.flatMap((g) => g.opls.map((o) => ({ ...o, grupo: g.id }))) };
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

/** Los grupos guardados; lo de antes de los grupos (`opls` suelto) es un solo grupo */
function aGrupos(c: ConfiguracionMapaRutas | null | undefined): GrupoMapa[] {
  if (Array.isArray(c?.grupos))
    return c.grupos.map((g, i) => ({
      id: String(g.id ?? `grupo-${i + 1}`),
      nombre: String(g.nombre ?? `Grupo ${i + 1}`).trim(),
      opls: (Array.isArray(g.opls) ? g.opls : []).map(completo),
    }));
  const sueltos = Array.isArray(c?.opls) ? c.opls.map(completo) : [];
  return sueltos.length ? [{ id: 'general', nombre: 'General', opls: sueltos }] : [];
}

/** El id de un grupo: el que trae, o uno nuevo a partir de su nombre; nunca repetido */
function idDeGrupo(id: string | undefined, nombre: string, usados: Set<string>): string {
  const base =
    id ||
    nombre
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) ||
    'grupo';
  let libre = base;
  for (let n = 2; usados.has(libre); n++) libre = `${base}-${n}`;
  usados.add(libre);
  return libre;
}
