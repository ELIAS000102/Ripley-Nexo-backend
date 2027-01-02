import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { ContextoPeticion } from '../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { CacheCatalogosService } from '../../../src/ripley/cache-catalogos.service.js';
import type { CatalogosRipleyService } from '../../../src/ripley/catalogos.service.js';
import type { RipleyHttpService } from '../../../src/ripley/ripley-http.service.js';
import { GuardarRutasDto, ListarRutasDto } from '../../../src/configuracion/rutas/dto/rutas.dto.js';
import { aRuta, aRutaParaGuardar, ordenarTamanos, RutasService } from '../../../src/configuracion/rutas/rutas.service.js';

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

function armar(respuestas: Record<string, unknown>, respuestaPut: unknown = { success: true }) {
  const get = vi.fn(async (path: string) => respuestas[path]);
  const put = vi.fn(async () => respuestaPut);
  const ripley = { get, put, endpoint: (n: string) => `/${n}` } as unknown as RipleyHttpService;
  const registrarCambio = vi.fn();
  const oficinasConTotal = vi.fn().mockResolvedValue({
    total: 1,
    filas: [{ id: 'o1', code: '1130', name: 'DD_EX - Miraflores', isActive: true }],
  });
  const cache = { recordar: (_c: string, _p: string, traer: () => Promise<unknown>) => traer() };
  const servicio = new RutasService(
    ripley,
    { oficinasConTotal } as unknown as CatalogosRipleyService,
    cache as unknown as CacheCatalogosService,
    { registrarCambio } as unknown as ContextoPeticion,
  );
  return { servicio, get, put, oficinasConTotal, registrarCambio };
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
    // Free Shipping (sin orden) va primero: es el más chico
    expect(r.tamanos.map((t) => t.code)).toEqual(['2', '5', '40']);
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

  it('ordenarTamanos pone primero lo que no tiene orden (Free Shipping)', () => {
    expect(ordenarTamanos([{ id: 'b', name: 'B', code: '2', order: 3 }, { id: 'a', name: 'A', code: '1' }]).map((t) => t.id)).toEqual(['a', 'b']);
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

const TAMANOS = {
  count: 4,
  rows: [
    { id: 'fs', name: 'Free Shipping', code: '2', country: 'PE1', cubicCapacityFrom: -1, cubicCapacityTo: 0, quantityFactor: 1 },
    { id: 's5', name: 'Super Pequeño', code: '5', country: 'PE1', cubicCapacityFrom: 0, cubicCapacityTo: 1, order: 1, quantityFactor: 8, higherEquivalenceFactor: 2 },
    { id: 's25', name: 'Chico', code: '25', country: 'PE1', cubicCapacityFrom: 2.5, cubicCapacityTo: 3, order: 4, quantityFactor: 5, higherEquivalenceFactor: 2 },
    { id: 's50', name: 'Muy grande', code: '50', country: 'PE1', cubicCapacityFrom: 2, cubicCapacityTo: -1, order: 8, quantityFactor: 1, higherEquivalenceFactor: 1 },
  ],
};

describe('Guardar las rutas de una zona', () => {
  const zona = () => ({
    '/mainroutesZone/Z1': [fila('Barranco'), { ...fila('Breña'), mainRoute: { id: 'R2' } }, fila('Miraflores', { isActive: true })],
    '/sizes': TAMANOS,
  });

  it('manda la zona entera, con el cambio aplicado solo a su distrito', async () => {
    const { servicio, put } = armar(zona());
    const r = await servicio.guardarRutas({
      pais: 'PE',
      mainZone: 'Z1',
      cambios: [{ distrito: 'd-Barranco', frecuencia: [6, 1, 2, 4, 5], volumenMin: 'fs', activa: true }],
    } as GuardarRutasDto);

    expect(put).toHaveBeenCalledTimes(1);
    const [path, pais, payload] = put.mock.calls[0] as unknown as [string, string, { mainZone: string; allRoutes: Array<Record<string, any>> }];
    expect(path).toBe('/mainroutesSave');
    expect(pais).toBe('PE');
    expect(payload.mainZone).toBe('Z1');
    expect(payload.allRoutes.map((x) => x.id)).toEqual([0, 1, 2]);
    expect(payload.allRoutes.map((x) => x.mainRoute.id)).toEqual(['R1', 'R2', 'R1']);

    const barranco = payload.allRoutes[0];
    expect(barranco).toMatchObject({ communeOrDistrict: { id: 'd-Barranco', label: 'Barranco' }, frecuency: [1, 2, 4, 5, 6], isActive: true, lastMile: 0, lastMileFormat: { id: 1, label: 'Días' } });
    // El tamaño va entero, como en la pantalla de Ripley
    expect(barranco.volumeMin).toEqual({ id: 'fs', label: 'Free Shipping', code: '2', country: 'PE1', cubicCapacityFrom: -1, cubicCapacityTo: 0, isDisabledEdit: true, quantityFactor: 1 });
    expect(barranco.volumeMax).toEqual({ id: 's25', label: 'Chico', code: '25', country: 'PE1', cubicCapacityFrom: 2.5, cubicCapacityTo: 3, higherEquivalenceFactor: 2, isDisabledEdit: true, order: 4, quantityFactor: 5 });

    // Los demás, como estaban
    expect(payload.allRoutes[1]).toMatchObject({ communeOrDistrict: { label: 'Breña' }, isActive: false, frecuency: [1, 2, 3, 4, 5, 6] });
    expect(payload.allRoutes[2]).toMatchObject({ communeOrDistrict: { label: 'Miraflores' }, isActive: true });

    // Devuelve la zona releída
    expect(r.guardados).toBe(1);
    expect(r.total).toBe(3);
  });

  it('cambia la última milla y su unidad', async () => {
    const { servicio, put } = armar(zona());
    await servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Miraflores', ultimaMilla: 4, formato: 2 }] } as GuardarRutasDto);
    const payload = (put.mock.calls[0] as unknown as [string, string, { allRoutes: Array<Record<string, any>> }])[2];
    expect(payload.allRoutes[2]).toMatchObject({ lastMile: 4, lastMileFormat: { id: 2, label: 'Horas' } });
  });

  it('registra el antes y el después solo de lo que cambió', async () => {
    const { servicio, registrarCambio } = armar(zona());
    await servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Breña', activa: true }] } as GuardarRutasDto);
    const [antes, despues] = registrarCambio.mock.calls[0] as [{ rutas: Array<{ activa: boolean }> }, { rutas: Array<{ activa: boolean }> }];
    expect(antes.rutas).toHaveLength(1);
    expect(antes.rutas[0].activa).toBe(false);
    expect(despues.rutas[0].activa).toBe(true);
  });

  it('rechaza un distrito que no está en la zona, sin escribir', async () => {
    const { servicio, put } = armar(zona());
    await expect(servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Lince', activa: true }] } as GuardarRutasDto)).rejects.toThrow(/no está en la zona/);
    expect(put).not.toHaveBeenCalled();
  });

  it('rechaza un mínimo mayor que el máximo, sin escribir', async () => {
    const { servicio, put } = armar(zona());
    await expect(servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Barranco', volumenMin: 's50' }] } as GuardarRutasDto)).rejects.toThrow(/mayor que el máximo/);
    expect(put).not.toHaveBeenCalled();
  });

  it('rechaza un tamaño que no existe', async () => {
    const { servicio } = armar(zona());
    await expect(servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Barranco', volumenMax: 'nada' }] } as GuardarRutasDto)).rejects.toThrow(/no existe/);
  });

  it('si Ripley dice success: false, falla', async () => {
    const { servicio } = armar(zona(), { success: false });
    await expect(servicio.guardarRutas({ mainZone: 'Z1', cambios: [{ distrito: 'd-Barranco', activa: true }] } as GuardarRutasDto)).rejects.toThrow(/no aceptó/);
  });

  it('aRutaParaGuardar deja el tamaño como viene si no está en el catálogo', () => {
    const x = aRutaParaGuardar(fila('X') as never, 5, new Map());
    expect(x.id).toBe(5);
    expect(x.volumeMin).toEqual({ id: 's5', label: 'Super Pequeño', code: '5' });
  });
});

describe('GuardarRutasDto', () => {
  const errores = async (cuerpo: object) => (await validate(plainToInstance(GuardarRutasDto, cuerpo))).map((e) => e.property);

  it('acepta un cambio parcial', async () => {
    expect(await errores({ mainZone: 'Z1', cambios: [{ distrito: 'd1', activa: false }] })).toEqual([]);
  });

  it('rechaza días fuera de 1 a 7, formato raro y la lista vacía', async () => {
    expect(await errores({ mainZone: 'Z1', cambios: [{ distrito: 'd1', frecuencia: [0, 8] }] })).toEqual(['cambios']);
    expect(await errores({ mainZone: 'Z1', cambios: [{ distrito: 'd1', formato: 3 }] })).toEqual(['cambios']);
    expect(await errores({ mainZone: 'Z1', cambios: [] })).toEqual(['cambios']);
    expect(await errores({ cambios: [{ distrito: 'd1' }] })).toEqual(['mainZone']);
  });
});

describe('Guardar con lo que veía quien edita (`antes`)', () => {
  const zona = { '/mainroutesZone/Z1': [fila('Barranco'), fila('Lince')], '/sizes': { count: 0, rows: [] } };
  const dto = (cambio: object) => ({ pais: 'PE', mainZone: 'Z1', cambios: [{ distrito: 'd-Lince', ...cambio }] }) as GuardarRutasDto;

  it('si sigue igual en Ripley, guarda', async () => {
    const { servicio, put } = armar(zona);
    await servicio.guardarRutas(
      dto({ activa: true, frecuencia: [1], antes: { activa: false, frecuencia: [1, 2, 3, 4, 5, 6] } }),
    );
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('si otra persona cambió lo mismo, no guarda nada y devuelve la zona de ahora', async () => {
    const { servicio, put } = armar(zona);
    const e = await servicio
      .guardarRutas(dto({ frecuencia: [1, 2], ultimaMilla: 2, antes: { frecuencia: [1, 3], ultimaMilla: 0 } }))
      .catch((x: unknown) => x as ConflictException);
    expect(e).toBeInstanceOf(ConflictException);
    const r = (e as ConflictException).getResponse() as { message: string; motivo: string; rutas: unknown[] };
    expect(r.motivo).toBe('ruta');
    expect(r.message).toContain('Lince (días)');
    expect(r.rutas).toHaveLength(2);
    expect(put).not.toHaveBeenCalled();
  });

  it('lo que cambió otra persona y aquí no se toca no estorba', async () => {
    const { servicio, put } = armar(zona);
    await servicio.guardarRutas(dto({ activa: true, antes: { activa: false, ultimaMilla: 5 } }));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('el DTO deja pasar `antes` con huecos', async () => {
    const d = plainToInstance(GuardarRutasDto, dto({ volumenMin: 's1', antes: { volumenMin: null, formato: 'Días' } }));
    expect(await validate(d)).toEqual([]);
  });
});
