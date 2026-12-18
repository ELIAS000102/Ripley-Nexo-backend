import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../../src/ripley/ripley-http.service.js';
import { PickingService as PickingReal } from '../../../src/agendas/picking/picking.service.js';
import type { ConfiguracionStService } from '../../../src/reportes/st/configuracion-st.service.js';
import { firmaPicking } from '../../../src/reportes/st/configuracion-st.js';
import { DatosStService } from '../../../src/reportes/st/datos-st.service.js';
import { ripleyPickingFalso } from '../../fixtures/ripley-picking-falso.js';
import type { DiaSt, ReporteSt } from '../../../src/reportes/st/interfaces/reporte-st.interface.js';
import {
  normalizarCambiosPicking,
  PickingStService,
  type CambioPickingSt,
} from '../../../src/reportes/st/picking-st.service.js';

/*
 * Cambiar un día de los pickings RT y DT desde el reporte: el asignado, si está
 * activo, o una fecha para todas las tiendas. Va a Ripley con la agenda de cada
 * tienda y el reporte guardado se corrige sin volver a leerlo. Corre en segundo
 * plano como una actualización: toma el turno del país y deja su progreso.
 */

const ANA = { id: 'u1', email: 'ana@ripley.cl' };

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

function montar(
  o: {
    enCurso?: 'actualizacion' | 'cambio';
    falla?: string;
    negativo?: string;
    cancelarTras?: number;
    soloElPrimero?: boolean;
  } = {},
) {
  const guardado: { r: ReporteSt | null } = { r: null };
  let latidos = 0;
  const ids = new Map([
    [firmaPicking('10046', 'RT', 'Tobalaba'), { ids: { scheduleId: 'sch-46' } }],
    [firmaPicking('10048', 'RT', 'Huechuraba'), { ids: { scheduleId: 'sch-48' } }],
  ]);
  const datos = {
    enCurso: vi.fn().mockResolvedValue(o.enCurso ? { usuarioEmail: 'luis@ripley.cl', tipo: o.enCurso } : null),
    crear: vi.fn(async (pais: string, _u: unknown, total: number, pasos: unknown[]) => ({
      id: 'act-1',
      pais,
      estado: 'en_curso',
      hechas: 0,
      total,
      pasos,
    })),
    // Con cancelarTras, después de esos latidos la fila ya no sigue en curso (la cancelaron)
    latir: vi.fn(async () => ++latidos <= (o.cancelarTras ?? Infinity)),
    terminar: vi.fn().mockResolvedValue(undefined),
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
          { grupo: 'Norte', codigo: '10099', nombre: 'Sin ids', agenda: 'Sin ids' },
        ],
        pickingDt: [],
      },
      semillas: new Map(),
    }),
  } as unknown as ConfiguracionStService;
  // Un Ripley de mentira que recuerda cada día: arranca cerrado, con 40 utilizado (o en negativo)
  const fake = ripleyPickingFalso(
    Object.fromEntries(
      ['sch-46', 'sch-48'].flatMap((id) =>
        FECHAS.map((f) => [`${id}|${f}`, { assigned: o.negativo === id ? 30 : 135, occupied: 40, active: false }]),
      ),
    ),
    { falla: o.falla ? [o.falla] : [], soloElPrimero: o.soloElPrimero },
  );
  const contexto = {
    registrarCambio: vi.fn(),
    identificarUsuario: vi.fn(),
    ejecutar: (fn: () => unknown) => fn(),
  } as unknown as ContextoPeticion;
  const s = new PickingStService(configuracion, datos, fake.pickings, contexto);
  /** Lanza el cambio y espera a que termine, como lo vería el panel al final */
  const editar = async (entrada: { tabla: string; cambios: CambioPickingSt[] }) => {
    const fila = await s.editar('CL', entrada, ANA);
    return { fila, ...(await s.terminado(fila.id)!) };
  };
  return { s, editar, datos, guardado, contexto, ...fake };
}

