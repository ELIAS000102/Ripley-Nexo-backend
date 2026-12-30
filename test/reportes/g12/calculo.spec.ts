import { describe, expect, it } from 'vitest';
import {
  agendasDeLaFila,
  aplicarUnidadesOracle,
  subFlujosSinFila,
  calcularFilas,
  calcularResumen,
  conCuposPorFecha,
  elegirFecha,
  filaPrimerDia,
  filaSimulada,
  leadTime,
  moda,
  permisoPorAgenda,
  totalDe,
} from '../../../src/reportes/g12/g12.calculo.js';
import { definicionDe } from '../../../src/reportes/g12/g12.componentes.js';
import type {
  AgendaG12,
  ComponenteReporteG12,
  DiaG12,
  EntradasFilaG12,
  SimulacionG12,
} from '../../../src/reportes/g12/interfaces/g12.interface.js';

/**
 * Las recetas del G12 con los números del Excel del 9 de noviembre de 2026
 * ("REPORTE - G12 - PE V.6.12"): San Isidro sale por RT el 10, y su picking
 * del día anterior era 66 de 230.
 */

const HOY = '2026-11-09';
const dia = (fecha: string, asignado: number, ocupado: number, activo = true): DiaG12 => ({
  fecha,
  activo,
  asignado,
  ocupado,
  disponible: asignado - ocupado,
});
const sim = (servicio: string, fecha: string | null, extra: Partial<SimulacionG12> = {}): SimulacionG12 => ({
  servicio,
  fecha,
  pedido: { servicio },
  ...extra,
});
const agenda = (
  tipo: AgendaG12['tipo'],
  pedido: Record<string, string>,
  agendas: AgendaG12['agendas'],
  error: string | null = null,
): AgendaG12 => ({ tipo, pedido, agendas, error });
const entradas = (e: Partial<EntradasFilaG12>): EntradasFilaG12 => ({ simulaciones: [], agendas: [], fijas: [], ...e });

describe('El lead time', () => {
  it('es 24, 48, 72 o 96 hasta cuatro días, y "N DS" desde ahí', () => {
    expect(leadTime(HOY, '2026-11-10')?.etiqueta).toBe('24');
    expect(leadTime(HOY, '2026-11-11')?.etiqueta).toBe('48');
    expect(leadTime(HOY, '2026-11-13')?.etiqueta).toBe('96');
    expect(leadTime(HOY, '2026-11-16')).toEqual({ dias: 7, etiqueta: '7 DS' });
    expect(leadTime(HOY, HOY)?.etiqueta).toBe('0 DS');
    expect(leadTime(HOY, null)).toBeNull();
  });
});

describe('La fecha de una fila', () => {
  it('con prioridad manda el primer servicio que dé fecha: RE si la hay, si no RT', () => {
    expect(elegirFecha([sim('RE', null), sim('RT', '2026-11-10')], ['RE', 'RT'])).toEqual({
      flujo: 'RT',
      fecha: '2026-11-10',
    });
    expect(elegirFecha([sim('RE', '2026-11-12'), sim('RT', '2026-11-10')], ['RE', 'RT'])).toEqual({
      flujo: 'RE',
      fecha: '2026-11-12',
    });
    // Sin ninguna fecha, la fila se queda con el de siempre
    expect(elegirFecha([sim('RE', null), sim('RT', null)], ['RE', 'RT'])).toEqual({ flujo: 'RT', fecha: null });
  });

  it('sin prioridad, la primera fecha de todas sus simulaciones', () => {
    expect(elegirFecha([sim('S', '2026-11-12'), sim('S', '2026-11-11')])).toEqual({ flujo: 'S', fecha: '2026-11-11' });
  });

  it('la fecha más repetida, como MODA: Paquetería Lima con sus cuatro subflujos', () => {
    expect(moda(['2026-11-10', '2026-11-11', '2026-11-11', '2026-11-11'])).toBe('2026-11-11');
    expect(moda([null, null])).toBeNull();
  });
});

