import { describe, expect, it } from 'vitest';
import { completar, cuadrosCambiados } from '../../../src/reportes/g12/configuracion-g12.service.js';
import {
  aplicarUnidadesOracle,
  filaSimulada,
  subFlujosSinFila,
  SUCURSALES_BT_LIMA,
} from '../../../src/reportes/g12/g12.calculo.js';
import { CLAVES_COMPONENTES, definicionDe, FILAS_DD_COURIER_BT } from '../../../src/reportes/g12/g12.componentes.js';
import { configuracionVacia, normalizarConfiguracion } from '../../../src/reportes/g12/g12.validacion.js';
import type {
  AgendaSolicitudG12,
  ComponenteG12,
  ConfiguracionG12,
} from '../../../src/reportes/g12/interfaces/g12.interface.js';

/**
 * La pestaña "Por CD" (2026-12-11): CD Villa El Salvador arriba y CD Aldeas
 * abajo. Lo que necesita del backend: la Site to store GV (SG), con su propio
 * apartado en la configuración y propuesta con la ST y las Solicitudes mientras
 * no se guarda, y el BT Lima por sucursal.
 */

const simSt = (fila: string, operador: string, distrito: string) => ({
  fila,
  campos: { servicio: 'ST', metodo: 'RT', operador, almacen: '20026', region: 'Lima', provincia: 'Lima', distrito },
});
const recepcionSg = (nombre: string, codigo: string, cluster: 'LIMA' | 'PROVINCIA' = 'LIMA'): AgendaSolicitudG12 => ({
  tipo: 'recepcion',
  cluster,
  nombre,
  ventana: cluster === 'LIMA' ? 'recepcion_lima' : 'recepcion_provincia',
  campos: { codigo, servicio: 'SG' },
});

/** Una configuración guardada antes de la Site to store GV: no trae sus cuadros */
function configuracion(stLima: ComponenteG12, agendas: AgendaSolicitudG12[]): ConfiguracionG12 {
  const base = configuracionVacia();
  return {
    ...base,
    componentes: base.componentes
      .filter((c) => !c.clave.startsWith('sg_') && !['dd_courier_bt', 'picking_aldeas'].includes(c.clave))
      .map((c) => (c.clave === 'sts_lima' ? stLima : c)),
    solicitudes: { umbrales: { picking: 0.5, recepcion: 0.6, despacho: 0.6 }, ventanas: {} as never, agendas },
  };
}

const stLima: ComponenteG12 = {
  clave: 'sts_lima',
  filas: [{ nombre: 'San Borja' }, { nombre: 'Breña' }, { nombre: 'Chorrillos' }],
  bloques: [
    {
      tipo: 'simulacion',
      items: [
        { ...simSt('Breña', '20048', 'Lima'), campos: { ...simSt('Breña', '20048', 'Lima').campos, servicio: 'SE' } },
      ],
    },
    {
      tipo: 'simulacion',
      items: [
        simSt('San Borja', '20074', 'Pucusana'),
        simSt('Breña', '20048', 'Lima'),
        simSt('Chorrillos', '20021', 'La Molina'),
      ],
    },
    { tipo: 'recepcion', items: [{ fila: 'San Borja', campos: { codigo: '20074', servicio: 'ST' } }] },
  ],
};

