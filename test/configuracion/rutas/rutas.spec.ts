import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { CacheCatalogosService } from '../../../src/ripley/cache-catalogos.service.js';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../../src/ripley/ripley-http.service.js';
import { ListarRutasDto } from '../../../src/configuracion/rutas/dto/rutas.dto.js';
import { aRuta, ordenarTamanos, RutasService } from '../../../src/configuracion/rutas/rutas.service.js';

/** Rutas de despacho: lo que se le pide a Ripley y la forma en que vuelve */

const fila = (distrito: string, extra: Record<string, unknown> = {}) => ({
  mainRoute: { id: 'R1' },
  communeOrDistrict: { id: `d-${distrito}`, label: distrito },
  lastMileFormat: { id: 1, label: 'Días' },
  lastMile: 0,
  frecuency: [1, 2, 3, 4, 5, 6],
  volumeMin: { id: 's5', label: 'Super Pequeño', code: '5' },
  volumeMax: { id: 's25', label: 'Chico', code: '25' },
  isActive: false,
  ...extra,
});

function armar(respuestas: Record<string, unknown>) {
  const get = vi.fn(async (path: string) => respuestas[path]);
  const ripley = { get, endpoint: (n: string) => `/${n}` } as unknown as RipleyHttpService;
  const oficinasConTotal = vi.fn().mockResolvedValue({
    total: 1,
    filas: [{ id: 'o1', code: '1130', name: 'DD_EX - Miraflores', isActive: true }],
  });
  const cache = { recordar: (_c: string, _p: string, traer: () => Promise<unknown>) => traer() };
  const servicio = new RutasService(
    ripley,
    { oficinasConTotal } as unknown as CatalogosRipleyService,
    cache as unknown as CacheCatalogosService,
  );
  return { servicio, get, oficinasConTotal };
}

describe('RutasService', () => {
  it('busca solo entre los OPL', async () => {
    const { servicio, oficinasConTotal } = armar({});
    const r = await servicio.buscarOpl('1130', 'PE');
    expect(oficinasConTotal).toHaveBeenCalledWith('PE', { q: '1130', tipo: 'opl' });
    expect(r.opls[0]).toMatchObject({ id: 'o1', code: '1130', nombre: 'DD_EX - Miraflores' });
  });

  it('las zonas salen de /mainzones con el courier', async () => {
    const { servicio, get } = armar({ '/mainzones': { count: 1, rows: [{ id: 'Z1', name: 'Zona 1130 - EX Miraflores' }] } });
    expect(await servicio.listarZonas('o1', 'PE')).toEqual([{ mainZone: 'Z1', nombre: 'Zona 1130 - EX Miraflores' }]);
    expect(get).toHaveBeenCalledWith('/mainzones', 'PE', { courier: 'o1' });
  });

  it('pide las rutas de cada zona una vez y las junta', async () => {
    const { servicio, get } = armar({
      '/mainroutesZone/Z1': [fila('Barranco'), fila('Miraflores', { isActive: true })],
      '/mainroutesZone/Z2': [fila('Lince')],
    });
    const r = await servicio.listarRutas(['Z1', 'Z2', 'Z1'], 'PE');
    expect(get).toHaveBeenCalledTimes(2);
    expect(r.total).toBe(3);
    expect(r.activas).toBe(1);
    expect(r.rutas.map((x) => `${x.mainZone}:${x.distrito.nombre}`)).toEqual(['Z1:Barranco', 'Z1:Miraflores', 'Z2:Lince']);
  });

  it('también entiende la respuesta en {count, rows}', async () => {
    const { servicio } = armar({ '/mainroutesZone/Z1': { count: 1, rows: [fila('Breña')] } });
    expect((await servicio.listarRutas(['Z1'], 'PE')).rutas[0].distrito.nombre).toBe('Breña');
  });

  it('los catálogos: tamaños en orden y formatos de última milla', async () => {
    const { servicio, get } = armar({
      '/sizes': {
        count: 3,
        rows: [
          { id: 'fs', name: 'Free Shipping', code: '2' },
          { id: 'g', name: 'Grande', code: '40', order: 7 },
          { id: 'sp', name: 'Super Pequeño', code: '5', order: 1 },
        ],
      },
      '/catalogs': { parameters: [{ id: 1, label: 'dia' }, { id: 2, label: 'hora' }] },
    });
    const r = await servicio.listarCatalogos('PE');
    expect(r.tamanos.map((t) => t.code)).toEqual(['5', '40', '2']);
    expect(r.formatos).toEqual([{ id: 1, nombre: 'dia' }, { id: 2, nombre: 'hora' }]);
    expect(get).toHaveBeenCalledWith('/sizes', 'PE', { isStandardSize: true });
    expect(get).toHaveBeenCalledWith('/catalogs', 'PE', { q: 'last_mile_format', takeFirst: 1 });
  });
});

describe('aRuta', () => {
  it('traduce la fila y limpia la frecuencia', () => {
    const r = aRuta('Z1', fila('Lince', { frecuency: [6, 1, 1, 9, '3'], lastMile: '2', isActive: true }) as never);
    expect(r).toMatchObject({
      mainZone: 'Z1',
      mainRoute: 'R1',
      distrito: { id: 'd-Lince', nombre: 'Lince' },
      formato: { id: 1, nombre: 'Días' },
      ultimaMilla: 2,
      frecuencia: [1, 3, 6],
      volumenMin: { code: '5', nombre: 'Super Pequeño' },
      volumenMax: { code: '25', nombre: 'Chico' },
      activa: true,
    });
  });

  it('sin datos opcionales no revienta', () => {
    const r = aRuta('Z1', { mainRoute: { id: 'R' }, communeOrDistrict: { id: 'x', label: 'X' } });
    expect(r).toMatchObject({ formato: null, ultimaMilla: 0, frecuencia: [], volumenMin: null, activa: false });
  });

  it('ordenarTamanos deja al final lo que no tiene orden', () => {
    expect(ordenarTamanos([{ id: 'a', name: 'A', code: '1' }, { id: 'b', name: 'B', code: '2', order: 3 }]).map((t) => t.id)).toEqual(['b', 'a']);
  });
});

describe('ListarRutasDto', () => {
  const errores = async (q: object) => (await validate(plainToInstance(ListarRutasDto, q))).map((e) => e.property);

  it('acepta zonas separadas por coma o repetidas', async () => {
    expect(plainToInstance(ListarRutasDto, { zonas: 'a, b' }).zonas).toEqual(['a', 'b']);
    expect(plainToInstance(ListarRutasDto, { zonas: ['a', 'b'] }).zonas).toEqual(['a', 'b']);
    expect(await errores({ zonas: 'a,b' })).toEqual([]);
  });

  it('exige al menos una y como mucho 20', async () => {
    expect(await errores({ zonas: '' })).toEqual(['zonas']);
    expect(await errores({ zonas: Array.from({ length: 21 }, (_, i) => `z${i}`) })).toEqual(['zonas']);
  });
});
