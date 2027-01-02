import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RutasService } from '../configuracion/rutas/rutas.service.js';
import { falloSupabase, faltaEsquema } from '../nucleo/supabase/errores.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { CatalogosRipleyService } from '../ripley/catalogos.service.js';
import type { IdsMapaRutas, OplIds, RutasIds } from './interfaces/ids-mapa-rutas.interface.js';
import type { OplMapa } from './interfaces/mapa-rutas.interface.js';

const TABLA = 'mapa_rutas_ids';
export const SQL_IDS_MAPA =
  'Falta la tabla de los ids del mapa en Supabase: ejecuta docs/sql/supabase/17-mapa-rutas-ids.sql.';

/** El código no es de ningún OPL de Ripley (lo demás que falle al buscarlo sale tal cual) */
export class OplDesconocido extends BadRequestException {}

type Columna = keyof IdsMapaRutas;

const vacio = (): IdsMapaRutas => ({
  opls: {},
  consulta: null,
  lugares: {},
  rutas: { porOpl: {}, servicios: {}, volumenes: {} },
  resumen: { rutas: 0, distritos: 0, servicios: 0, porOpl: {} },
});

/**
 * Los ids de Ripley del mapa (`mapa_rutas_ids`, 17-mapa-rutas-ids.sql). Se
 * guardan al actualizar las rutas y las siguientes lecturas van directas a las
 * zonas, sin volver a buscar el OPL, sus zonas ni los catálogos de servicios.
 * Se releen con «Actualizar ids» o si con los guardados algo no responde.
 *
 * Sin la tabla todo funciona como si no hubiera ninguno guardado.
 */
@Injectable()
export class IdsMapaRutasService {
  private readonly logger = new Logger(IdsMapaRutasService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalogos: CatalogosRipleyService,
    private readonly rutas: RutasService,
  ) {}

  /** Solo las columnas pedidas: `rutas` es grande y casi nadie la necesita */
  async leer<C extends Columna>(
    pais: string,
    columnas: C[],
  ): Promise<Pick<IdsMapaRutas, C> & { hayTabla: boolean; actualizado: string | null }> {
    const { data, error } = await this.supabase.admin
      .from(TABLA)
      .select(['actualizado', ...columnas].join(', '))
      .eq('pais', pais)
      .maybeSingle();
    if (error && !faltaEsquema(error)) falloSupabase(this.logger, error, 'leer los ids del mapa');
    const fila = (data ?? {}) as unknown as Partial<IdsMapaRutas> & { actualizado?: string };
    const base = vacio();
    const leidas = Object.fromEntries(
      columnas.map((c) => [c, c === 'consulta' ? (fila[c] ?? null) : { ...(base[c] as object), ...(fila[c] as object) }]),
    ) as unknown as Pick<IdsMapaRutas, C>;
    return { ...leidas, hayTabla: !error, actualizado: fila.actualizado ?? null };
  }

  /** Guarda las columnas que llegan; las demás quedan como estaban. false si falta la tabla */
  async guardar(pais: string, cambios: Partial<IdsMapaRutas>, usuarioEmail: string | null): Promise<boolean> {
    const { error } = await this.supabase.admin
      .from(TABLA)
      .upsert(
        { pais, ...cambios, actualizado: new Date().toISOString(), usuario_email: usuarioEmail },
        { onConflict: 'pais' },
      );
    if (!error) return true;
    if (faltaEsquema(error)) return false;
    return falloSupabase(this.logger, error, 'guardar los ids del mapa');
  }

  /** Suma (o reemplaza) los ids de unos OPL, sin tocar los de los demás */
  async sumarOpls(pais: string, opls: Record<string, OplIds>, usuarioEmail: string | null): Promise<boolean> {
    if (!Object.keys(opls).length) return true;
    const { opls: guardados } = await this.leer(pais, ['opls']);
    return this.guardar(pais, { opls: { ...guardados, ...opls } }, usuarioEmail);
  }