describe('Site to store GV (SG): su apartado en la configuración', () => {
  const sgDe = (c: ConfiguracionG12, clave = 'sg_lima') => c.componentes.find((x) => x.clave === clave)!;

  it('son dos cuadros configurables más, con simulación y recepción', () => {
    expect(CLAVES_COMPONENTES).toEqual(expect.arrayContaining(['sg_lima', 'sg_provincia']));
    expect(configuracionVacia().componentes.map((c) => c.clave)).toContain('sg_provincia');
    expect(definicionDe('sg_lima')).toMatchObject({
      titulo: 'Site to store GV (SG) - Lima',
      tipos: ['simulacion', 'recepcion'],
      prioridad: ['SG'],
    });
  });

  it('una configuración guardada sin la SG la trae propuesta: las tiendas con recepción SG, en el orden de la ST, con la simulación ST cambiada a SG', () => {
    const config = completar(
      configuracion(stLima, [
        recepcionSg('Chorrillos', '20021'),
        recepcionSg('Primavera', '20023'),
        recepcionSg('San Borja', '20074'),
        recepcionSg('Arequipa', '20062', 'PROVINCIA'),
      ]),
    );
    const sg = sgDe(config);

    // San Borja y Chorrillos en el orden de la ST; Primavera no está en la ST: al final. Breña no tiene SG
    expect(sg.filas.map((f) => f.nombre)).toEqual(['San Borja', 'Chorrillos', 'Primavera']);
    const [simulacion, recepcion] = sg.bloques;
    expect(simulacion.tipo).toBe('simulacion');
    expect(simulacion.items).toEqual([
      { fila: 'San Borja', campos: { ...simSt('', '20074', 'Pucusana').campos, servicio: 'SG' } },
      { fila: 'Chorrillos', campos: { ...simSt('', '20021', 'La Molina').campos, servicio: 'SG' } },
    ]);
    // La SE de Breña no se copia: la SG es como la ST
    expect(recepcion.tipo).toBe('recepcion');
    expect(recepcion.items.map((i) => i.campos)).toEqual([
      { codigo: '20074', servicio: 'SG' },
      { codigo: '20021', servicio: 'SG' },
      { codigo: '20023', servicio: 'SG' },
    ]);
    expect(sgDe(config, 'sg_provincia').filas).toEqual([{ nombre: 'Arequipa' }]);
    // La propuesta pasa la validación tal cual: se guarda con "Guardar"
    // (sin el resumen por defecto, que nombra filas de DD Lima que esta prueba no tiene)
    expect(normalizarConfiguracion({ ...config, resumen: [] }).errores).toEqual([]);
  });

  it('una vez guardada, se queda como está: aunque sea vacía, o aunque cambien la ST o las Solicitudes', () => {
    const vacia = { ...configuracion(stLima, [recepcionSg('San Borja', '20074')]) };
    vacia.componentes = [...vacia.componentes, { clave: 'sg_lima', filas: [], bloques: [] }];
    expect(sgDe(completar(vacia))).toEqual({ clave: 'sg_lima', filas: [], bloques: [] });

    const propia: ComponenteG12 = {
      clave: 'sg_lima',
      filas: [{ nombre: 'Chorrillos' }],
      bloques: [
        {
          tipo: 'recepcion',
          items: [{ fila: 'Chorrillos', campos: { codigo: '20021', servicio: 'SG', agenda: 'Mi agenda SG' } }],
        },
      ],
    };
    const guardada = { ...vacia, componentes: [...vacia.componentes.filter((c) => c.clave !== 'sg_lima'), propia] };
    expect(sgDe(completar(guardada))).toEqual(propia);
  });

  it('se configura como los demás: sus ítems se validan y admite la muestra', () => {
    const { configuracion: limpia, errores } = normalizarConfiguracion({
      componentes: [
        {
          clave: 'sg_lima',
          filas: [{ nombre: 'Chorrillos' }],
          bloques: [
            {
              tipo: 'simulacion',
              muestra: true,
              items: [{ fila: 'Chorrillos', campos: { ...simSt('', '20021', 'La Molina').campos, servicio: 'sg' } }],
            },
            { tipo: 'recepcion', items: [{ fila: 'Chorrillos', campos: { codigo: '20021', servicio: 'sg' } }] },
            { tipo: 'picking', items: [] },
          ],
        },
      ],
    });
    // Picking no es un tipo de la SG
    expect(errores.length).toBe(1);
    expect(errores[0]).toMatch(/picking/i);
    const sg = limpia.componentes.find((c) => c.clave === 'sg_lima')!;
    expect(sg.bloques[0]).toMatchObject({ muestra: true, items: [{ campos: { servicio: 'SG' } }] });
  });

  it('la SG da la fecha con la SG y mide su recepción SG ese día', () => {
    const def = definicionDe('sg_lima');
    const fila = filaSimulada(
      def,
      'San Borja',
      {
        simulaciones: [{ servicio: 'SG', fecha: '2026-12-14', pedido: { servicio: 'SG' } }],
        agendas: [
          {
            tipo: 'recepcion',
            pedido: { codigo: '20074', servicio: 'SG' },
            agendas: [
              {
                agenda: 'Agenda Recepción 20074 SG',
                servicio: 'SG',
                dias: [{ fecha: '2026-12-14', activo: true, asignado: 80, ocupado: 20, disponible: 60 }],
              },
            ],
          },
        ],
        fijas: [],
      },
      '2026-12-11',
    );
    expect(fila).toMatchObject({ flujo: 'SG', fecha: '2026-12-14', unidades: 20, capacidad: 80, porcentaje: 25 });
  });

  it('guardar la SG propuesta sin tocarla no olvida lo generado; cambiarla, sí', () => {
    const antes = configuracion(stLima, [recepcionSg('San Borja', '20074')]);
    const igual = completar(antes);
    expect(cuadrosCambiados(antes, igual)).toEqual([]);
    const cambiada = structuredClone(igual);
    cambiada.componentes.find((c) => c.clave === 'sg_lima')!.bloques[1].items[0].campos.agenda = 'Otra agenda SG';
    expect(cuadrosCambiados(antes, cambiada)).toEqual(['sg_lima']);
  });
});