describe('Receta "simulada"', () => {
  const pickup = definicionDe('pickup_lima');
  const sts = definicionDe('sts_lima');

  it('Pickup RT mira el picking del día ANTERIOR: San Isidro, 66 de 230', () => {
    const f = filaSimulada(
      pickup,
      'San Isidro',
      entradas({
        simulaciones: [sim('RE', null), sim('RT', '2026-11-10')],
        agendas: [
          agenda('picking', { codigo: '20027', servicio: 'RT' }, [
            { agenda: 'Agenda RT', servicio: 'RT', dias: [dia('2026-11-09', 230, 66), dia('2026-11-10', 230, 10)] },
          ]),
          agenda('picking', { codigo: '20027', servicio: 'RE' }, [
            { agenda: 'Agenda RE', servicio: 'RE', dias: [dia('2026-11-10', 99, 99)] },
          ]),
        ],
      }),
      HOY,
    );

    expect(f).toMatchObject({
      flujo: 'RT',
      fecha: '2026-11-10',
      unidades: 66,
      capacidad: 230,
      porcentaje: 29,
      estado: 'ok',
    });
    expect(f.detalle.agendas).toHaveLength(1);
    expect(f.detalle.agendas[0]).toMatchObject({ agenda: 'Agenda RT', dia: '2026-11-09' });
  });

  describe('Pickup RT con un feriado en medio: San Borja se entrega el 2-ene y se pickea el 31-dic', () => {
    // El caso real del 2026-12-29: el 1-ene la agenda está cerrada, con asignado -1
    const dias = [
      dia('2026-12-30', 180, 180),
      dia('2026-12-31', 150, 89),
      dia('2027-01-01', -1, 0, false),
      dia('2027-01-02', 88, 13),
    ];
    const sanBorja = (picking?: string | null) =>
      filaSimulada(
        pickup,
        'San Borja',
        entradas({
          simulaciones: [
            sim('RE', null),
            sim('RT', '2027-01-02', picking === undefined ? {} : { traza: { recorrido: [{ picking }] } as never }),
          ],
          agendas: [agenda('picking', { codigo: '20074', servicio: 'RT' }, [{ agenda: 'RT', servicio: 'RT', dias }])],
        }),
        '2026-12-29',
      );
    const bien = { fecha: '2027-01-02', unidades: 89, capacidad: 150, porcentaje: 59 };

    it('usa el día de picking del recorrido de la simulación', () => {
      const f = sanBorja('31/12/2026');
      expect(f).toMatchObject(bien);
      expect(f.detalle.agendas[0]).toMatchObject({ dia: '2026-12-31', activo: true });
    });

    it('el simulador manda, aunque haya un día abierto más cercano a la entrega', () => {
      expect(sanBorja('30/12/2026')).toMatchObject({ unidades: 180, capacidad: 180 });
    });

    it('sin ese dato, o si no tiene sentido, el último día abierto antes de la entrega', () => {
      for (const picking of [undefined, null, '—', '05/01/2027']) expect(sanBorja(picking)).toMatchObject(bien);
    });
  });

  it('Site to Store mira la recepción del mismo día: San Borja ST el 12, 34 de 140', () => {
    const f = filaSimulada(
      sts,
      'San Borja',
      entradas({
        simulaciones: [sim('ST', '2026-11-12')],
        agendas: [
          agenda('recepcion', { codigo: '20089' }, [
            { agenda: 'Recepción ST', servicio: 'ST', dias: [dia('2026-11-12', 140, 34)] },
            { agenda: 'Recepción SS', servicio: 'SS', dias: [dia('2026-11-12', 50, 1)] },
          ]),
        ],
      }),
      HOY,
    );
    // Sin servicio en el ítem, de la oficina se queda la agenda del flujo
    expect(f).toMatchObject({ flujo: 'ST', unidades: 34, capacidad: 140, porcentaje: 24 });
  });

  it('en despacho la zona suma todas sus agendas, como el Excel', () => {
    const f = filaSimulada(
      definicionDe('dd_troncal'),
      'BT. F.E. Ica',
      entradas({
        simulaciones: [sim('S', '2026-11-12')],
        agendas: [
          agenda('despacho', { codigo: '1480', zona: 'BT. F.E. Ica' }, [
            { agenda: 'Agenda 1', servicio: 'S', zona: 'BT. F.E. Ica', dias: [dia('2026-11-12', 120, 5)] },
            { agenda: 'Agenda 2', servicio: 'S', zona: 'BT. F.E. Ica', dias: [dia('2026-11-12', 80, 3)] },
          ]),
        ],
      }),
      HOY,
    );
    expect(f).toMatchObject({ unidades: 8, capacidad: 200, porcentaje: 4 });
  });

  it('en picking, un ítem que encaja con varias agendas no se suma: dice cuáles y qué escribir', () => {
    const f = filaSimulada(
      definicionDe('dd_lima'),
      'X',
      entradas({
        simulaciones: [sim('S', '2026-11-11')],
        agendas: [
          agenda('picking', { codigo: '20026', servicio: 'RC' }, [
            { agenda: 'RC 1', servicio: 'RC', dias: [dia('2026-11-11', 100, 1)] },
            { agenda: 'RC 2', servicio: 'RC', dias: [dia('2026-11-11', 100, 1)] },
          ]),
        ],
      }),
      HOY,
    );
    expect(f.capacidad).toBeNull();
    expect(f.detalle.avisos.join(' ')).toMatch(/encajan 2 agendas .*«RC 1».*escribe en "agenda"/);
  });

  it('un cupo a mano da la capacidad de ese día de la semana; las unidades quedan para el Oracle', () => {
    // 2026-11-11 es miércoles
    const f = filaSimulada(
      definicionDe('dd_lima'),
      'Big Ticket Lima',
      entradas({
        simulaciones: [sim('S', '2026-11-11')],
        fijas: [{ semana: [400, 400, 280, 280, 280, 280, 0], ajustes: {} }],
      }),
      HOY,
    );
    expect(f).toMatchObject({ capacidad: 280, unidades: null, porcentaje: null, leadTime: { etiqueta: '48' } });
  });

  it('un ajuste por fecha manda solo ese día: el mismo día de la semana siguiente vuelve al de siempre (2026-12-13)', () => {
    const fija = { semana: [400, 400, 280, 280, 280, 280, 0], ajustes: { '2026-11-11': 500 } };
    const dd = definicionDe('dd_lima');
    const ese = filaSimulada(
      dd,
      'Big Ticket Lima',
      entradas({ simulaciones: [sim('S', '2026-11-11')], fijas: [fija] }),
      HOY,
    );
    expect(ese.capacidad).toBe(500);
    expect(ese.detalle.capacidadFija).toBe(500);
    expect(ese.detalle.avisos).toContain('Cupo ajustado para el 11-nov: 500 (el de cada miércoles es 280).');
    // 2026-11-18 también es miércoles: sin ajuste, el de cada semana
    const siguiente = filaSimulada(
      dd,
      'Big Ticket Lima',
      entradas({ simulaciones: [sim('S', '2026-11-18')], fijas: [fija] }),
      HOY,
    );
    expect(siguiente.capacidad).toBe(280);
    expect(siguiente.detalle.avisos.join(' ')).not.toMatch(/ajustado/);
  });

  it('da el cupo de cada uno de los 14 días desde hoy, con sus ajustes, aunque la fila no tenga fecha (2026-12-14)', () => {
    const fijas: EntradasFilaG12['fijas'] = [
      { semana: [400, 400, 280, 280, 280, 280, 0], ajustes: { '2026-11-11': 500 } },
      { semana: [10, 10, 10, 10, 10, 10, 10], ajustes: {} },
    ];
    const dd = definicionDe('dd_lima');
    const f = filaSimulada(dd, 'Big Ticket Lima', entradas({ simulaciones: [sim('S', '2026-11-10')], fijas }), HOY);
    const cupos = f.cuposPorFecha!;
    expect(Object.keys(cupos)).toHaveLength(14);
    expect(Object.keys(cupos)[0]).toBe(HOY);
    expect(Object.keys(cupos).at(-1)).toBe('2026-11-22');
    expect(cupos['2026-11-09']).toBe(410); // lunes
    expect(cupos['2026-11-11']).toBe(510); // el ajuste, solo ese miércoles
    expect(cupos['2026-11-15']).toBe(10); // domingo
    expect(cupos['2026-11-18']).toBe(290); // el miércoles siguiente, el de siempre

    const off = filaSimulada(dd, 'Big Ticket Lima', entradas({ simulaciones: [sim('S', null)], fijas }), HOY);
    expect(off.capacidad).toBe(0);
    expect(off.cuposPorFecha?.['2026-11-11']).toBe(510);
    // Una fila con agenda no es de cupo a mano: no lo trae
    expect(
      filaSimulada(dd, 'X', entradas({ simulaciones: [sim('S', '2026-11-10')] }), HOY).cuposPorFecha,
    ).toBeUndefined();
  });

  it('al leer, el cupo por fecha sale de la configuración de ahora, aunque el cuadro se generara antes', () => {
    const dd = definicionDe('dd_lima');
    // Generado sin cupo por fecha (un cuadro de antes del 2026-12-14)
    const viejo = { ...filaSimulada(dd, 'Big Ticket Lima', entradas({ simulaciones: [sim('S', '2026-11-10')] }), HOY) };
    const total = { ...viejo, nombre: 'Total', esTotal: true };
    const comp = {
      clave: 'dd_lima' as const,
      titulo: 'DD',
      receta: 'simulada' as const,
      filas: [total, viejo],
      total: totalDe([viejo]),
    };
    const leido = conCuposPorFecha(
      comp,
      {
        clave: 'dd_lima',
        filas: [{ nombre: 'Total', suma: ['Big Ticket Lima'] }, { nombre: 'Big Ticket Lima' }],
        bloques: [
          { tipo: 'simulacion', items: [{ fila: 'Big Ticket Lima', campos: {} }] },
          {
            tipo: 'capacidad',
            items: [
              {
                fila: 'Big Ticket Lima',
                campos: { lun: 350, mar: 350, mie: 350, jue: 350, vie: 350, sab: 350, dom: 0 },
                ajustes: { '2026-11-09': 570 },
              },
            ],
          },
        ],
      },
      HOY,
    );
    expect(leido.filas[1].cuposPorFecha?.['2026-11-09']).toBe(570);
    expect(leido.filas[1].cuposPorFecha?.['2026-11-10']).toBe(350);
    expect(leido.filas[1].cuposPorFecha?.['2026-11-15']).toBe(0);
    // La fila de total no lo trae, y lo demás no cambia
    expect(leido.filas[0].cuposPorFecha).toBeUndefined();
    expect(leido.filas[1].capacidad).toBe(viejo.capacidad);
    // Sin cupos a mano en la configuración, el cuadro tal cual
    expect(conCuposPorFecha(comp, undefined, HOY)).toBe(comp);
  });

  it('con varios cupos en la fila, cada uno con el suyo: uno ajustado y otro de siempre se suman', () => {
    const f = filaSimulada(
      definicionDe('dd_lima'),
      'Big Ticket Lima',
      entradas({
        simulaciones: [sim('S', '2026-11-11')],
        fijas: [
          { semana: [0, 0, 100, 0, 0, 0, 0], ajustes: { '2026-11-11': 150 } },
          { semana: [0, 0, 40, 0, 0, 0, 0], ajustes: { '2026-11-12': 999 } },
        ],
      }),
      HOY,
    );
    expect(f.capacidad).toBe(190);
  });

  it('sin fecha la fila sale OFF y a cero, y con todas las simulaciones fallidas, en error', () => {
    const off = filaSimulada(
      definicionDe('sfs'),
      'SFS Ica',
      entradas({
        simulaciones: [sim('DT', null, { mensaje: 'No se encuentran agendas' })],
        agendas: [agenda('despacho', { codigo: '1170' }, [{ agenda: 'A', servicio: 'DT', dias: [] }])],
      }),
      HOY,
    );
    expect(off).toMatchObject({ estado: 'off', fecha: null, unidades: 0, capacidad: 0, porcentaje: 0 });

    const fallo = filaSimulada(
      definicionDe('sfs'),
      'SFS Ica',
      entradas({ simulaciones: [sim('DT', null, { error: 'No existe el operador 9999' })] }),
      HOY,
    );
    expect(fallo.estado).toBe('error');
    expect(fallo.detalle.avisos).toContain('DT: No existe el operador 9999');
  });

  it('una fila sin ítems sale "sin configurar"', () => {
    expect(filaSimulada(definicionDe('sfs'), 'Nueva', entradas({}), HOY).estado).toBe('sin_configurar');
  });
});

