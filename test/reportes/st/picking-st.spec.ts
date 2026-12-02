import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PickingService } from '../../../src/agendas/picking/picking.service.js';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../../src/ripley/ripley-http.service.js';
import { PickingService as PickingReal } from '../../../src/agendas/picking/picking.service.js';
import type { ConfiguracionStService } from '../../../src/reportes/st/configuracion-st.service.js';
import { firmaPicking } from '../../../src/reportes/st/configuracion-st.js';
import type { DatosStService } from '../../../src/reportes/st/datos-st.service.js';
import type { DiaSt, ReporteSt } from '../../../src/reportes/st/interfaces/reporte-st.interface.js';
import { normalizarCambiosPicking, PickingStService } from '../../../src/reportes/st/picking-st.service.js';

/*
 * Cambiar un día de los pickings RT y DT desde el reporte: el asignado, si está
 * activo, o una fecha para todas las tiendas. Va a Ripley con la agenda de cada
 * tienda y el reporte guardado se corrige sin volver a leerlo.
 */

const FECHAS = ['2026-12-02', '2026-12-03'];
const dia = (fecha: string, asignado: number, utilizado: number, activa = true): DiaSt => ({
  fecha,
  activa,
  asignado,
  utilizado,
  disponible: asignado - utilizado,
  porcentaje: asignado ? Math.round((utilizado / asignado) * 100) : null,
});

function reporte(): ReporteSt {
  return {
    generado: '2026-12-02T15:00:00.000Z',
    picking: {
      hoy: FECHAS[0],
      dias: 2,
      fechas: FECHAS,
      generado: '2026-12-02T15:00:00.000Z',
      pickingRt: {
        grupos: [
          {
            nombre: 'RM',
            tiendas: [
              {
                codigo: '10046',
                nombre: 'Tobalaba',
                agenda: {
                  nombre: 'Tobalaba',
                  servicio: 'RT',
                  dias: [dia(FECHAS[0], 135, 135), dia(FECHAS[1], 135, 0, false)],
                },
              },
              {
                codigo: '10048',
                nombre: 'Huechuraba',
                agenda: { nombre: 'Huechuraba', servicio: 'RT', dias: [dia(FECHAS[0], 150, 150), null] },
              },
            ],
            totales: [],
          },
        ],
        totales: [],
      },
      pickingDt: { grupos: [], totales: [] },
    },
  } as unknown as ReporteSt;
}

function montar(o: { enCurso?: boolean; falla?: string } = {}) {
  const guardado: { r: ReporteSt | null } = { r: null };
  const ids = new Map([
    [firmaPicking('10046', 'RT', 'Tobalaba'), { ids: { scheduleId: 'sch-46' } }],
    [firmaPicking('10048', 'RT', 'Huechuraba'), { ids: { scheduleId: 'sch-48' } }],
  ]);
  const datos = {
    enCurso: vi.fn().mockResolvedValue(o.enCurso ? { usuarioEmail: 'ana@ripley.cl' } : null),
    cargarIds: vi.fn().mockResolvedValue(ids),
    leerReporte: vi.fn().mockResolvedValue(reporte()),
    guardarReporte: vi.fn(async (_p: string, r: ReporteSt) => {
      guardado.r = r;
    }),
  } as unknown as DatosStService;
  const configuracion = {
    actual: vi.fn().mockResolvedValue({
      configuracion: {
        pickingRt: [
          { grupo: 'RM', codigo: '10046', nombre: 'Tobalaba', agenda: 'Tobalaba' },
          { grupo: 'RM', codigo: '10048', nombre: 'Huechuraba', agenda: 'Huechuraba' },
          { grupo: 'RM', codigo: '10099', nombre: 'Sin ids', agenda: 'Sin ids' },
        ],
        pickingDt: [],
      },
      semillas: new Map(),
    }),
  } as unknown as ConfiguracionStService;
  const cambiarDia = vi.fn(async (scheduleId: string, fecha: string, c: { assigned?: number; active?: boolean }) => {
    if (o.falla === scheduleId) throw new Error('Ripley no respondió');
    const antes = { day: `${fecha}T03:00:00.000Z`, assigned: 135, occupied: 40, active: false };
    const despues = { ...antes, assigned: c.assigned ?? antes.assigned, active: c.active ?? antes.active };
    return { antes, despues, respuesta: {} };
  });
  const contexto = { registrarCambio: vi.fn() } as unknown as ContextoPeticion;
  const s = new PickingStService(configuracion, datos, { cambiarDia } as unknown as PickingService, contexto);
  return { s, cambiarDia, datos, guardado, contexto };
}

