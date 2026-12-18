import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { ConfiguracionCdsService } from '../../../src/reportes/cds/configuracion-cds.service.js';
import type { DatosCdsService, ReporteCdsGuardado } from '../../../src/reportes/cds/datos-cds.service.js';
import type { IdsCdsService } from '../../../src/reportes/cds/ids-cds.service.js';
import type { Cd, IdsCd, RegistroReporte } from '../../../src/reportes/cds/interfaces/reporte-cds.interface.js';
import {
  normalizarCambiosPickingCds,
  PickingCdsService,
  type CambioPickingCds,
} from '../../../src/reportes/cds/picking-cds.service.js';
import { ripleyPickingFalso } from '../../fixtures/ripley-picking-falso.js';

/*
 * Cambiar días del picking de los CDs desde el reporte (clic derecho): la
 * capacidad (fijarla, sumarle o reasignarla a otra jornada del mismo día) o
 * activar y desactivar. Una capacidad en negativo desactiva el día y un día en
 * negativo no se activa. Corre en segundo plano como una actualización.
 */

const ANA = { id: 'u1', email: 'ana@ripley.cl' };
const F = '2026-12-09';

const cd = (code: string, nombre: string, jornadas: string[]): Cd => ({
  code,
  nombre,
  jornadas,
  alias: [],
  libres: [],
  cruzanFecha: [],
});
const CDS = [cd('20026', 'CD Lurín', ['AM', 'PM']), cd('20027', 'CD Huachipa', ['AM'])];
const ids = (code: string, agendas: [string, string][]): IdsCd => ({
  code,
  firma: '',
  warehouseId: 'w',
  agendas: agendas.map(([jornada, scheduleId]) => ({
    jornada,
    scheduleId,
    nombre: `${code} ${jornada}`,
    activa: true,
  })),
  excluidas: [],
  sinCapacidad: [],
  todas: [],
  consultadoEn: new Date().toISOString(),
});
const registro = (
  cdCode: string,
  jornada: string,
  asignado: number,
  utilizado: number,
  activo = true,
): RegistroReporte => ({
  cd: cdCode,
  jornada,
  fecha: F,
  asignado,
  utilizado,
  porcentaje: asignado ? Math.round((utilizado / asignado) * 100) : 0,
  activo,
  agendaActiva: true,
  sinDato: false,
});

function montar(
  o: {
    enCurso?: boolean;
    falla?: string;
    inicial?: Record<string, { assigned: number; occupied: number; active: boolean }>;
  } = {},
) {
  const guardado: { r: ReporteCdsGuardado | null } = { r: null };
  const datos = {
    enCurso: vi.fn().mockResolvedValue(o.enCurso ? { usuarioEmail: 'luis@ripley.cl', tipo: 'actualizacion' } : null),
    crear: vi.fn(async (pais: string, _u: unknown, _p: unknown, c: { total: number; pasos: unknown[] }) => ({
      id: 'act-1',
      pais,
      tipo: 'cambio',
      estado: 'en_curso',
      hechas: 0,
      total: c.total,
      pasos: c.pasos,
    })),
    latir: vi.fn().mockResolvedValue(true),
    terminar: vi.fn().mockResolvedValue(undefined),
    leerReporte: vi.fn(async () => ({
      generado: '2026-12-08T15:00:00.000Z',
      usuarioEmail: null,
      actualizacionId: null,
      parametros: { pais: 'CL', desde: F, dias: 1, fechas: [F] },
      cds: CDS,
      jornadas: [],
      registros: [registro('20026', 'AM', 100, 80), registro('20026', 'PM', 100, 20), registro('20027', 'AM', 50, 10)],
      excluidas: {},
      cobertura: { agendas: 3, exitosas: 3, vacias: 0, fallidas: [] },
    })),
    guardarReporte: vi.fn(async (_p: string, r: ReporteCdsGuardado) => {
      guardado.r = r;
    }),
  } as unknown as DatosCdsService;
  const configuracion = { cds: vi.fn().mockResolvedValue(CDS) } as unknown as ConfiguracionCdsService;
  const idsCds = {
    cargar: vi.fn().mockResolvedValue(
      new Map([
        [
          '20026',
          ids('20026', [
            ['AM', 'lur-am'],
            ['PM', 'lur-pm'],
          ]),
        ],
        ['20027', ids('20027', [['AM', 'hua-am']])],
      ]),
    ),
  } as unknown as IdsCdsService;
  // Un Ripley de mentira que recuerda cada día, con el PickingService de verdad encima
  const fake = ripleyPickingFalso(
    Object.fromEntries(
      Object.entries(
        o.inicial ?? {
          'lur-am': { assigned: 100, occupied: 80, active: true },
          'lur-pm': { assigned: 100, occupied: 20, active: true },
          'hua-am': { assigned: 50, occupied: 10, active: false },
        },
      ).map(([k, v]) => [`${k}|${F}`, v]),
    ),
    { falla: o.falla ? [o.falla] : [] },
  );
  const contexto = {
    registrarCambio: vi.fn(),
    identificarUsuario: vi.fn(),
    ejecutar: (fn: () => unknown) => fn(),
  } as unknown as ContextoPeticion;
  const s = new PickingCdsService(configuracion, datos, idsCds, fake.pickings, contexto);
  const editar = async (cambios: CambioPickingCds[]) => {
    const fila = await s.editar('CL', { cambios }, ANA);
    return { fila, ...(await s.terminado(fila.id)!) };
  };
  const reg = (cdCode: string, jornada: string) =>
    guardado.r!.registros.find((x) => x.cd === cdCode && x.jornada === jornada)!;
  const ripley = { get: (scheduleId: string) => fake.dia(scheduleId, F) };
  return { s, editar, datos, guardado, ripley, reg, ...fake };
}

