import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../../nucleo/supabase/supabase.service.js';
import { faltaTabla } from '../../nucleo/supabase/errores.js';
import type { Cd, IdsCd } from './interfaces/reporte-cds.interface.js';

/**
 * Pasado este tiempo, los ids de un CD se vuelven a buscar aunque no haya
 * cambiado: por si el almacén tiene agendas nuevas (o se borró alguna).
 */
export const VIGENCIA_IDS_CDS_DIAS = 7;

/** La firma de un CD: su código y sus jornadas configuradas. Si cambian, sus ids se vuelven a buscar */
export const firmaCd = (cd: Pick<Cd, 'code' | 'jornadas'>) =>
  `${cd.code.trim()}|${[...cd.jornadas].map((j) => j.toUpperCase()).sort().join(',')}`;

/** Si los ids guardados de un CD sirven para pedir: los de su configuración actual y de hace menos de una semana */
export const idsVigentes = (ids: IdsCd | undefined, cd: Pick<Cd, 'code' | 'jornadas'>, ahora = Date.now()) =>
  !!ids &&
  ids.firma === firmaCd(cd) &&
  ahora - new Date(ids.consultadoEn).getTime() < VIGENCIA_IDS_CDS_DIAS * 86_400_000;

interface FilaIds {
  code: string;
  firma: string;
  ids: Omit<IdsCd, 'code' | 'firma' | 'consultadoEn'>;
  consultado_en: string;
}

/**
 * Los ids de Ripley de los CDs, en `cds_ids` (uno por CD y país). Sin la
 * tabla (SQL sin correr) no pasa nada: se buscan en cada actualización, como
 * antes, y se avisa una vez en el log.
 */
@Injectable()
export class IdsCdsService {
  private readonly logger = new Logger(IdsCdsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async cargar(pais: string): Promise<Map<string, IdsCd>> {
    const { data, error } = await this.supabase.admin
      .from('cds_ids')
      .select('code, firma, ids, consultado_en')
      .eq('pais', pais);
    if (error) {
      this.avisar(error, 'leer los ids');
      return new Map();
    }
    return new Map(
      ((data ?? []) as FilaIds[]).map((f) => [
        f.code,
        { ...f.ids, code: f.code, firma: f.firma, consultadoEn: f.consultado_en } as IdsCd,
      ]),
    );
  }

  /** Guarda los de esos CDs. Devuelve el motivo si no se pudo (la actualización sigue igual) */
  async guardar(pais: string, lista: IdsCd[]): Promise<string | null> {
    if (!lista.length) return null;
    const { error } = await this.supabase.admin.from('cds_ids').upsert(
      lista.map(({ code, firma, consultadoEn, ...ids }) => ({
        pais,
        code,
        firma,
        ids,
        consultado_en: consultadoEn,
      })),
      { onConflict: 'pais,code' },
    );
    if (!error) return null;
    this.avisar(error, 'guardar los ids');
    return faltaTabla(error)
      ? 'Falta la tabla cds_ids en Supabase: ejecuta docs/sql/supabase/11-reporte-cds.sql.'
      : `No se guardaron los ids: ${error.message ?? 'sin respuesta'}`;
  }

  /** Olvida los del país (o solo los de esos CDs): se vuelven a buscar en la próxima actualización */
  async olvidar(pais: string, codes?: string[]): Promise<number> {
    let consulta = this.supabase.admin.from('cds_ids').delete({ count: 'exact' }).eq('pais', pais);
    if (codes?.length) consulta = consulta.in('code', codes);
    const { count, error } = await consulta;
    if (error) {
      this.avisar(error, 'olvidar los ids');
      return 0;
    }
    return count ?? 0;
  }

  private avisar(error: { code?: string; message?: string }, que: string) {
    this.logger.warn(
      faltaTabla(error)
        ? 'Falta la tabla cds_ids en Supabase: los ids de los CDs se buscan en cada actualización (ejecuta docs/sql/supabase/11-reporte-cds.sql).'
        : `No se pudo ${que} del Reporte de CDs: ${error.message ?? 'sin respuesta'}`,
    );
  }
}
