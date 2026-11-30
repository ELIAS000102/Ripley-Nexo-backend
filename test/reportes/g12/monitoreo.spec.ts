import { describe, expect, it } from 'vitest';
import { filasParaMonitor } from '../../../src/reportes/g12/monitoreo-g12.service.js';
import type { ComponenteReporteG12 } from '../../../src/reportes/g12/interfaces/g12.interface.js';

/** Lo que el G12 publica de DD Lima para que Supabase mida cada carga del Oracle */
describe('Las capacidades de DD Lima que se publican al monitoreo', () => {
  const fila = (nombre: string, fecha: string | null, capacidad: number | null, unidades: number | null = null) => ({
    nombre,
    esTotal: false,
    flujo: 'S',
    fecha,
    leadTime: null,
    unidades,
    capacidad,
    porcentaje: null,
    estado: 'ok' as const,
    detalle: { simulaciones: [], agendas: [], capacidadFija: capacidad, avisos: [] },
  });
  const comp: ComponenteReporteG12 = {
    clave: 'dd_lima',
    titulo: 'Despacho domicilio',
    receta: 'simulada',
    filas: [
      { ...fila('Paquetería Lima Total', '2026-12-01', 2000), esTotal: true },
      fila('Centralizado MailAmericas', '2026-12-01', 1100),
      fila('Centralizado SHARF', '2026-12-01', 850),
      fila('Big Ticket Lima', '2026-12-03', 320, 177),
      fila('SAME DAY', null, 0),
      fila('90 MIN', null, 0),
      // Un nombre repetido no puede ir dos veces (la clave es país y fila)
      fila('Centralizado SHARF', '2026-12-02', 10),
    ],
    total: { unidades: null, capacidad: 4270, porcentaje: null },
  };
  const config = [
    { nombre: 'Paquetería Lima Total', suma: ['Centralizado MailAmericas', 'Centralizado SHARF'] },
    { nombre: 'Centralizado MailAmericas' },
    { nombre: 'Centralizado SHARF', oracle: ['Centralizado SHARF', 'Centralizado URBANO'] },
    { nombre: 'Big Ticket Lima' },
    { nombre: 'SAME DAY' },
    { nombre: '90 MIN' },
  ];

  it('cada módulo dice de dónde salen sus unidades, con sus sub-flujos o sus partes', () => {
    const r = filasParaMonitor(comp, config, 'PE');
    expect(r.map((f) => [f.orden, f.fila, f.fecha, f.capacidad, f.fuente, f.sub_flujos, f.partes, f.unidades])).toEqual(
      [
        [
          0,
          'Paquetería Lima Total',
          '2026-12-01',
          2000,
          'total',
          [],
          ['Centralizado MailAmericas', 'Centralizado SHARF'],
          null,
        ],
        [1, 'Centralizado MailAmericas', '2026-12-01', 1100, 'oracle', ['Centralizado MailAmericas'], [], null],
        [2, 'Centralizado SHARF', '2026-12-01', 850, 'oracle', ['Centralizado SHARF', 'Centralizado URBANO'], [], null],
        // Ya trae sus unidades del G12: no se miden con el Oracle
        [3, 'Big Ticket Lima', '2026-12-03', 320, 'fija', [], [], 177],
        // Los nombres que no son los del Oracle llevan sus sub-flujos por defecto
        [4, 'SAME DAY', null, 0, 'oracle', ['SD_RM*'], [], null],
        [5, '90 MIN', null, 0, 'oracle', ['Serv. 90min'], [], null],
      ],
    );
    expect(r.every((f) => f.pais === 'PE')).toBe(true);
  });

  it('una fila de total sin partes se queda con lo que calculó el G12', () => {
    const r = filasParaMonitor(comp, [{ nombre: 'Paquetería Lima Total' }], 'PE');
    expect(r[0]).toMatchObject({ fuente: 'fija', partes: [], unidades: null });
  });
});