describe('Reporte de CDs: cambiar días del picking', () => {
  it('fija la capacidad y corrige el registro del reporte (y su versión)', async () => {
    const { editar, guardado, reg } = montar();
    const r = await editar([{ cd: '20026', jornada: 'PM', fecha: F, asignado: 150 }]);
    expect(r).toMatchObject({ cambiados: 1, fallidos: 0 });
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 150, utilizado: 20, porcentaje: 13, activo: true });
    expect(guardado.r!.editado).toMatchObject({ por: 'ana@ripley.cl', dias: 1 });
    expect(r.generado).toBe(guardado.r!.editado!.en);
  });

  it('una capacidad negativa (o por debajo de lo utilizado) desactiva el día', async () => {
    const { editar, reg } = montar();
    const r = await editar([
      { cd: '20026', jornada: 'AM', fecha: F, asignado: -5 },
      { cd: '20026', jornada: 'PM', fecha: F, asignado: 10 },
    ]);
    expect(r).toMatchObject({ cambiados: 2, fallidos: 0 });
    expect(reg('20026', 'AM')).toMatchObject({ asignado: -5, activo: false });
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 10, activo: false });
  });

  it('sumar va sobre la capacidad que tiene el día en Ripley', async () => {
    const { editar, reg, ripley } = montar();
    // Alguien la cambió en Ripley después de generar el reporte
    ripley.get('lur-pm')!.assigned = 120;
    await editar([{ cd: '20026', jornada: 'PM', fecha: F, sumar: 30 }]);
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 150 });
  });

  it('activa en masa las jornadas de un CD sin encender las que están en negativo', async () => {
    const { editar, reg } = montar({
      inicial: {
        'lur-am': { assigned: 50, occupied: 80, active: false },
        'lur-pm': { assigned: 100, occupied: 20, active: false },
        'hua-am': { assigned: 50, occupied: 10, active: false },
      },
    });
    const r = await editar([
      { cd: '20026', jornada: 'AM', fecha: F, activa: true },
      { cd: '20026', jornada: 'PM', fecha: F, activa: true },
    ]);
    expect(r).toMatchObject({ cambiados: 1, fallidos: 1 });
    expect(r.resultados[0].error).toMatch(/negativo/);
    expect(reg('20026', 'PM')).toMatchObject({ activo: true });
    expect(reg('20026', 'AM')).toMatchObject({ activo: true, asignado: 100 }); // sin tocar
  });

  it('reasigna: descuenta de una jornada y suma a la otra del mismo día', async () => {
    const { editar, reg } = montar();
    const r = await editar([{ cd: '20026', jornada: 'PM', fecha: F, reasignar: { jornada: 'AM', cantidad: 40 } }]);
    expect(r).toMatchObject({ cambiados: 1, fallidos: 0 });
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 60, activo: true });
    expect(reg('20026', 'AM')).toMatchObject({ asignado: 140, activo: true });
  });

  it('reasignar más de lo libre deja el origen en negativo y lo desactiva', async () => {
    const { editar, reg } = montar();
    await editar([{ cd: '20026', jornada: 'PM', fecha: F, reasignar: { jornada: 'AM', cantidad: 90 } }]);
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 10, activo: false });
    expect(reg('20026', 'AM')).toMatchObject({ asignado: 190 });
  });

  it('si no llega a la otra jornada, devuelve lo descontado', async () => {
    const { editar, ripley, reg } = montar({ falla: 'lur-am' });
    const r = await editar([{ cd: '20026', jornada: 'PM', fecha: F, reasignar: { jornada: 'AM', cantidad: 40 } }]);
    expect(r).toMatchObject({ cambiados: 0, fallidos: 1 });
    expect(r.resultados[0].error).toMatch(/se devolvió lo descontado a PM/);
    expect(ripley.get('lur-pm')).toMatchObject({ assigned: 100, active: true });
    expect(reg('20026', 'PM')).toMatchObject({ asignado: 100 });
  });

  it('corre como una actualización: un paso por CD y cómo salió', async () => {
    const { s, datos } = montar({ falla: 'hua-am' });
    const fila = await s.editar(
      'CL',
      {
        cambios: [
          { cd: '20026', jornada: 'AM', fecha: F, activa: false },
          { cd: '20026', jornada: 'PM', fecha: F, activa: false },
          { cd: '20027', jornada: 'AM', fecha: F, activa: true },
        ],
      },
      ANA,
    );
    expect(fila.pasos.map((p) => [p.clave, p.titulo, p.total])).toEqual([
      ['cambio:20026', 'CD Lurín', 2],
      ['cambio:20027', 'CD Huachipa', 1],
    ]);
    await s.terminado(fila.id);
    const [, estado, error, resumen] = vi.mocked(datos.terminar).mock.calls[0];
    expect(estado).toBe('terminada');
    expect(error).toMatch(/^Un día no se cambió: CD Huachipa AM el 09\/12 \(Ripley no respondió\)\.$/);
    expect(resumen).toMatchObject({ total: 3, error: 1, omitidas: 0 });
  });

  it('las jornadas de un CD van cada una con su PUT, y en dos rondas si se reasigna', async () => {
    const { editar, puts } = montar();
    const r = await editar([
      { cd: '20026', jornada: 'PM', fecha: F, reasignar: { jornada: 'AM', cantidad: 10 } },
      { cd: '20027', jornada: 'AM', fecha: F, activa: true },
    ]);
    expect(r).toMatchObject({ cambiados: 2, fallidos: 0 });
    // Primero lo que se descuenta y los cambios sueltos; después, lo que se suma
    expect(puts().map((p) => p.agenda)).toEqual(['lur-pm', 'hua-am', 'lur-am']);
  });

  it('reasignar a una jornada sin agenda no descuenta nada', async () => {
    const { editar, put } = montar();
    const r = await editar([{ cd: '20027', jornada: 'AM', fecha: F, reasignar: { jornada: 'PM', cantidad: 5 } }]);
    expect(r.resultados[0].error).toMatch(/no tiene agenda de picking para la jornada PM/);
    expect(put).not.toHaveBeenCalled();
  });

  it('una jornada sin agenda guardada sale con su error', async () => {
    const { editar } = montar();
    const r = await editar([{ cd: '20027', jornada: 'PM', fecha: F, activa: true }]);
    expect(r.resultados[0].error).toMatch(/no tiene agenda de picking para la jornada PM/);
  });

  it('no cambia nada mientras alguien actualiza el reporte', async () => {
    const { s, put } = montar({ enCurso: true });
    await expect(
      s.editar('CL', { cambios: [{ cd: '20026', jornada: 'AM', fecha: F, activa: false }] }, ANA),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(put).not.toHaveBeenCalled();
  });
});