describe('DD Courrier BT: un cuadro con sus 26 OPL (2026-12-11)', () => {
  it('es configurable, como el DD troncal: simulación, despacho y capacidad', () => {
    expect(CLAVES_COMPONENTES).toContain('dd_courier_bt');
    expect(definicionDe('dd_courier_bt')).toMatchObject({
      titulo: 'DD Courrier BT',
      receta: 'simulada',
      tipos: ['simulacion', 'despacho', 'capacidad'],
    });
  });

  it('una configuración guardada sin él lo trae con las 26 filas, en orden y sin ítems', () => {
    const c = completar(configuracion(stLima, []));
    const courier = c.componentes.find((x) => x.clave === 'dd_courier_bt')!;
    expect(courier.filas).toHaveLength(26);
    expect(courier.filas[0]).toEqual({ nombre: '1404 - BT Lima Urbano Perif' });
    expect(courier.filas.at(-1)).toEqual({ nombre: '1920 - BT San Martin Urbano' });
    expect(new Set(FILAS_DD_COURIER_BT).size).toBe(26);
    expect(courier.bloques).toEqual([]);
    // Pasa la validación tal cual: se guarda con "Guardar"
    expect(normalizarConfiguracion({ ...c, resumen: [] }).errores).toEqual([]);
  });

  it('una vez guardado, se queda como esté', () => {
    const base = configuracion(stLima, []);
    const propio = { clave: 'dd_courier_bt' as const, filas: [{ nombre: '1404 - BT Lima Urbano Perif' }], bloques: [] };
    const guardada = { ...base, componentes: [...base.componentes, propio] };
    expect(completar(guardada).componentes.find((x) => x.clave === 'dd_courier_bt')).toEqual(propio);
  });
});

describe('Picking CD Aldeas: jornadas S y SG (2026-12-12)', () => {
  it('es un cuadro de picking que toma el primer día con cupo', () => {
    expect(definicionDe('picking_aldeas')).toMatchObject({ receta: 'primer_dia', tipos: ['picking'] });
  });

  it('sale propuesto con sus dos jornadas en el almacén 20096 y pasa la validación', () => {
    const c = completar(configuracion(stLima, []));
    const picking = c.componentes.find((x) => x.clave === 'picking_aldeas')!;
    expect(picking.filas).toEqual([{ nombre: 'Jornada S' }, { nombre: 'Jornada SG' }]);
    expect(picking.bloques).toEqual([
      expect.objectContaining({
        tipo: 'picking',
        items: [
          { fila: 'Jornada S', campos: { codigo: '20096', servicio: 'S' } },
          { fila: 'Jornada SG', campos: { codigo: '20096', servicio: 'SG' } },
        ],
      }),
    ]);
    expect(normalizarConfiguracion({ ...c, resumen: [] }).errores).toEqual([]);
    // Es una copia: cambiarla no toca la definición
    picking.bloques[0].items[0].campos.servicio = 'X';
    expect(definicionDe('picking_aldeas').bloquesPorDefecto![0].items[0].campos.servicio).toBe('S');
  });
});

