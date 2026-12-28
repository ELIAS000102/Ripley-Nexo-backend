import { describe, expect, it, vi } from 'vitest';
import type { OplMasivoService } from '../../src/configuracion/tipo-servicio/opl-masivo/opl-masivo.service.js';
import { LecturasMapaRutasService } from '../../src/mapa-rutas/lecturas-mapa-rutas.service.js';
import type { RipleyHttpService } from '../../src/ripley/ripley-http.service.js';

/** Lo que la actualización del mapa lee de Ripley: la geografía y el servicio de cada ruta */

const comuna = (id: string, name: string, identifier: string) => ({ id, name, identifier, code: identifier });

const REGIONES: Record<string, unknown> = {
  '/regions': {
    count: 2,
    rows: [
      { id: 'R15', name: 'Lima', code: '15' },
      { id: 'R7', name: 'Callao', code: '7' },
    ],
  },
  '/regions/R15': {
    id: 'R15',
    name: 'Lima',
    provinces: [
      {
        id: 'P1501',
        name: 'Lima',
        communes: [comuna('d1', 'Miraflores', '150122'), comuna('d2', 'Barranco', '150104')],
      },
    ],
  },
  '/regions/R7': {
    id: 'R7',
    name: 'Callao',
    provinces: [{ id: 'P0701', name: 'Prov. Const. del Callao', communes: [comuna('d3', 'Bellavista', '070102')] }],
  },
};

function armar(o: { estado?: Record<string, unknown[]>; fallar?: string } = {}) {
  const get = vi.fn(async (path: string) => REGIONES[path]);
  const ripley = { get, endpoint: (n: string) => `/${n}` } as unknown as RipleyHttpService;
  const consultarEstado = vi.fn(async (dto: { deliveryCode: string; serviceCode: string }) => {
    if (o.fallar === dto.serviceCode) throw new Error('502 de Ripley');
    return (o.estado?.[`${dto.deliveryCode}/${dto.serviceCode}`] ?? []) as never;
  });
  const masivo = {
    listarMetodosEntrega: vi.fn().mockResolvedValue([
      { code: 'DP', servicios: [{ code: 'SE' }, { code: 'ST' }] },
      { code: 'RT', servicios: [{ code: 'RE' }] },
    ]),
    listarOrigenes: vi.fn().mockResolvedValue([{ code: 'warehouse' }, { code: 'store' }]),
    consultarEstado,
  } as unknown as OplMasivoService;
  return { servicio: new LecturasMapaRutasService(ripley, masivo), get, consultarEstado };
}

const estado = (id: string, courier: string, servicio: string) => ({
  id,
  courier,
  typeOfService: servicio,
  zone: 'Zona 1',
  scheduleName: 'Agenda',
  active: true,
  enabledForCheckout: false,
  mainZone: 'Z1',
});

describe('LecturasMapaRutasService', () => {
  it('aplana la geografía de cada región con su provincia y su ubigeo', async () => {
    const { servicio } = armar();
    const g = await servicio.geografia('PE');
    expect(g).toEqual([
      { id: 'd1', region: 'Lima', provincia: 'Lima', distrito: 'Miraflores', identifier: '150122' },
      { id: 'd2', region: 'Lima', provincia: 'Lima', distrito: 'Barranco', identifier: '150104' },
      {
        id: 'd3',
        region: 'Callao',
        provincia: 'Prov. Const. del Callao',
        distrito: 'Bellavista',
        identifier: '070102',
      },
    ]);
  });

  it('Chile: comunas sueltas en la región, sin provincia', async () => {
    const { servicio, get } = armar();
    get.mockImplementation(async (path: string) =>
      path === '/regions'
        ? { rows: [{ id: 'C13', name: 'Metropolitana' }] }
        : { id: 'C13', name: 'Metropolitana', provinces: [], communes: [comuna('c1', 'Ñuñoa', '13120')] },
    );
    expect(await servicio.geografia('CL')).toEqual([
      { id: 'c1', region: 'Metropolitana', provincia: null, distrito: 'Ñuñoa', identifier: '13120' },
    ]);
  });

  it('el servicio de cada ruta: solo las de los OPL pedidos, con todos los orígenes', async () => {
    const { servicio, consultarEstado } = armar({
      estado: {
        'DP/SE': [estado('MR1', 'o1', 'SE'), estado('MR9', 'otro', 'SE')],
        'DP/ST': [estado('MR3', 'o1', 'ST')],
      },
    });
    const { filas, consultas } = await servicio.servicios(['o1'], 'PE', ['DP']);
    expect(filas.map((f) => [f.id, f.typeOfService])).toEqual([
      ['MR1', 'SE'],
      ['MR3', 'ST'],
    ]);
    expect(consultas.map((c) => [c.delOpl, c.total])).toEqual([
      [1, 2],
      [1, 1],
    ]);
    expect(consultarEstado).toHaveBeenCalledTimes(2);
    expect(consultarEstado).toHaveBeenCalledWith({
      pais: 'PE',
      deliveryCode: 'DP',
      serviceCode: 'SE',
      origenes: ['warehouse', 'store'],
    });
  });

  it('TODOS recorre todos los métodos y una consulta que falla se anota sin frenar', async () => {
    const { servicio } = armar({ fallar: 'ST' });
    const { consultas } = await servicio.servicios(['o1'], 'PE', ['TODOS']);
    expect(consultas).toEqual([
      { metodo: 'DP', servicio: 'SE', delOpl: 0, total: 0, error: null },
      { metodo: 'DP', servicio: 'ST', delOpl: 0, total: 0, error: '502 de Ripley' },
      { metodo: 'RT', servicio: 'RE', delOpl: 0, total: 0, error: null },
    ]);
  });
});