describe('Reporte ST: cambiar días de los pickings', () => {
  it('cambia el asignado en Ripley y corrige el día y los totales del reporte', async () => {
    const { s, cambiarDia, guardado } = montar();
    const r = await s.editar(
      'CL',
      { tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: FECHAS[1], asignado: 200 }] },
      'ana@ripley.cl',
    );

    expect(cambiarDia).toHaveBeenCalledWith('sch-46', FECHAS[1], { assigned: 200, active: undefined }, 'CL');
    expect(r).toMatchObject({ cambiados: 1, fallidos: 0 });
    expect(r.resultados[0].dia).toMatchObject({ fecha: FECHAS[1], asignado: 200, utilizado: 40, activa: false });
    const g = guardado.r!.picking!.pickingRt.grupos[0];
    expect(g.tiendas[0].agenda.dias[1]).toMatchObject({ asignado: 200, disponible: 160 });
    // El día sigue cerrado: no suma en los totales
    expect(g.totales[1]).toMatchObject({ asignado: 0, abiertas: 0 });
    // La hora de la actualización no cambia: el cambio queda anotado aparte
    expect(guardado.r!.generado).toBe('2026-12-02T15:00:00.000Z');
    expect(guardado.r!.editado).toMatchObject({ por: 'ana@ripley.cl', tabla: 'pickingRt', dias: 1 });
    expect(r.generado).toBe(guardado.r!.editado!.en);
  });

  it('activa una fecha para varias tiendas y cuenta las que fallan sin tumbar a las demás', async () => {
    const { s, guardado } = montar({ falla: 'sch-48' });
    const r = await s.editar('CL', {
      tabla: 'pickingRt',
      cambios: ['10046', '10048', '10099'].map((codigo) => ({ codigo, fecha: FECHAS[1], activa: true })),
    });

    expect(r).toMatchObject({ cambiados: 1, fallidos: 2 });
    expect(r.resultados.map((x) => x.codigo)).toEqual(['10046', '10048', '10099']);
    expect(r.resultados[1].error).toBe('Ripley no respondió');
    expect(r.resultados[2].error).toMatch(/actualiza RT y DT/);
    // La que se activó ya suma en el total de la fecha
    expect(guardado.r!.picking!.pickingRt.totales[1]).toMatchObject({ asignado: 135, utilizado: 40, abiertas: 1 });
  });

  it('no cambia nada mientras alguien actualiza el reporte', async () => {
    const { s, cambiarDia } = montar({ enCurso: true });
    await expect(
      s.editar('CL', { tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: FECHAS[0], activa: false }] }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(cambiarDia).not.toHaveBeenCalled();
  });

  it('sin ningún cambio hecho no toca el reporte', async () => {
    const { s, datos } = montar({ falla: 'sch-46' });
    const r = await s.editar('CL', {
      tabla: 'pickingRt',
      cambios: [{ codigo: '10046', fecha: FECHAS[0], activa: false }],
    });
    expect(r.generado).toBeNull();
    expect(datos.guardarReporte).not.toHaveBeenCalled();
  });

  it('comprueba lo que llega', () => {
    const errores = (e: unknown) => {
      try {
        normalizarCambiosPicking(e);
        return [];
      } catch (x) {
        expect(x).toBeInstanceOf(BadRequestException);
        return ((x as BadRequestException).getResponse() as { message: string[] }).message;
      }
    };
    expect(errores({ tabla: 'recepcion', cambios: [] })).toEqual([
      'La tabla va como "pickingRt" o "pickingDt".',
      'Falta qué cambiar: "cambios" va con al menos un día.',
    ]);
    expect(
      errores({
        tabla: 'pickingDt',
        cambios: [
          { codigo: '1', fecha: '02-12-2026', asignado: 5 },
          { codigo: '1', fecha: '2026-12-02', asignado: -1 },
          { codigo: '1', fecha: '2026-12-03' },
          { codigo: '1', fecha: '2026-12-04', activa: 'sí' },
          { codigo: '1', fecha: '2026-12-04', activa: true },
        ],
      }),
    ).toEqual([
      'Cambio 1: la fecha va como 2026-12-02.',
      'Cambio 2: el asignado va como un entero desde 0.',
      'Cambio 3: no dice qué cambiar (asignado o activa).',
      'Cambio 4: "activa" va como true o false.',
      'Cambio 5: la tienda 1 ya tiene un cambio el 2026-12-04.',
    ]);
    expect(
      normalizarCambiosPicking({
        tabla: 'pickingRt',
        cambios: [{ codigo: ' 10046 ', fecha: '2026-12-02', asignado: '80' }],
      }),
    ).toEqual({ tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: '2026-12-02', asignado: 80 }] });
  });
});

describe('PickingService.cambiarDia: lo que no se cambia se queda como está en Ripley', () => {
  it('activa el día sin tocar el asignado ni el ocupado', async () => {
    const dias = [
      { day: '2026-12-03T03:00:00.000Z', assigned: 90, occupied: 12, active: false },
      { day: '2026-12-04T03:00:00.000Z', assigned: 90, occupied: 0, active: true },
    ];
    const catalogos = {
      capacidadesDePicking: vi
        .fn()
        .mockResolvedValue({ warehouse: 'w1', services: ['s-rt'], capacityByDayArray: dias }),
      agendasDePicking: vi.fn().mockResolvedValue([
        {
          name: 'Tobalaba',
          type: { isPickingSchedule: true },
          unitMeasure: 'U',
          capacities: [{ capacityId: 'sch-46' }],
        },
      ]),
      servicios: vi.fn().mockResolvedValue([{ id: 's-rt', code: 'RT' }]),
      oficinas: vi.fn().mockResolvedValue([{ id: 'w1', code: '10046' }]),
    } as unknown as CatalogosRipleyService;
    const put = vi.fn().mockResolvedValue({ ok: true });
    const ripley = { put, endpoint: () => '/capacities/picking' } as unknown as RipleyHttpService;
    const s = new PickingReal(catalogos, ripley, { registrarCambio: vi.fn() } as unknown as ContextoPeticion);

    const r = await s.cambiarDia('sch-46', '2026-12-03', { active: true }, 'CL');

    expect(put).toHaveBeenCalledTimes(1);
    const payload = put.mock.calls[0][2] as { capacities: unknown[] };
    expect(payload.capacities).toEqual([{ day: '2026-12-03T03:00:00.000Z', occupied: 12, assigned: 90, active: true }]);
    expect(r.despues).toMatchObject({ assigned: 90, active: true });
  });
});
