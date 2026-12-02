import type { Comuna, RegionDetalle } from '../interfaces/simulacion.interface.js';

/** Una comuna (distrito) con el nombre de su provincia, si su país las tiene */
export interface ComunaDeRegion {
  comuna: Comuna;
  provincia: string | null;
}

/**
 * Todas las comunas de una región, vengan como vengan.
 *
 * Perú anida Departamento → Provincia → Distrito: las comunas van dentro de
 * `provinces`. Chile es Región → Comuna: `provinces` llega vacío y las comunas
 * van sueltas en `communes`. Se juntan las dos, sin repetir ninguna.
 */
export function comunasDeRegion(region: RegionDetalle): ComunaDeRegion[] {
  const vistas = new Set<string>();
  const todas: ComunaDeRegion[] = [];
  const sumar = (comuna: Comuna, provincia: string | null) => {
    if (!comuna?.id || vistas.has(comuna.id)) return;
    vistas.add(comuna.id);
    todas.push({ comuna, provincia });
  };
  for (const p of region.provinces ?? []) for (const c of p.communes ?? []) sumar(c, p.name);
  for (const c of region.communes ?? []) sumar(c, null);
  return todas;
}

/** La región no tiene provincias, solo comunas (Chile) */
export function regionSinProvincias(region: RegionDetalle): boolean {
  return !(region.provinces ?? []).length && !!(region.communes ?? []).length;
}
