import { vi } from 'vitest';
import type { RutasService } from '../../src/configuracion/rutas/rutas.service.js';
import { IdsMapaRutasService } from '../../src/mapa-rutas/ids-mapa-rutas.service.js';
import type { IdsMapaRutas } from '../../src/mapa-rutas/interfaces/ids-mapa-rutas.interface.js';
import type { SupabaseService } from '../../src/nucleo/supabase/supabase.service.js';
import type { CatalogosRipleyService } from '../../src/ripley/catalogos.service.js';

/** Las zonas de una oficina, como las da GET /mainzones */
export const filasDeZona = (courier: string, zonas: string[]) =>
  zonas.map((z) => ({ id: z, name: `Zona ${z}`, courier, mainWizard: `w-${z}` }));

/** Los ids del mapa con la tabla en memoria y una Ripley de mentira: el 7777 y el 9999 no existen */
export function montarIds(o: {
  /** Las zonas de cada oficina, por su id */
  zonas?: (courier: string) => string[];
  /** El id de la oficina de un código, si no es `id-<código>` */
  oficina?: (code: string) => string;
  guardados?: Partial<IdsMapaRutas>;
  sinTabla?: boolean;
} = {}) {
  let fila: Record<string, unknown> | null = o.guardados ? { pais: 'PE', ...o.guardados } : null;
  const error = o.sinTabla ? { code: 'PGRST205', message: 'no está' } : null;
  const supabase = {
    admin: {
      from: () => {
        const cadena = {
          select: () => cadena,
          eq: () => cadena,
          maybeSingle: async () => ({ data: error ? null : structuredClone(fila), error }),
          upsert: async (f: Record<string, unknown>) => {
            if (!error) fila = { ...fila, ...structuredClone(f) };
            return { error };
          },
        };
        return cadena;
      },
    },
  } as unknown as SupabaseService;
  const oficinaExacta = vi.fn(async (code: string) =>
    ['7777', '9999'].includes(code) ? null : { id: o.oficina?.(code) ?? `id-${code}`, code, name: `OPL ${code}` },
  );
  const zonasDeRipley = vi.fn(async (courier: string) => filasDeZona(courier, o.zonas?.(courier) ?? []));
  const ids = new IdsMapaRutasService(
    supabase,
    { oficinaExacta } as unknown as CatalogosRipleyService,
    { zonasDeRipley } as unknown as RutasService,
  );
  return { ids, oficinaExacta, zonasDeRipley, fila: () => fila as unknown as IdsMapaRutas | null };
}