describe('Receta "primer día"', () => {
  const s2s = definicionDe('store_to_store');
  const picking = (dias: DiaG12[]) => [
    agenda('picking', { codigo: '20027', servicio: 'SS' }, [{ agenda: 'SS', servicio: 'SS', dias }]),
  ];

  it('el primer día activo y con cupo en los próximos diez: San Isidro el 11, 125 de 140', () => {
    const f = filaPrimerDia(
      s2s,
      'San Isidro',
      entradas({
        agendas: picking([
          dia('2026-11-08', 140, 0),
          dia('2026-11-09', 140, 140),
          dia('2026-11-10', 140, 10, false),
          dia('2026-11-11', 140, 125),
        ]),
      }),
      HOY,
    );
    expect(f).toMatchObject({ fecha: '2026-11-11', unidades: 125, capacidad: 140, porcentaje: 89, estado: 'ok' });
  });

  it('sin ninguno en diez días, APAGADO a cero', () => {
    const f = filaPrimerDia(
      s2s,
      'Jockey Plaza',
      entradas({ agendas: picking([dia('2026-11-09', 0, 0), dia('2026-11-25', 100, 0)]) }),
      HOY,
    );
    expect(f).toMatchObject({ fecha: null, estado: 'apagado', unidades: 0, capacidad: 0, porcentaje: 0 });
  });

  it('SE express solo cuenta de lunes a viernes', () => {
    const sabado = '2026-11-14';
    const f = filaPrimerDia(
      definicionDe('se_express'),
      'CD PICK - SE',
      entradas({ agendas: picking([dia(sabado, 100, 0)]) }),
      sabado,
    );
    expect(f).toMatchObject({ estado: 'off', fecha: null });
  });
});

