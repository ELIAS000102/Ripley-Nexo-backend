import { describe, expect, it } from 'vitest';
import type { UsuarioAutenticado } from '../../src/nucleo/contexto/usuario.interface.js';
import { ContextoAgenteService } from '../../src/agente/contexto.service.js';

/** La cabecera que acompaña a toda respuesta del agente: solo el país */

const USUARIO = { id: 'u1', email: 'ana@ripley.com.pe' } as UsuarioAutenticado;

describe('Contexto del agente: la cabecera de cada consulta', () => {
  const servicio = new ContextoAgenteService();

  it('es solo el país: ni el correo ni el id de quien pregunta', () => {
    expect(servicio.armar(USUARIO, 'PE')).toEqual({ pais: 'PE' });
  });

  it('normaliza el país y usa PE por defecto', () => {
    expect(servicio.armar(USUARIO, ' cl ').pais).toBe('CL');
    expect(servicio.armar(USUARIO).pais).toBe('PE');
  });
});