describe('Reporte de CDs: qué cambios se aceptan', () => {
  const err = (cambios: unknown[]) => {
    try {
      normalizarCambiosPickingCds({ cambios });
      return [];
    } catch (e) {
      return (e as BadRequestException).getResponse() as { message: string[] };
    }
  };
  it('una sola cosa por día y sin repetir días en la tanda', () => {
    expect(normalizarCambiosPickingCds({ cambios: [{ cd: '1', jornada: 'AM', fecha: F, asignado: -3 }] })).toEqual([
      { cd: '1', jornada: 'AM', fecha: F, asignado: -3 },
    ]);
    expect(JSON.stringify(err([{ cd: '1', jornada: 'AM', fecha: F, asignado: 3, activa: true }]))).toMatch(
      /una sola cosa/,
    );
    expect(JSON.stringify(err([{ cd: '1', jornada: 'AM', fecha: F, sumar: 0 }]))).toMatch(/distinto de 0/);
    expect(
      JSON.stringify(
        err([
          { cd: '1', jornada: 'PM', fecha: F, reasignar: { jornada: 'AM', cantidad: 5 } },
          { cd: '1', jornada: 'AM', fecha: F, activa: false },
        ]),
      ),
    ).toMatch(/ya tiene otro cambio/);
    expect(
      JSON.stringify(err([{ cd: '1', jornada: 'AM', fecha: F, reasignar: { jornada: 'am', cantidad: 5 } }])),
    ).toMatch(/no a la misma/);
  });
});
