import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { RutasService } from '../../src/configuracion/rutas/rutas.service.js';
import type { OplMasivoService } from '../../src/configuracion/tipo-servicio/opl-masivo/opl-masivo.service.js';
import { DiagnosticoMapaRutasService } from '../../src/mapa-rutas/diagnostico-mapa-rutas.service.js';
import { DiagnosticoMapaRutasDto } from '../../src/mapa-rutas/dto/diagnostico.dto.js';
import type { CatalogosRipleyService } from '../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../src/ripley/ripley-http.service.js';

/** Fase 0 del mapa de rutas: geografía de Ripley y cruce de rutas con servicios */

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
    provinces: [{ id: 'P1501', name: 'Lima', communes: [comuna('d1', 'Miraflores', '150122'), comuna('d2', 'Barranco', '150104')] }],
  },
  '/regions/R7': {
    id: 'R7',
    name: 'Callao',
    provinces: [{ id: 'P0701', name: 'Prov. Const. del Callao', communes: [comuna('d3', 'Bellavista', '070102')] }],
  },
};

const ruta = (mainZone: string, mainRoute: string, id: string, nombre: string, activa = true) => ({
  mainZone,
  mainRoute,
  distrito: { id, nombre },
  activa,
});

function armar(o: { estado?: Record<string, unknown[]>; fallar?: string } = {}) {
  const get = vi.fn(async (path: string) => REGIONES[path]);
  const ripley = { get, endpoint: (n: string) => `/${n}` } as unknown as RipleyHttpService;
  const catalogos = {
    oficinaPorCodigo: vi.fn().mockResolvedValue({ id: 'o1', code: '1130', name: 'DD_EX - Miraflores' }),
  } as unknown as CatalogosRipleyService;
  const rutas = {
    listarZonas: vi.fn().mockResolvedValue([
      { mainZone: 'Z1', nombre: 'Zona 1' },
      { mainZone: 'Z2', nombre: 'Zona 2' },
    ]),
    listarRutas: vi.fn().mockResolvedValue({
      rutas: [
        ruta('Z1', 'MR1', 'd1', 'Miraflores'),
        ruta('Z1', 'MR2', 'd2', 'Barranco', false),
        ruta('Z2', 'MR3', 'd3', 'Bellavista'),
        ruta('Z2', 'MR3', 'dx', 'Inventado'),
      ],
    }),
  } as unknown as RutasService;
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
  return { servicio: new DiagnosticoMapaRutasService(ripley, catalogos, rutas, masivo), get, consultarEstado, rutas };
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

describe('DiagnosticoMapaRutasService', () => {
  it('aplana la geografía de cada región con su provincia y su ubigeo', async () => {
    const { servicio } = armar();
    const g = await servicio.geografia('PE');
    expect(g).toEqual([
      { id: 'd1', region: 'Lima', provincia: 'Lima', distrito: 'Miraflores', identifier: '150122' },
      { id: 'd2', region: 'Lima', provincia: 'Lima', distrito: 'Barranco', identifier: '150104' },
      { id: 'd3', region: 'Callao', provincia: 'Prov. Const. del Callao', distrito: 'Bellavista', identifier: '070102' },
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

  it('sin OPL solo lee la geografía', async () => {
    const { servicio, rutas, consultarEstado } = armar();
    const r = await servicio.diagnosticar('PE');
    expect(r.opl).toBeNull();
    expect(r.geografia.regiones).toBe(2);
    expect(rutas.listarZonas).not.toHaveBeenCalled();
    expect(consultarEstado).not.toHaveBeenCalled();
  });

  it('con OPL: zonas, departamentos, distritos sin lugar y cruce de ids con los servicios', async () => {
    const { servicio, consultarEstado } = armar({
      estado: {
        'DP/SE': [estado('MR1', 'o1', 'SE'), estado('MR9', 'otro', 'SE')],
        'DP/ST': [estado('MR3', 'o1', 'ST'), estado('MR7', 'o1', 'ST')],
      },
    });
    const r = await servicio.diagnosticar('PE', '1130');
    const opl = r.opl!;

    expect(opl).toMatchObject({ id: 'o1', code: '1130', distritos: 4, activos: 3 });
    expect(opl.zonas).toEqual([
      { mainZone: 'Z1', nombre: 'Zona 1', distritos: 2, rutas: 2 },
      { mainZone: 'Z2', nombre: 'Zona 2', distritos: 2, rutas: 1 },
    ]);
    expect(opl.departamentos).toEqual({ Lima: 2, Callao: 1 });
    expect(opl.sinLugar).toEqual([{ id: 'dx', nombre: 'Inventado' }]);
    expect(opl.cruceServicios).toMatchObject({
      rutasEnZonas: 3,
      rutasEnServicios: 3,
      coinciden: 2,
      soloEnZonas: ['MR2'],
      soloEnServicios: ['MR7'],
    });
    expect(opl.cruceServicios.ejemplos.map((e) => e.servicio)).toEqual(['SE', 'ST']);
    // Solo DP por defecto, con todos los orígenes
    expect(consultarEstado).toHaveBeenCalledTimes(2);
    expect(consultarEstado).toHaveBeenCalledWith({
      pais: 'PE',
      deliveryCode: 'DP',
      serviceCode: 'SE',
      origenes: ['warehouse', 'store'],
    });
  });

  it('metodos=TODOS recorre todos y una consulta que falla se anota sin frenar', async () => {
    const { servicio, consultarEstado } = armar({ fallar: 'ST' });
    const r = await servicio.diagnosticar('PE', '1130', ['TODOS']);
    expect(consultarEstado).toHaveBeenCalledTimes(3);
    expect(r.opl!.cruceServicios.metodos).toEqual([
      { metodo: 'DP', servicio: 'SE', delOpl: 0, total: 0, error: null },
      { metodo: 'DP', servicio: 'ST', delOpl: 0, total: 0, error: '502 de Ripley' },
      { metodo: 'RT', servicio: 'RE', delOpl: 0, total: 0, error: null },
    ]);
  });
});

describe('DiagnosticoMapaRutasDto', () => {
  it('acepta métodos separados por coma, en mayúsculas', async () => {
    const dto = plainToInstance(DiagnosticoMapaRutasDto, { pais: 'PE', opl: '1130', metodos: 'dp, rt' });
    expect(await validate(dto)).toEqual([]);
    expect(dto.metodos).toEqual(['DP', 'RT']);
  });

  it('rechaza un país que no es PE ni CL', async () => {
    const dto = plainToInstance(DiagnosticoMapaRutasDto, { pais: 'AR' });
    expect((await validate(dto)).length).toBe(1);
  });
});