describe('El Big Ticket Lima por sucursal (la consulta del Oracle desde el 2026-12-11)', () => {
  const fila = (nombre: string, fecha: string | null, capacidad: number) => ({
    nombre,
    esTotal: false,
    flujo: 'S',
    fecha,
    leadTime: null,
    unidades: null,
    capacidad,
    porcentaje: null,
    estado: 'ok' as const,
    detalle: { simulaciones: [], agendas: [], capacidadFija: capacidad, avisos: [] },
  });
  const comp = (fechaBt: string | null = '2026-12-14') => ({
    clave: 'dd_lima' as const,
    titulo: 'Despacho domicilio',
    receta: 'simulada' as const,
    filas: [fila('Centralizado SHARF', '2026-12-14', 500), fila('Big Ticket Lima', fechaBt, 320)],
    total: { unidades: null, capacidad: 820, porcentaje: null },
  });
  const config = [{ nombre: 'Centralizado SHARF' }, { nombre: 'Big Ticket Lima' }];
  const unidades = [
    { fecha: '2026-12-14', zona: '3. BT_RM', subFlujo: 'Big Ticket Lima 1401', unidades: 120 },
    { fecha: '2026-12-14', zona: '3. BT_RM', subFlujo: 'Big Ticket Lima 1402', unidades: 40 },
    { fecha: '2026-12-14', zona: '3. BT_RM', subFlujo: 'Big Ticket Lima 1801', unidades: 25 },
    { fecha: '2026-12-15', zona: '3. BT_RM', subFlujo: 'Big Ticket Lima 1401', unidades: 999 },
    { fecha: '2026-12-14', zona: '2. PAQUETERIA_RM', subFlujo: 'Centralizado SHARF', unidades: 300 },
  ];

  it('el backend junta las seis sucursales en la fila "Big Ticket Lima", en su fecha', () => {
    expect(SUCURSALES_BT_LIMA).toEqual(['1401', '1402', '1403', '1801', '1802', '1803']);
    const bt = aplicarUnidadesOracle(comp(), config, unidades, 'prueba').filas[1];
    expect(bt).toMatchObject({ unidades: 185, porcentaje: 58 });
    expect(subFlujosSinFila(comp().filas, config, unidades)).toEqual([]);
  });

  it('el detalle trae las seis sucursales siempre, en su orden, y suma lo de la fila', () => {
    const bt = aplicarUnidadesOracle(comp(), config, unidades, 'prueba').filas[1];
    expect(bt.desgloseOracle).toEqual([
      { subFlujo: 'Big Ticket Lima 1401', unidades: 120 },
      { subFlujo: 'Big Ticket Lima 1402', unidades: 40 },
      { subFlujo: 'Big Ticket Lima 1403', unidades: 0 },
      { subFlujo: 'Big Ticket Lima 1801', unidades: 25 },
      { subFlujo: 'Big Ticket Lima 1802', unidades: 0 },
      { subFlujo: 'Big Ticket Lima 1803', unidades: 0 },
    ]);
    expect(bt.desgloseOracle!.reduce((t, d) => t + d.unidades, 0)).toBe(bt.unidades);
    // Las demás filas, solo lo que sumaron
    const sharf = aplicarUnidadesOracle(comp(), config, unidades, 'prueba').filas[0];
    expect(sharf.desgloseOracle).toEqual([{ subFlujo: 'Centralizado SHARF', unidades: 300 }]);
  });

  it('un Excel de carga de antes (todo en "Big Ticket Lima") sigue sumando, y sale aparte en el detalle', () => {
    const viejo = [{ fecha: '2026-12-14', subFlujo: 'Big Ticket Lima', unidades: 210 }];
    const bt = aplicarUnidadesOracle(comp(), config, viejo, 'prueba').filas[1];
    expect(bt.unidades).toBe(210);
    expect(bt.desgloseOracle!.at(-1)).toEqual({ subFlujo: 'Big Ticket Lima', unidades: 210 });
    expect(bt.desgloseOracle!.slice(0, 6).every((d) => d.unidades === 0)).toBe(true);
  });

  it('sin fecha, la fila y su detalle quedan en 0', () => {
    const bt = aplicarUnidadesOracle(comp(null), config, unidades, 'prueba').filas[1];
    expect(bt.unidades).toBe(0);
    expect(bt.desgloseOracle!.map((d) => d.unidades)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
