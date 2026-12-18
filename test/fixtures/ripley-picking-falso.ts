import { vi } from 'vitest';
import { PickingService } from '../../src/agendas/picking/picking.service.js';
import type { ContextoPeticion } from '../../src/nucleo/contexto/contexto-peticion.service.js';
import type { CatalogosRipleyService } from '../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../src/ripley/ripley-http.service.js';

export interface DiaFalso {
  day: string;
  assigned: number;
  occupied: number;
  active: boolean;
}

/**
 * Un Ripley de mentira para las agendas de picking, con el `PickingService` de
 * verdad encima: recuerda cada día (`scheduleId|YYYY-MM-DD`), el GET devuelve
 * la agenda entera y el PUT guarda los días que lleva. Como el de verdad, no
 * enciende un día en negativo aunque responda bien.
 *
 * - `falla`: las agendas que no responden (ni el GET ni el PUT).
 * - `soloElPrimero`: el PUT solo guarda el primer día que lleva (para ver que
 *   los demás se mandan uno a uno).
 */
export function ripleyPickingFalso(
  dias: Record<string, Omit<DiaFalso, 'day'>>,
  o: { falla?: string[]; soloElPrimero?: boolean } = {},
) {
  const guardados = new Map<string, DiaFalso>(
    Object.entries(dias).map(([k, v]) => [k, { day: `${k.split('|')[1]}T00:00:00.000Z`, ...v }]),
  );
  const agendaDe = (scheduleId: string) =>
    [...guardados].filter(([k]) => k.split('|')[0] === scheduleId).map(([, d]) => ({ ...d }));
  const fallar = (scheduleId: string) => {
    if (o.falla?.includes(scheduleId)) throw new Error('Ripley no respondió');
  };
  const lecturas = vi.fn(async (scheduleId: string) => {
    fallar(scheduleId);
    return { warehouse: 'w', services: ['s'], capacityByDayArray: agendaDe(scheduleId) };
  });
  const put = vi.fn(async (url: string, _pais: string, body: { capacities: DiaFalso[] }) => {
    const scheduleId = url.split('/').at(-1)!;
    fallar(scheduleId);
    for (const c of o.soloElPrimero ? body.capacities.slice(0, 1) : body.capacities) {
      const k = `${scheduleId}|${c.day.slice(0, 10)}`;
      const antes = guardados.get(k)!;
      const enciende = c.active && !antes.active && c.assigned < c.occupied;
      guardados.set(k, { ...antes, assigned: c.assigned, active: enciende ? false : c.active });
    }
    return {};
  });
  const catalogos = {
    capacidadesDePicking: lecturas,
    agendasDePicking: vi.fn(async () => [
      {
        name: 'Agenda',
        type: { isPickingSchedule: true },
        unitMeasure: 'U',
        capacities: [...new Set([...guardados.keys()].map((k) => k.split('|')[0]))].map((capacityId) => ({
          capacityId,
        })),
      },
    ]),
    servicios: vi.fn(async () => [{ id: 's', code: 'RT' }]),
    oficinas: vi.fn(async () => [{ id: 'w', code: '1' }]),
  } as unknown as CatalogosRipleyService;
  const http = { put, endpoint: () => '/capacities/picking' } as unknown as RipleyHttpService;
  const pickings = new PickingService(catalogos, http, { registrarCambio: vi.fn() } as unknown as ContextoPeticion);
  /** Cómo está un día en Ripley */
  const dia = (scheduleId: string, fecha: string) => guardados.get(`${scheduleId}|${fecha}`)!;
  /** Los días que llevó cada PUT, por agenda */
  const puts = () =>
    put.mock.calls.map(([url, , body]) => ({
      agenda: url.split('/').at(-1)!,
      dias: body.capacities.map((c) => c.day.slice(0, 10)),
    }));
  return { pickings, dia, put, puts, lecturas };
}
