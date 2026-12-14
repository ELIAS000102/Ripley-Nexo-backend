import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { ActualizarServicioDto } from '../../../../src/configuracion/tipo-servicio/opl/dto/actualizar-servicio.dto.js';

const ubicacion = { courier: '1088', mainZone: 'Z4', mainSchedule: 'A1', pais: 'CL' };

const errores = async (cuerpo: object) => {
  const dto = plainToInstance(ActualizarServicioDto, { ...ubicacion, ...cuerpo });
  const lista = await validate(dto, { whitelist: true });
  return lista.map((e) => e.property);
};

describe('ActualizarServicioDto: cortes', () => {
  it('acepta una lista vacía (solo cambian estado o límites)', async () => {
    expect(await errores({ isActive: true, cortes: [] })).toEqual([]);
  });

  it('acepta que no llegue la lista', async () => {
    expect(await errores({ slackDays: 2 })).toEqual([]);
  });

  it('sigue rechazando una hora mal escrita', async () => {
    expect(await errores({ cortes: [{ id: 1, value: '25:00' }] })).toEqual(['cortes']);
  });

  it('sigue rechazando más de 7 días', async () => {
    const ocho = Array.from({ length: 8 }, (_, i) => ({ id: (i % 7) + 1, value: '14:00' }));
    expect(await errores({ cortes: ocho })).toEqual(['cortes']);
  });
});