describe('Totales y resumen', () => {
  it('una fila de total suma las suyas con la fecha más repetida: Paquetería Lima, capacidad 1550', () => {
    const dd = definicionDe('dd_lima');
    const fijo = (n: number) => [{ semana: [n, n, n, n, n, n, n], ajustes: {} }];
    const e = new Map<string, EntradasFilaG12>([
      ['Centralizado MailAmericas', entradas({ simulaciones: [sim('S', '2026-11-10')], fijas: fijo(800) })],
      ['Centralizado URBANO', entradas({ simulaciones: [sim('S', '2026-11-11')], fijas: fijo(500) })],
      ['Centralizado FLOTA Ñ', entradas({ simulaciones: [sim('S', '2026-11-11')], fijas: fijo(150) })],
      ['Courrier Lima Periferia', entradas({ simulaciones: [sim('S', '2026-11-11')], fijas: fijo(100) })],
    ]);
    const filas = calcularFilas(
      dd,
      [
        {
          nombre: 'Paquetería Lima Total',
          suma: ['Centralizado MailAmericas', 'Centralizado URBANO', 'Centralizado FLOTA Ñ', 'Courrier Lima Periferia'],
        },
        { nombre: 'Centralizado MailAmericas' },
        { nombre: 'Centralizado URBANO' },
        { nombre: 'Centralizado FLOTA Ñ' },
        { nombre: 'Courrier Lima Periferia' },
      ],
      e,
      HOY,
    );

    expect(filas[0]).toMatchObject({
      esTotal: true,
      fecha: '2026-11-11',
      capacidad: 1550,
      unidades: null,
      leadTime: { etiqueta: '48' },
    });
    // El total del cuadro no cuenta dos veces la fila de total
    expect(totalDe(filas).capacidad).toBe(1550);
  });

  it('el total de SFS suma sus filas: 820 y no los 675 del Excel', () => {
    const capacidades = [30, 20, 20, 30, 10, 50, 75, 60, 125, 125, 80, 100, 75, 10, 10];
    const filas = capacidades.map(
      (c, i) => ({ nombre: `SFS ${i}`, esTotal: false, unidades: 1, capacidad: c }) as never,
    );
    expect(totalDe(filas)).toMatchObject({ capacidad: 820, unidades: 15 });
  });

  it('el resumen suma cuadros o filas y avisa si a alguna parte le faltan unidades', () => {
    const comp = (
      clave: string,
      unidades: number | null,
      capacidad: number,
      filas: Array<Record<string, unknown>> = [],
    ) =>
      ({
        clave,
        titulo: clave,
        receta: 'simulada',
        filas,
        total: { unidades, capacidad, porcentaje: null },
      }) as unknown as ComponenteReporteG12;
    const r = calcularResumen(
      [
        {
          nombre: 'Despacho a domicilio',
          partes: [{ componente: 'dd_lima', fila: 'Paquetería Lima Total' }, { componente: 'sfs' }],
        },
        { nombre: 'Retiro cercano', partes: [{ componente: 'retiro_cercano' }] },
      ],
      [
        comp('dd_lima', null, 1550, [{ nombre: 'Paquetería Lima Total', unidades: null, capacidad: 1550 }]),
        comp('sfs', 413, 820),
        comp('retiro_cercano', 361, 369),
      ],
    );
    expect(r.lineas[0]).toMatchObject({ unidades: 413, capacidad: 2370, incompleta: true });
    expect(r.lineas[1]).toMatchObject({ unidades: 361, capacidad: 369, porcentaje: 98, incompleta: false });
    expect(r.total).toMatchObject({ unidades: 774, capacidad: 2739, incompleta: true });
  });
});

