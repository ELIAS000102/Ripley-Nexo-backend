import { describe, expect, it } from 'vitest';
import { COMPONENTES_G12 } from '../../../src/reportes/g12/g12.componentes.js';

/** Los que se configuran: los derivados (Site to store SG) no se guardan */
const CONFIGURABLES = COMPONENTES_G12.map((c) => c.clave);
import {
  configuracionVacia,
  normalizarConfiguracion,
  sinAjustesVencidos,
} from '../../../src/reportes/g12/g12.validacion.js';

/** Lo que se guarda: limpio, comprobado y con todos los errores de una vez */

const sim = { servicio: 'rt', metodo: 'rt', operador: '20027', region: 'Lima', distrito: 'San Isidro' };

describe('La configuración del G12', () => {
  it('vacía, trae todos los cuadros sin filas y el resumen de siempre', () => {
    const v = configuracionVacia();
    expect(v.componentes.map((c) => c.clave)).toEqual(CONFIGURABLES);
    expect(v.resumen.map((l) => l.nombre)).toEqual(['Despacho a domicilio', 'Retiro en tienda', 'Retiro cercano']);
  });

  it('limpia lo que llega: servicios en mayúsculas, la fila con su nombre exacto y los cuadros que faltan, vacíos', () => {
    const { configuracion, errores } = normalizarConfiguracion({
      componentes: [
        {
          clave: 'pickup_lima',
          filas: [{ nombre: ' San Isidro ' }],
          bloques: [{ tipo: 'simulacion', items: [{ fila: 'san isidro', campos: sim }] }],
        },
      ],
      resumen: [],
    });
    expect(errores).toEqual([]);
    const pickup = configuracion.componentes.find((c) => c.clave === 'pickup_lima')!;
    expect(pickup.filas).toEqual([{ nombre: 'San Isidro' }]);
    expect(pickup.bloques[0].items[0]).toEqual({
      fila: 'San Isidro',
      campos: { ...sim, servicio: 'RT', metodo: 'RT' },
    });
    expect(configuracion.componentes).toHaveLength(CONFIGURABLES.length);
  });

  it('en Site to store no se guarda la muestra: SE decide por la agenda de cada tienda', () => {
    const bloque = (clave: string) => ({
      clave,
      filas: [{ nombre: 'A' }],
      bloques: [{ tipo: 'simulacion', muestra: true, items: [{ fila: 'A', campos: { ...sim, servicio: 'SE' } }] }],
    });
    const { configuracion, errores } = normalizarConfiguracion({
      componentes: [bloque('sts_lima'), bloque('pickup_lima')],
      resumen: [],
    });
    expect(errores).toEqual([]);
    const de = (clave: string) => configuracion.componentes.find((c) => c.clave === clave)!.bloques[0];
    expect(de('sts_lima').muestra).toBeUndefined();
    expect(de('pickup_lima').muestra).toBe(true);
  });

  it('junta todos los errores: fila que no existe, bloque que el cuadro no admite, campos que faltan o sobran', () => {
    const { errores } = normalizarConfiguracion({
      componentes: [
        {
          clave: 'store_to_store',
          filas: [{ nombre: 'San Isidro' }, { nombre: 'san isidro' }],
          bloques: [
            { tipo: 'simulacion', items: [{ fila: 'San Isidro', campos: sim }] },
            {
              tipo: 'picking',
              items: [
                { fila: 'Miraflores', campos: { codigo: '20030' } },
                { fila: 'San Isidro', campos: { servicio: 'SS', colorFavorito: 'azul' } },
              ],
            },
          ],
        },
      ],
    });
    expect(errores.join('\n')).toMatch(/la fila "san isidro" está dos veces/);
    expect(errores.join('\n')).toMatch(/no lleva bloques de simulacion/);
    expect(errores.join('\n')).toMatch(/la fila "Miraflores" no es una fila del cuadro/);
    expect(errores.join('\n')).toMatch(/falta "codigo"/);
    expect(errores.join('\n')).toMatch(/el campo "colorFavorito" no existe/);
  });

  it('un ítem repetido en una fila se rechaza: se sumaría dos veces', () => {
    const item = { fila: 'A', campos: { codigo: '1480', zona: 'BT. F.E. Ica' } };
    const { errores } = normalizarConfiguracion({
      componentes: [
        { clave: 'dd_troncal', filas: [{ nombre: 'A' }], bloques: [{ tipo: 'despacho', items: [item, item] }] },
      ],
    });
    expect(errores.join(' ')).toMatch(/se contaría dos veces/);
  });

  it('una fila de total suma filas del cuadro que no sean totales, y no lleva ítems propios', () => {
    const { errores } = normalizarConfiguracion({
      componentes: [
        {
          clave: 'dd_lima',
          filas: [{ nombre: 'Total', suma: ['A', 'Nada'] }, { nombre: 'A' }, { nombre: 'Otro total', suma: ['Total'] }],
          bloques: [{ tipo: 'capacidad', items: [{ fila: 'Total', campos: { lun: 1 } }] }],
        },
      ],
    });
    expect(errores.join('\n')).toMatch(/suma "Nada", que no es una fila/);
    expect(errores.join('\n')).toMatch(/suma "Total", que también es un total/);
    expect(errores.join('\n')).toMatch(/es una fila de total/);
  });

  it('un cupo a mano necesita al menos un día, en enteros', () => {
    const { errores } = normalizarConfiguracion({
      componentes: [
        {
          clave: 'dd_lima',
          filas: [{ nombre: 'A' }],
          bloques: [
            {
              tipo: 'capacidad',
              items: [
                { fila: 'A', campos: {} },
                { fila: 'A', campos: { lun: -3 } },
              ],
            },
          ],
        },
      ],
    });
    expect(errores.join('\n')).toMatch(/al menos un día de la semana o de una fecha/);
    expect(errores.join('\n')).toMatch(/"lun" tiene que ser un entero/);
  });

  describe('Ajustes por fecha del cupo a mano (2026-12-13)', () => {
    const conAjustes = (
      ajustes: Record<string, unknown>,
      campos: Record<string, unknown> = { lun: 100 },
      tipo = 'capacidad',
    ) =>
      normalizarConfiguracion({
        componentes: [
          {
            clave: 'dd_lima',
            filas: [{ nombre: 'A' }],
            bloques: [{ tipo, items: [{ fila: 'A', campos, ajustes }] }],
          },
        ],
      });
    const item = (r: ReturnType<typeof conAjustes>) =>
      r.configuracion.componentes.find((c) => c.clave === 'dd_lima')!.bloques[0].items[0];

    it('se guardan ordenados y como enteros; uno vacío se quita', () => {
      const r = conAjustes({ '2026-12-16': '1200', '2026-12-15': 1500, '2026-12-17': '' });
      expect(r.errores).toEqual([]);
      expect(item(r).ajustes).toEqual({ '2026-12-15': 1500, '2026-12-16': 1200 });
      expect(Object.keys(item(r).ajustes!)).toEqual(['2026-12-15', '2026-12-16']);
    });

    it('un ítem solo con ajustes vale; sin ninguno no lleva la clave', () => {
      expect(conAjustes({ '2026-12-15': 0 }, {}).errores).toEqual([]);
      expect(item(conAjustes({})).ajustes).toBeUndefined();
    });

    it('fechas que no existen y cupos negativos son errores', () => {
      const { errores } = conAjustes({ '2026-02-30': 5, mañana: 5, '2026-12-15': -1 });
      expect(errores.join('\n')).toMatch(/"2026-02-30" no es una fecha/);
      expect(errores.join('\n')).toMatch(/"mañana" no es una fecha/);
      expect(errores.join('\n')).toMatch(/el cupo del 2026-12-15 tiene que ser un entero/);
    });

    it('solo en el cupo a mano: en otro bloque no se guardan', () => {
      const r = conAjustes({ '2026-12-15': 5 }, { codigo: '1100' }, 'despacho');
      expect(item(r).ajustes).toBeUndefined();
    });

    it('los de antes de hoy se quitan; si no queda ninguno, el ítem se queda sin la clave', () => {
      const r = conAjustes({ '2026-12-12': 10, '2026-12-13': 20, '2026-12-20': 30 });
      const limpia = sinAjustesVencidos(r.configuracion, '2026-12-13');
      expect(item({ ...r, configuracion: limpia }).ajustes).toEqual({ '2026-12-13': 20, '2026-12-20': 30 });
      const vacia = sinAjustesVencidos(r.configuracion, '2026-12-21');
      expect('ajustes' in item({ ...r, configuracion: vacia })).toBe(false);
      // Es una copia: la de entrada no cambia
      expect(Object.keys(item(r).ajustes!)).toHaveLength(3);
    });
  });

  it('el resumen solo nombra cuadros y filas que existen', () => {
    const { errores } = normalizarConfiguracion({
      componentes: [{ clave: 'sfs', filas: [{ nombre: 'SFS Ica' }], bloques: [] }],
      resumen: [{ nombre: 'X', partes: [{ componente: 'sfs', fila: 'SFS Lima' }, { componente: 'sfs' }] }],
    });
    expect(errores).toEqual(['Resumen "X": "SFS Lima" no es una fila de Ship from store.']);
  });
});