describe('Reporte ST: cambiar días de los pickings', () => {
  it('cambia el asignado en Ripley y corrige el día y los totales del reporte', async () => {
    const { editar, puts, dia: enRipley, guardado } = montar();
    const r = await editar({ tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: FECHAS[1], asignado: 200 }] });

    expect(puts()).toEqual([{ agenda: 'sch-46', dias: [FECHAS[1]] }]);
    expect(enRipley('sch-46', FECHAS[1])).toMatchObject({ assigned: 200, active: false });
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
    const { editar, guardado } = montar({ falla: 'sch-48' });
    const r = await editar({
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

  it('un día en negativo no se activa solo: sale con su error y no toca el reporte', async () => {
    const { editar, datos } = montar({ negativo: 'sch-46' });
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [{ codigo: '10046', fecha: FECHAS[1], activa: true }],
    });
    expect(r).toMatchObject({ cambiados: 0, fallidos: 1 });
    expect(r.resultados[0].error).toMatch(/negativo/);
    expect(datos.guardarReporte).not.toHaveBeenCalled();
  });

  it('con un asignado nuevo, primero lo guarda y después lo enciende (como a mano)', async () => {
    const { editar, put, lecturas } = montar({ negativo: 'sch-46' });
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [{ codigo: '10046', fecha: FECHAS[1], asignado: 40, activa: true }],
    });
    const enviados = put.mock.calls.map((c) => c[2].capacities.map(({ assigned, active }) => ({ assigned, active })));
    expect(enviados).toEqual([[{ assigned: 40, active: false }], [{ assigned: 40, active: true }]]);
    // El segundo paso parte de lo que se leyó después del primero: no lee otra vez antes
    expect(lecturas).toHaveBeenCalledTimes(3);
    expect(r.resultados[0]).toMatchObject({ ok: true, dia: { asignado: 40, activa: true, disponible: 0 } });
  });

  it('si Ripley responde bien pero el día no cambió, lo dice', async () => {
    const { editar, put } = montar();
    // Ripley "acepta" y no guarda nada
    put.mockImplementationOnce(async () => ({}));
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [{ codigo: '10046', fecha: FECHAS[1], activa: true }],
    });
    expect(r.resultados[0].error).toBe('Ripley respondió bien, pero el día sigue desactivado.');
  });

  it('no cambia nada mientras alguien actualiza el reporte', async () => {
    const { s, put } = montar({ enCurso: 'actualizacion' });
    await expect(
      s.editar('CL', { tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: FECHAS[0], activa: false }] }, ANA),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(put).not.toHaveBeenCalled();
  });

  it('sin ningún cambio hecho no toca el reporte', async () => {
    const { editar, datos } = montar({ falla: 'sch-46' });
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [{ codigo: '10046', fecha: FECHAS[0], activa: false }],
    });
    expect(r.generado).toBeNull();
    expect(datos.guardarReporte).not.toHaveBeenCalled();
  });

  it('corre como una actualización: un paso por grupo, el avance día a día y cómo salió', async () => {
    const { s, datos } = montar({ falla: 'sch-48' });
    const fila = await s.editar(
      'CL',
      {
        tabla: 'pickingRt',
        cambios: ['10046', '10048', '10099', '20000'].map((codigo) => ({ codigo, fecha: FECHAS[1], activa: true })),
      },
      ANA,
    );
    // Responde al momento con la fila en curso, con sus pasos
    expect(fila.pasos.map((p) => [p.clave, p.titulo, p.total])).toEqual([
      ['cambio:pickingRt:0', 'RM', 2],
      ['cambio:pickingRt:1', 'Norte', 1],
      ['cambio:pickingRt:2', 'Fuera del picking', 1],
    ]);
    expect(datos.crear).toHaveBeenCalledWith('CL', ANA, 4, expect.any(Array));
    await s.terminado(fila.id);

    // Las que no tienen agenda salen al momento; después, una tienda (agenda) entera cada vez
    expect(vi.mocked(datos.latir).mock.calls.map((c) => c[1]?.hechas)).toEqual([2, 3, 4]);
    expect(fila.pasos.map((p) => [p.hechas, p.errores])).toEqual([
      [2, 1],
      [1, 1],
      [1, 1],
    ]);
    const [id, estado, error, resumen] = vi.mocked(datos.terminar).mock.calls[0];
    expect([id, estado]).toEqual(['act-1', 'terminada']);
    expect(error).toMatch(/^3 días no se cambiaron: 10048 el 03\/12 \(Ripley no respondió\); 10099 el 03\/12/);
    expect(resumen).toEqual({ total: 4, error: 3, sinDatos: 0, omitidas: 0 });
  });

  it('si la cancelan, no manda los que faltan y no toca el reporte', async () => {
    const { editar, datos, put, guardado } = montar({ cancelarTras: 0 });
    // La que no tiene agenda sale al momento: con ese latido se ve que la cancelaron
    const r = await editar({
      tabla: 'pickingRt',
      cambios: ['10099', '10046', '10048'].map((codigo) => ({ codigo, fecha: FECHAS[1], activa: true })),
    });
    expect(r).toMatchObject({ cambiados: 0, fallidos: 1, omitidos: 2 });
    expect(r.resultados[1].error).toBe('No se mandó: se canceló.');
    expect(put).not.toHaveBeenCalled();
    expect(guardado.r).toBeNull();
    expect(vi.mocked(datos.terminar).mock.calls[0][3]).toEqual({ total: 3, error: 1, sinDatos: 0, omitidas: 2 });
  });

  it('los días de una tienda van juntos: una lectura, un PUT y otra lectura', async () => {
    const { editar, puts, lecturas, guardado } = montar();
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [
        { codigo: '10046', fecha: FECHAS[0], asignado: 100 },
        { codigo: '10046', fecha: FECHAS[1], activa: true },
        { codigo: '10048', fecha: FECHAS[1], asignado: 60 },
      ],
    });
    expect(r).toMatchObject({ cambiados: 3, fallidos: 0 });
    expect(puts()).toEqual([
      { agenda: 'sch-46', dias: FECHAS },
      { agenda: 'sch-48', dias: [FECHAS[1]] },
    ]);
    expect(lecturas).toHaveBeenCalledTimes(4);
    expect(guardado.r!.editado).toMatchObject({ dias: 3 });
  });

  it('si Ripley no guarda todos los días de una vez, los que faltan van uno a uno', async () => {
    const { editar, puts, dia: enRipley } = montar({ soloElPrimero: true });
    const r = await editar({
      tabla: 'pickingRt',
      cambios: [
        { codigo: '10046', fecha: FECHAS[0], asignado: 100 },
        { codigo: '10046', fecha: FECHAS[1], asignado: 90 },
      ],
    });
    expect(r).toMatchObject({ cambiados: 2, fallidos: 0 });
    expect(puts()).toEqual([
      { agenda: 'sch-46', dias: FECHAS },
      { agenda: 'sch-46', dias: [FECHAS[1]] },
    ]);
    expect(enRipley('sch-46', FECHAS[1])).toMatchObject({ assigned: 90 });
  });

  it('mientras otro cambia el picking, tampoco', async () => {
    const { s } = montar({ enCurso: 'cambio' });
    await expect(
      s.editar('CL', { tabla: 'pickingRt', cambios: [{ codigo: '10046', fecha: FECHAS[0], activa: false }] }, ANA),
    ).rejects.toThrow(/luis@ripley.cl está cambiando el picking de CL/);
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

  it('con sinNegativo no manda un día que se encendería en negativo', async () => {
    const catalogos = {
      capacidadesDePicking: vi.fn().mockResolvedValue({
        warehouse: 'w1',
        services: ['s-rt'],
        capacityByDayArray: [{ day: '2026-12-03T03:00:00.000Z', assigned: 10, occupied: 12, active: false }],
      }),
    } as unknown as CatalogosRipleyService;
    const put = vi.fn();
    const ripley = { put, endpoint: () => '/capacities/picking' } as unknown as RipleyHttpService;
    const s = new PickingReal(catalogos, ripley, { registrarCambio: vi.fn() } as unknown as ContextoPeticion);
    await expect(s.cambiarDia('sch-46', '2026-12-03', { active: true }, 'CL', { sinNegativo: true })).rejects.toThrow(
      /negativo \(12 utilizado y 10 asignado\).*sube el asignado a 12/,
    );
    expect(put).not.toHaveBeenCalled();
  });
});