describe('Las agendas de una fila', () => {
  it('un ítem de otro servicio que el del flujo no cuenta', () => {
    const items = [
      agenda('picking', { codigo: '1', servicio: 'RT' }, [{ agenda: 'RT', servicio: 'RT', dias: [] }]),
      agenda('picking', { codigo: '1', servicio: 'RE' }, [{ agenda: 'RE', servicio: 'RE', dias: [] }]),
    ];
    expect(agendasDeLaFila(items, 'RE').map((x) => x.agenda?.agenda)).toEqual(['RE']);
  });

  it('un ítem que no encontró su agenda se dice con el motivo', () => {
    const r = agendasDeLaFila([agenda('picking', { codigo: '1' }, [], 'El almacén 1 no tiene agendas')], null);
    expect(r[0]).toMatchObject({ agenda: null, aviso: 'El almacén 1 no tiene agendas' });
  });
});

describe('Las unidades del Oracle en Despacho domicilio (el SUMIFS del Excel)', () => {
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
  const comp = () => ({
    clave: 'dd_lima' as const,
    titulo: 'Despacho domicilio',
    receta: 'simulada' as const,
    filas: [
      { ...fila('Paquetería Lima Total', '2026-11-12', 1100), esTotal: true },
      fila('Centralizado MailAmericas', '2026-11-12', 600),
      fila('Centralizado URBANO', '2026-11-13', 500),
      fila('Big Ticket Lima', '2026-11-13', 280, 61),
      fila('SAME DAY', null, 0),
    ],
    total: { unidades: null, capacidad: 1380, porcentaje: null },
  });
  const config = [
    { nombre: 'Paquetería Lima Total', suma: ['Centralizado MailAmericas', 'Centralizado URBANO'] },
    { nombre: 'Centralizado MailAmericas' },
    { nombre: 'Centralizado URBANO' },
    { nombre: 'Big Ticket Lima' },
    { nombre: 'SAME DAY' },
  ];

  it('cada fila suma su SUB_FLUJO en su fecha; sin coincidencia o sin fecha, 0; el total se vuelve a sumar', () => {
    const r = aplicarUnidadesOracle(
      comp(),
      config,
      [
        { fecha: '2026-11-12', subFlujo: 'Centralizado MailAmericas', unidades: 600 },
        { fecha: '2026-11-12', subFlujo: 'Centralizado MailAmericas', unidades: 83 },
        { fecha: '2026-11-12', subFlujo: 'Centralizado URBANO', unidades: 999 },
        { fecha: '2026-11-13', subFlujo: 'centralizado  urbano ', unidades: 202 },
        { fecha: '2026-11-13', subFlujo: 'SD_RM - 1er Turno', unidades: 40 },
      ],
      'carga del 11/11 08:31',
    );

    expect(r.filas.map((f) => [f.nombre, f.unidades, f.porcentaje])).toEqual([
      ['Paquetería Lima Total', 885, 80],
      ['Centralizado MailAmericas', 683, 114],
      ['Centralizado URBANO', 202, 40],
      // La que ya tenía unidades (de una agenda) no se toca
      ['Big Ticket Lima', 61, null],
      ['SAME DAY', 0, null],
    ]);
    expect(r.total).toEqual({ unidades: 946, capacidad: 1380, porcentaje: 69 });
    expect(r.filas[1].detalle.avisos).toEqual([
      'Unidades del Oracle (carga del 11/11 08:31): suma «Centralizado MailAmericas».',
    ]);
    expect(r.filas[1].subFlujosOracle).toEqual(['Centralizado MailAmericas']);
    // SAME DAY encaja con "SD_RM - 1er Turno" por defecto, pero sin fecha no suma nada
    expect(r.filas[4]).toMatchObject({ unidades: 0, subFlujosOracle: ['SD_RM - 1er Turno'] });
  });

  it('90 MIN y SAME DAY toman sus sub-flujos por defecto; la configuración manda, y "*" es un prefijo', () => {
    const filas = () => ({
      ...comp(),
      filas: [
        fila('90 MIN', '2026-11-14', 90),
        fila('SAME DAY', '2026-11-14', 300),
        fila('Courrier Lima Periferia', '2026-11-14', 100),
      ],
    });
    const unidades = [
      { fecha: '2026-11-14', zona: '0. EX_TIENDAS', subFlujo: 'Serv. 90min', unidades: 3 },
      { fecha: '2026-11-14', zona: '1. SAME DAY', subFlujo: 'SD_RM - 1er Turno', unidades: 53 },
      { fecha: '2026-11-14', zona: '1. SAME DAY', subFlujo: 'SD_RM - 2do Turno', unidades: 7 },
      { fecha: '2026-11-15', zona: '1. SAME DAY', subFlujo: 'SD_RM - 1er Turno', unidades: 99 },
      { fecha: '2026-11-14', zona: '2. PAQUETERIA_RM', subFlujo: 'Courrier Lima Periferia', unidades: 22 },
      { fecha: '2026-11-14', zona: 'MK', subFlujo: 'Courrier Lima Periferia', unidades: 2 },
    ];

    const porDefecto = aplicarUnidadesOracle(filas(), [], unidades, 'x');
    expect(porDefecto.filas.map((f) => [f.nombre, f.unidades])).toEqual([
      ['90 MIN', 3],
      ['SAME DAY', 60],
      ['Courrier Lima Periferia', 24],
    ]);
    expect(porDefecto.filas[1].subFlujosOracle).toEqual(['SD_RM - 1er Turno', 'SD_RM - 2do Turno']);

    // Lo configurado reemplaza al valor por defecto (aquí, solo el 1er turno)
    const configurado = aplicarUnidadesOracle(
      filas(),
      [{ nombre: 'SAME DAY', oracle: ['sd_rm - 1ER turno'] }],
      unidades,
      'x',
    );
    expect(configurado.filas[1].unidades).toBe(53);
    expect(configurado.filas[1].detalle.avisos.at(-1)).toBe('Unidades del Oracle (x): suma «SD_RM - 1er Turno».');
  });

  it('los sub-flujos de la carga que no suma ninguna fila (un Excel con la consulta de antes del 15/11)', () => {
    const filas = [
      { nombre: 'Paquetería Lima Total', esTotal: true },
      { nombre: 'Centralizado MailAmericas' },
      { nombre: 'Centralizado SHARF' },
      { nombre: 'Courrier Lima Periferia' },
      { nombre: 'SAME DAY' },
      { nombre: '90 MIN' },
    ];
    const config = [
      {
        nombre: 'Paquetería Lima Total',
        suma: ['Centralizado MailAmericas', 'Centralizado SHARF', 'Courrier Lima Periferia'],
      },
    ];
    const sueltos = subFlujosSinFila(filas, config, [
      { fecha: '2026-11-16', subFlujo: 'Centralizado MailAmericas', unidades: 204 },
      { fecha: '2026-11-16', subFlujo: 'Centralizado URBANO', unidades: 50 },
      { fecha: '2026-11-17', subFlujo: 'Centralizado URBANO', unidades: 9 },
      { fecha: '2026-11-16', subFlujo: 'Centralizado FLOTA Ñ', unidades: 12 },
      { fecha: '2026-11-16', subFlujo: 'SD_RM - 2do Turno', unidades: 4 },
      { fecha: '2026-11-16', subFlujo: 'Serv. 90min', unidades: 3 },
      // El ELSE de la consulta (solo la jornada) no es un flujo: no se avisa
      { fecha: '2026-11-16', subFlujo: 'S', unidades: 7 },
    ]);
    expect(sueltos).toEqual([
      { subFlujo: 'Centralizado URBANO', unidades: 59 },
      { subFlujo: 'Centralizado FLOTA Ñ', unidades: 12 },
    ]);
  });

  it('una fila cuyo sub-flujo no está en la carga lo dice', () => {
    const r = aplicarUnidadesOracle({ ...comp(), filas: [fila('Nueva fila', '2026-11-14', 10)] }, [], [], 'x');
    expect(r.filas[0]).toMatchObject({ unidades: 0, subFlujosOracle: [] });
    expect(r.filas[0].detalle.avisos.at(-1)).toBe('Unidades del Oracle (x): no hay ningún SUB_FLUJO «Nueva fila».');
  });
});