describe('Al guardar la configuración, qué tablas dejan de valer', () => {
  it('solo las que cambiaron sus filas o bloques; el resumen no cuenta', async () => {
    const { cuadrosCambiados } = await import('../../../src/reportes/g12/configuracion-g12.service.js');
    const { configuracionVacia } = await import('../../../src/reportes/g12/g12.validacion.js');
    const antes = configuracionVacia();
    const dd = antes.componentes.find((c) => c.clave === 'dd_lima')!;
    dd.filas = [{ nombre: 'Centralizado MailAmericas' }];
    dd.bloques = [
      {
        tipo: 'simulacion',
        items: [
          {
            fila: 'Centralizado MailAmericas',
            campos: { servicio: 'S', operador: '1100', region: 'Lima', provincia: 'Lima', distrito: 'La Molina' },
          },
        ],
      },
    ];

    const despues = structuredClone(antes);
    despues.componentes.find((c) => c.clave === 'dd_lima')!.bloques[0].items[0].campos.distrito = 'Surco';
    despues.resumen = [];

    expect(cuadrosCambiados(antes, despues)).toEqual(['dd_lima']);
    expect(cuadrosCambiados(antes, structuredClone(antes))).toEqual([]);

    // Resaltar una fila es solo presentación: tampoco
    const resaltada = structuredClone(antes);
    resaltada.componentes.find((c) => c.clave === 'dd_lima')!.filas[0].resaltada = true;
    expect(cuadrosCambiados(antes, resaltada)).toEqual([]);

    // Los sub-flujos del Oracle se aplican al leer: cambiarlos no deja en blanco Despacho domicilio
    const conOracle = structuredClone(antes);
    conOracle.componentes.find((c) => c.clave === 'dd_lima')!.filas[0].oracle = ['Centralizado MailAmericas', 'Mail*'];
    expect(cuadrosCambiados(antes, conOracle)).toEqual([]);
    // El import en frío del servicio (Nest entero) tarda; con todo el G12 a la vez pasaba de 5 s
  }, 20_000);

  it('los sub-flujos del Oracle solo van en Despacho domicilio, sin repetir y sin un "*" suelto', async () => {
    const { configuracionVacia, normalizarConfiguracion } = await import('../../../src/reportes/g12/g12.validacion.js');
    const c = configuracionVacia();
    c.componentes.find((x) => x.clave === 'dd_lima')!.filas = [
      { nombre: '90 MIN', oracle: [' Serv. 90min ', 'Serv. 90min', ''] },
    ];
    expect(normalizarConfiguracion(c).configuracion.componentes.find((x) => x.clave === 'dd_lima')!.filas).toEqual([
      { nombre: '90 MIN', oracle: ['Serv. 90min'] },
    ]);

    c.componentes.find((x) => x.clave === 'sfs')!.filas = [{ nombre: 'SFS Ica', oracle: ['x'] }];
    c.componentes.find((x) => x.clave === 'dd_lima')!.filas = [{ nombre: 'SAME DAY', oracle: ['*'] }];
    const { errores } = normalizarConfiguracion(c);
    expect(errores.join(' | ')).toMatch(/SFS Ica.*solo van en Despacho domicilio/);
    expect(errores.join(' | ')).toMatch(/un "\*" solo sumaría todo el Oracle/);
  });

  it('lo guardado para todos olvida solo esas tablas, y solo de ese país', async () => {
    const { CuadrosG12Service } = await import('../../../src/reportes/g12/cuadros-g12.service.js');
    const { supabaseEnMemoria } = await import('../../fixtures/supabase-memoria.js');
    const cuadros = new CuadrosG12Service(supabaseEnMemoria({}));
    const cuadro = (clave: 'dd_lima' | 'sfs') => ({
      clave,
      hoy: '2026-11-10',
      generado: 'x',
      peticiones: [],
      actualizacionId: null,
      usuarioEmail: null,
      componente: {
        clave,
        titulo: clave,
        receta: 'simulada' as const,
        filas: [],
        total: { unidades: 0, capacidad: 0, porcentaje: null },
      },
    });
    await cuadros.guardar('PE', cuadro('dd_lima'));
    await cuadros.guardar('PE', cuadro('sfs'));
    await cuadros.guardar('CL', cuadro('dd_lima'));
    await cuadros.olvidar('PE', ['dd_lima']);
    expect([...(await cuadros.todos('PE')).keys()]).toEqual(['sfs']);
    expect([...(await cuadros.todos('CL')).keys()]).toEqual(['dd_lima']);
  });
});