  /**
   * Los ids de un OPL leídos ahora de Ripley. Si ya se sabe el suyo va directo a
   * sus zonas; si no, o si con él no sale ninguna zona (pudieron rehacer la oficina
   * en Ripley), lo busca por su código.
   */
  async buscar(pais: string, opl: { code: string; nombre: string; id: string | null }): Promise<OplIds> {
    if (opl.id) {
      const zonas = await this.rutas.zonasDeRipley(opl.id, pais);
      if (zonas.length) return aOplIds(opl.id, opl.nombre, zonas);
    }
    const oficina = await this.catalogos.oficinaExacta(opl.code, pais, 'opl');
    if (!oficina) throw new OplDesconocido(`No hay un OPL con código ${opl.code} en Ripley ${pais}.`);
    const zonas = oficina.id === opl.id ? [] : await this.rutas.zonasDeRipley(oficina.id, pais);
    return aOplIds(oficina.id, oficina.name ?? opl.nombre, zonas);
  }
}

const aOplIds = (id: string, nombre: string, zonas: Awaited<ReturnType<RutasService['zonasDeRipley']>>): OplIds => ({
  id,
  nombre,
  zonas: zonas.map((z) => ({ mainZone: z.id, nombre: z.name, mainWizard: z.mainWizard ?? null })),
  leidoEn: new Date().toISOString(),
});

/** El OPL con sus ids guardados. De las zonas elegidas se quitan las que ya no están; si no queda ninguna, se ven todas */
export function conIds(opl: OplMapa, ids: OplIds): OplMapa {
  const zonas = ids.zonas.map(({ mainZone, nombre }) => ({ mainZone, nombre }));
  const elegidas = opl.elegidas?.filter((e) => zonas.some((z) => z.mainZone === e)) ?? [];
  return {
    ...opl,
    id: ids.id,
    nombre: ids.nombre,
    zonas,
    elegidas: elegidas.length ? elegidas : null,
    idsEn: ids.leidoEn,
  };
}

/** Las zonas del OPL que se ven */
export const zonasQueSeVen = (o: OplMapa) =>
  o.elegidas ? o.zonas.filter((z) => o.elegidas!.includes(z.mainZone)) : o.zonas;

/** En qué cambió un OPL al releer sus ids, para contarlo; null si sigue igual */
export function cambiosDeOpl(antes: OplMapa, ahora: OplMapa): string | null {
  const nombres = new Map(antes.zonas.map((z) => [z.mainZone, z.nombre]));
  const nuevas = ahora.zonas.filter((z) => !nombres.has(z.mainZone));
  const quitadas = antes.zonas.filter((z) => !ahora.zonas.some((x) => x.mainZone === z.mainZone));
  const renombradas = ahora.zonas.filter((z) => nombres.has(z.mainZone) && nombres.get(z.mainZone) !== z.nombre);
  const lista = (zonas: { nombre: string }[]) => zonas.map((z) => z.nombre).join(', ');
  const partes = [
    antes.id && antes.id !== ahora.id ? 'cambió su id en Ripley' : '',
    antes.nombre !== ahora.nombre ? `ahora se llama ${ahora.nombre}` : '',
    nuevas.length ? `${nuevas.length === 1 ? 'zona nueva' : 'zonas nuevas'}: ${lista(nuevas)}` : '',
    quitadas.length ? `ya no ${quitadas.length === 1 ? 'tiene la zona' : 'tiene las zonas'} ${lista(quitadas)}` : '',
    renombradas.length ? `${renombradas.length === 1 ? 'zona renombrada' : 'zonas renombradas'}: ${lista(renombradas)}` : '',
    antes.elegidas && !ahora.elegidas ? 'se quedó sin las zonas elegidas y ahora se ven todas' : '',
  ].filter(Boolean);
  return partes.length ? `${antes.code}: ${partes.join('; ')}.` : null;
}

/** Cuántas rutas, distritos y servicios hay guardados */
export function resumir(rutas: RutasIds): IdsMapaRutas['resumen'] {
  const filas = Object.values(rutas.porOpl).flat();
  return {
    rutas: filas.length,
    distritos: new Set(filas.map(([, , distrito]) => distrito)).size,
    servicios: Object.values(rutas.servicios).reduce((n, s) => n + s.length, 0),
    porOpl: Object.fromEntries(Object.entries(rutas.porOpl).map(([code, f]) => [code, f.length])),
  };
}