describe('Simular SE según su agenda de recepción', () => {
  const se = (dias: DiaG12[], nombre = 'Recepción SE') => ({ agenda: nombre, servicio: 'SE', dias });

  it('abierta hoy y con cupo: se simula; mañana no cuenta', () => {
    expect(permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, [se([dia(HOY, 40, 10)])])], 'SE', HOY)).toEqual({
      simular: true,
    });
    expect(
      permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, [se([dia('2026-11-10', 40, 0)])])], 'SE', HOY),
    ).toEqual({
      simular: false,
      motivo: 'No se simuló: la agenda de recepción SE «Recepción SE» no tiene el día de hoy',
    });
  });

  it('cerrada o llena: no; con dos agendas basta con que una tenga cupo', () => {
    expect(
      permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, [se([dia(HOY, 40, 0, false)])])], 'SE', HOY),
    ).toEqual({
      simular: false,
      motivo: 'No se simuló: la agenda de recepción SE «Recepción SE» está cerrada hoy',
    });
    const dos = [se([dia(HOY, 20, 20)], 'A'), se([dia(HOY, 20, 5)], 'B')];
    expect(permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, dos)], 'SE', HOY)).toEqual({ simular: true });
    expect(
      permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, [dos[0], se([dia(HOY, 9, 9)], 'C')])], 'SE', HOY),
    ).toEqual({
      simular: false,
      motivo:
        'No se simuló: la agenda de recepción SE «A» no tiene capacidad hoy (ocupado 20 de 20) (ni las otras 1 de SE)',
    });
  });

  it('sin agenda SE en la fila, o sin poder leerla: se simula como siempre', () => {
    expect(permisoPorAgenda([], 'SE', HOY)).toBeNull();
    expect(
      permisoPorAgenda([agenda('recepcion', { servicio: 'ST' }, [se([dia(HOY, 0, 0, false)])])], 'SE', HOY),
    ).toBeNull();
    expect(permisoPorAgenda([agenda('recepcion', { servicio: 'SE' }, [], 'La API falló')], 'SE', HOY)).toBeNull();
    // Un ítem sin servicio trae todas las agendas de la oficina: se mira solo la SE
    const todas = [{ agenda: 'ST', servicio: 'ST', dias: [dia(HOY, 50, 0)] }, se([dia(HOY, 10, 10)])];
    expect(permisoPorAgenda([agenda('recepcion', { codigo: '20031' }, todas)], 'SE', HOY)).toMatchObject({
      simular: false,
    });
  });
});