describe('Reporte ST: los cambios de RT y DT en la fila de las actualizaciones', () => {
  const fila = (id: string, cambio: boolean) => ({
    id,
    pais: 'CL',
    estado: 'terminada',
    inicio: '2026-12-02T15:00:00.000Z',
    pasos: [{ clave: cambio ? 'cambio:pickingDt:0' : 'g0', titulo: 'RM', total: 1, hechas: 1, errores: 0 }],
  });
  // Una consulta de Supabase de mentira: cada método devuelve la misma y, al esperarla, las filas
  const consulta = (data: unknown[]) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'order', 'limit', 'gte', 'lt']) q[m] = () => q;
    q.then = (ok: (r: unknown) => unknown) => ok({ data, error: null });
    return q;
  };
  const datosCon = (filas: unknown[]) => new DatosStService({ admin: { from: () => consulta(filas) } } as never);

  it('la última actualización y el último cambio van cada uno por su lado', async () => {
    const r = await datosCon([fila('c2', true), fila('a1', false), fila('c1', true)]).ultimas('CL');
    expect(r.ultima).toMatchObject({ id: 'a1', tipo: 'actualizacion', tabla: null });
    expect(r.cambio).toMatchObject({ id: 'c2', tipo: 'cambio', tabla: 'pickingDt' });
  });

  it('el historial (Solicitudes) solo trae actualizaciones', async () => {
    const h = await datosCon([fila('c2', true), fila('a1', false)]).historial('CL');
    expect(h.map((a) => a.id)).toEqual(['a1']);
  });
});
