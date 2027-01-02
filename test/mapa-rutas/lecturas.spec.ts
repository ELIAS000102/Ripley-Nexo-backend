import { describe, expect, it, vi } from 'vitest';
import type { ReferenciasConsulta } from '../../src/configuracion/tipo-servicio/opl-masivo/interfaces/opl-masivo.interface.js';
import type { OplMasivoService } from '../../src/configuracion/tipo-servicio/opl-masivo/opl-masivo.service.js';
import { LecturasMapaRutasService } from '../../src/mapa-rutas/lecturas-mapa-rutas.service.js';
import type { RipleyHttpService } from '../../src/ripley/ripley-http.service.js';

/** Lo que la actualización del mapa lee de Ripley: la geografía y el servicio de cada ruta */

const comuna = (id: string, name: string, identifier: string, province?: string) => ({
  id,
  name,
  identifier,
  code: String(Number(identifier)),
  province,
});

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
        communes: [comuna('d1', 'Miraflores', '150122', 'P1501'), comuna('d2', 'Barranco', '150104', 'P1501')],
      },
    ],
  },
  '/regions/R7': {
    id: 'R7',
    name: 'Callao',
    provinces: [{ id: 'P0701', name: 'Prov. Const. del Callao', communes: [comuna('d3', 'Bellavista', '070102', 'P0701')] }],
  },
};

function armar(o: { estado?: Record<string, unknown[]>; fallar?: string } = {}) {
  const get = vi.fn(async (path: string) => REGIONES[path]);
  const ripley = { get, endpoint: (n: string) => `/${n}` } as unknown as RipleyHttpService;
  const consultarConReferencias = vi.fn(async (_ref: ReferenciasConsulta, servicio: string) => {
    if (o.fallar === servicio) throw new Error('502 de Ripley');
    return (o.estado?.[servicio] ?? []) as never;
  });
  const masivo = { consultarConReferencias } as unknown as OplMasivoService;
  return { servicio: new LecturasMapaRutasService(ripley, masivo), get, consultarConReferencias };
}

const REFERENCIAS: ReferenciasConsulta = {
  metodo: {
    id: 'm-dp',
    code: 'DP',
    label: 'DP - Despacho',
    typeOfServices: [
      { id: 's-se', code: 'SE', label: 'SE' },
      { id: 's-st', code: 'ST', label: 'ST' },
    ],
  },
  origenes: [{ id: 1, code: 'warehouse', label: 'Bodega' }],
};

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
  it('aplana la geografía de cada región con su provincia, su ubigeo y sus ids', async () => {
    const { servicio } = armar();
    const lima = { region: 'Lima', provincia: 'Lima', regionId: 'R15', provinciaId: 'P1501' };
    const g = await servicio.geografia('PE');
    expect(g).toEqual([
      { id: 'd1', distrito: 'Miraflores', identifier: '150122', codigo: '150122', ...lima },
      { id: 'd2', distrito: 'Barranco', identifier: '150104', codigo: '150104', ...lima },
      {
        id: 'd3',
        region: 'Callao',
        provincia: 'Prov. Const. del Callao',
        distrito: 'Bellavista',
        identifier: '070102',
        codigo: '70102',
        regionId: 'R7',
        provinciaId: 'P0701',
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
      {
        id: 'c1',
        region: 'Metropolitana',
        provincia: null,
        distrito: 'Ñuñoa',
        identifier: '13120',
        codigo: '13120',
        regionId: 'C13',
        provinciaId: null,
      },
    ]);
  });

  it('el servicio de cada ruta: solo las de los OPL pedidos, con los ids que se le pasan', async () => {
    const { servicio, consultarConReferencias } = armar({
      estado: {
        SE: [estado('MR1', 'o1', 'SE'), estado('MR9', 'otro', 'SE')],
        ST: [estado('MR3', 'o1', 'ST')],
      },
    });
    const { filas, consultas } = await servicio.servicios(['o1'], 'PE', REFERENCIAS);
    expect(filas.map((f) => [f.id, f.typeOfService])).toEqual([
      ['MR1', 'SE'],
      ['MR3', 'ST'],
    ]);
    expect(consultas.map((c) => c.total)).toEqual([2, 1]);
    expect(consultarConReferencias).toHaveBeenCalledTimes(2);
    expect(consultarConReferencias).toHaveBeenCalledWith(REFERENCIAS, 'SE', 'PE');
  });

  it('una consulta que falla se anota sin frenar las demás', async () => {
    const { servicio } = armar({ fallar: 'ST' });
    const { consultas } = await servicio.servicios(['o1'], 'PE', REFERENCIAS);
    expect(consultas).toEqual([
      { total: 0, error: null },
      { total: 0, error: '502 de Ripley' },
    ]);
  });
});
