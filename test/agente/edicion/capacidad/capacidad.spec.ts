import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { EditarCapacidadDto } from '../../../../src/agente/dto/edicion.dto.js';
import type { DespachoService } from '../../../../src/agendas/despacho/despacho.service.js';
import type { RecepcionService } from '../../../../src/agendas/recepcion/recepcion.service.js';
import type { PickingService } from '../../../../src/agendas/picking/picking.service.js';
import type { UsuarioAutenticado } from '../../../../src/nucleo/contexto/usuario.interface.js';
import { hoyEnPais, sumarDias } from '../../../../src/nucleo/fechas.js';
import type { ContextoPeticion } from '../../../../src/nucleo/contexto/contexto-peticion.service.js';
import type { ContextoAgenteService } from '../../../../src/agente/contexto.service.js';
import { EditarCapacidadAgenteService } from '../../../../src/agente/edicion/capacidad/capacidad.service.js';
import { almacenesDePrueba } from '../../../fixtures/almacenes.js';

/**
 * La escritura del agente, y sobre todo **cuándo se niega a escribir**.
 *
 * Cada caso de aquí es uno en el que el modelo podría razonablemente equivocarse
 * y nadie se enteraría hasta mirar el panel. Lo que se comprueba no es solo que
 * responda un error: es que **no haya llamado a Ripley**.
 */

const USUARIO = { id: 'u1', email: 'ana@ripley.com.pe' } as UsuarioAutenticado;

const HOY = hoyEnPais('PE');
const MANANA = sumarDias(HOY, 1);
const AYER = sumarDias(HOY, -1);

/** Un día tal como lo devuelve picking: fecha ISO completa */
const diaPicking = (fecha: string, assigned = 1688, occupied = 1282) => ({
  day: `${fecha}T00:00:00.000Z`,
  active: true,
  assigned,
  occupied,
});

function armar(
  opciones: {
    agendas?: Array<Record<string, unknown>>;
    dias?: Array<Record<string, unknown>>;
    porAlmacen?: Record<string, Array<Record<string, unknown>>>;
    /** Lo que guarda el atajo que se nombre, por código */
    atajo?: {
      nombre: string;
      agendas: Array<{ codigo: string; servicio: string | null; zona: string | null; agenda: string | null }>;
    };
  } = {},
) {
  const actualizarPicking = vi.fn().mockResolvedValue({ ok: true });
  const actualizarDespacho = vi.fn().mockResolvedValue({ ok: true });

  const obtenerPicking = vi.fn().mockResolvedValue({
    capacityByDayArray: opciones.dias ?? [diaPicking(MANANA)],
  });

  const listarAgendasPorOficina = vi.fn((codigo: string) => {
    // Con `porAlmacen` cada código tiene las suyas; sin él, todos las mismas
    if (opciones.porAlmacen) {
      const suyas = opciones.porAlmacen[codigo];

      return suyas ? Promise.resolve(suyas) : Promise.reject(new Error(`No se encontró el almacén ${codigo}`));
    }

    return Promise.resolve(
      opciones.agendas ?? [
        {
          scheduleId: 'cap-1',
          nombre: 'Picking S',
          typeOfService: 'S',
          unitMeasure: 'unidades',
        },
      ],
    );
  });

  const picking = {
    listarAgendasPorOficina,
    obtener: obtenerPicking,
    actualizar: actualizarPicking,
  } as unknown as PickingService;

  const despacho = {
    listarZonas: vi.fn().mockResolvedValue([{ zoneId: 'z-1', nombre: 'Lima Centro' }]),
    listarAgendas: vi.fn().mockResolvedValue([{ mainScheduleId: 'ms-1', nombre: 'Agenda DT' }]),
    buscarCapacidades: vi.fn().mockResolvedValue({
      agenda: { unitMeasure: 'unidades' },
      // Despacho habla en DD-MM-YYYY y manda "assigned" como texto
      dias: [
        {
          date: `${MANANA.slice(8, 10)}-${MANANA.slice(5, 7)}-${MANANA.slice(0, 4)}`,
          assigned: '500',
          occupied: 120,
          active: true,
        },
      ],
    }),
    actualizar: actualizarDespacho,
  } as unknown as DespachoService;

  // Recepción resuelve la agenda una vez y después solo escribe días
  const prepararAgenda = vi.fn().mockResolvedValue({ capacityId: 'r-se-cap' });
  const guardarDia = vi.fn().mockResolvedValue({ dia: '27-09-2026' });

  const recepcion = {
    listarAgendasPorOficina: vi.fn().mockResolvedValue([
      {
        scheduleId: 'r-se',
        nombre: 'Agenda de Recepción 20021 SE',
        typeOfService: 'SE',
        vigenteHasta: '2030-12-31',
      },
    ]),
    prepararAgenda,
    buscarCapacidades: vi.fn().mockResolvedValue({
      dias: [
        {
          day: `${HOY}T00:00:00.000Z`,
          assigned: 50,
          occupied: 24,
          active: true,
        },
      ],
    }),
    guardarDia,
  } as unknown as RecepcionService;

  const contexto = {
    armar: vi.fn().mockResolvedValue({ pais: 'PE', hoy: HOY }),
  } as unknown as ContextoAgenteService;

  const registrarCambio = vi.fn();
  const auditoria = { registrarCambio } as unknown as ContextoPeticion;

  return {
    servicio: new EditarCapacidadAgenteService(
      picking,
      despacho,
      recepcion,
      contexto,
      auditoria,
      // Las agendas de transferencia tienen su propia batería
      undefined as never,
      { leer: vi.fn().mockResolvedValue(opciones.atajo ?? { nombre: '?', agendas: [] }) } as never,
      almacenesDePrueba(),
    ),
    actualizarPicking,
    actualizarDespacho,
    registrarCambio,
    prepararAgenda,
    guardarDia,
    obtenerPicking,
    listarAgendasPorOficina,
  };
}

/**
 * Lo que devuelve de verdad el almacén 20026.
 *
 * Cinco agendas comparten el tipo de servicio RC: la que se usa y cuatro
 * marcadas "NO FUNCIONAL". Filtrar solo por servicio deja cinco candidatas y
 * la petición se quedaba en bucle — el agente preguntaba cuál y no tenía
 * ningún campo donde mandar la respuesta.
 */
const AGENDAS_20026 = [
  { scheduleId: 'c-s', nombre: 'Agenda Picking S - 20026', typeOfService: 'S' },
  {
    scheduleId: 'c-rc',
    nombre: 'Agenda Picking RC - 20026',
    typeOfService: 'RC',
  },
  {
    scheduleId: 'c-olva',
    nombre: 'Agenda Picking Olva - NO FUNCIONAL',
    typeOfService: 'RC',
  },
  {
    scheduleId: 'c-andes',
    nombre: 'Agenda Picking Andes - NO FUNCIONAL',
    typeOfService: 'RC',
  },
  {
    scheduleId: 'c-bus',
    nombre: 'Agenda Picking MOVIL BUS - NO FUNCIONAL',
    typeOfService: 'RC',
  },
  {
    scheduleId: 'c-tambo',
    nombre: 'Agenda Picking Tambo - NO FUNCIONAL',
    typeOfService: 'RC',
  },
];

const editar = (extra: Record<string, unknown>) =>
  ({
    tipo: 'picking',
    codigo: '20026',
    fecha: MANANA,
    ...extra,
  }) as never;

describe('Edición del agente: lo que sí escribe', () => {
  it('cambia el asignado y devuelve el antes y el después', async () => {
    const { servicio, actualizarPicking } = armar();

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', asignado: 1800 }));

    expect(actualizarPicking).toHaveBeenCalledWith(
      'cap-1',
      { day: `${MANANA}T00:00:00.000Z`, assigned: 1800, active: true },
      'PE',
    );

    expect(r.oficinas[0].agendas[0].dias).toHaveLength(1);
    expect(r.oficinas[0].agendas[0].dias[0].antes?.asignado).toBe(1688);
    expect(r.oficinas[0].agendas[0].dias[0].despues?.asignado).toBe(1800);
    // El ocupado no lo toca nadie desde aquí
    expect(r.oficinas[0].agendas[0].dias[0].despues?.ocupado).toBe(1282);
    expect(r.oficinas[0].agendas[0].dias[0].despues?.disponible).toBe(518);
    expect(r.resumen).toEqual({ pedidos: 1, cambiados: 1, sinCambiar: 0 });
  });

  it('cambiar solo "activa" conserva el asignado que ya tenía', async () => {
    const { servicio, actualizarPicking } = armar();

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false }));

    expect(actualizarPicking).toHaveBeenCalledWith(
      'cap-1',
      expect.objectContaining({ assigned: 1688, active: false }),
      'PE',
    );
  });

  it('resuelve zona y agenda en despacho y escribe en su formato de fecha', async () => {
    const { servicio, actualizarDespacho } = armar();

    const r = await servicio.editarCapacidad(
      USUARIO,
      editar({
        tipo: 'despacho',
        codigo: '1130',
        zona: 'centro',
        agenda: 'DT',
        asignado: 600,
      }),
    );

    const esperado = `${MANANA.slice(8, 10)}-${MANANA.slice(5, 7)}-${MANANA.slice(0, 4)}`;

    expect(actualizarDespacho).toHaveBeenCalledWith(
      '1130',
      'z-1',
      'ms-1',
      { date: esperado, assigned: 600, active: true },
      'PE',
    );

    expect(r.oficinas[0].agendas[0].zona).toBe('Lima Centro');
    // "500" llega como texto desde Ripley y sale como número
    expect(r.oficinas[0].agendas[0].dias[0].antes?.asignado).toBe(500);
  });
});

describe('Edición del agente: cuándo se niega', () => {
  /** Ninguna negativa puede haber llamado a Ripley */
  async function rechaza(
    dto: Record<string, unknown>,
    error: typeof BadRequestException | typeof NotFoundException,
    fragmento: RegExp,
    opciones?: Parameters<typeof armar>[0],
  ) {
    const { servicio, actualizarPicking, actualizarDespacho } = armar(opciones);

    await expect(servicio.editarCapacidad(USUARIO, dto as never)).rejects.toThrow(error);

    await expect(servicio.editarCapacidad(USUARIO, dto as never)).rejects.toThrow(fragmento);

    expect(actualizarPicking).not.toHaveBeenCalled();
    expect(actualizarDespacho).not.toHaveBeenCalled();
  }

  it('si no se pide ningún cambio', async () => {
    await rechaza(editar({ servicio: 'S' }), BadRequestException, /nada que cambiar/);
  });

  it('si la fecha ya pasó', async () => {
    await rechaza(editar({ servicio: 'S', asignado: 100, fecha: AYER }), BadRequestException, /ya pasó/);
  });

  it('si la fecha está a más de un año', async () => {
    const lejos = `${Number(HOY.slice(0, 4)) + 2}${HOY.slice(4)}`;

    await rechaza(editar({ servicio: 'S', asignado: 100, fecha: lejos }), BadRequestException, /más de un año/);
  });

  it('si el filtro deja más de una agenda', async () => {
    // Dos agendas y ningún "servicio" que las distinga. En una consulta se
    // tomaría la primera; aquí eso sería cambiar la que nadie pidió.
    await rechaza(editar({ asignado: 100 }), BadRequestException, /no voy a elegir por ti/, {
      agendas: [
        { scheduleId: 'a', nombre: 'Picking S', typeOfService: 'S' },
        { scheduleId: 'b', nombre: 'Picking ST', typeOfService: 'ST' },
      ],
    });
  });

  it('y dice cuáles son las opciones', async () => {
    const { servicio } = armar({
      agendas: [
        { scheduleId: 'a', nombre: 'Picking S', typeOfService: 'S' },
        { scheduleId: 'b', nombre: 'Picking ST', typeOfService: 'ST' },
      ],
    });

    await expect(servicio.editarCapacidad(USUARIO, editar({ asignado: 100 }))).rejects.toThrow(
      /S \(Picking S\), ST \(Picking ST\)/,
    );
  });

  it('si el servicio pedido no existe en ese almacén', async () => {
    await rechaza(editar({ servicio: 'ZZ', asignado: 100 }), NotFoundException, /No encontré el servicio que pides/);
  });

  it('si el día no está configurado en la agenda', async () => {
    await rechaza(editar({ servicio: 'S', asignado: 100 }), NotFoundException, /no se crean días nuevos/i, {
      dias: [],
    });
  });

  it('si el asignado quedaría por debajo de lo ya ocupado', async () => {
    // 1282 ocupados: dejarlo en 900 deja la agenda sobrevendida
    await rechaza(editar({ servicio: 'S', asignado: 900 }), BadRequestException, /sobrevendido/);
  });

  it('y ahí sugiere lo que la operación hace de verdad', async () => {
    const { servicio } = armar();

    await expect(servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', asignado: 0 }))).rejects.toThrow(
      /activa: false/,
    );
  });

  it('si el día ya está exactamente así', async () => {
    await rechaza(editar({ servicio: 'S', asignado: 1688, activa: true }), BadRequestException, /ya estaba así/i);
  });
});

/**
 * Lo que de verdad llega al service después de pasar por la validación.
 *
 * Los tests de arriba construyen el DTO a mano, y por ahí se coló un fallo que
 * llegó a producción: el cuerpo traía **todos** los campos, rellenos o no, así que
 * "solo desactiva el día" viajaba con `asignado: ''`. El `@Type(() => Number)`
 * corría antes del `@Transform` y lo convertía en `Number('') === 0`; el
 * service recibía un cero indistinguible de uno pedido a propósito y **borraba
 * la capacidad asignada del día**.
 *
 * Por eso esta tanda pasa por el pipe de verdad, con los campos sin usar
 * vacíos.
 */
describe('Edición del agente: lo que llega tras validar', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const meta = {
    type: 'body' as const,
    metatype: EditarCapacidadDto,
    data: '',
  };

  const validar = (cuerpo: Record<string, unknown>) => pipe.transform(cuerpo, meta) as Promise<EditarCapacidadDto>;

  /** Un cuerpo con todos los campos, vacíos los que no usó */
  const conVacios = (relleno: Record<string, unknown>) => ({
    tipo: 'picking',
    codigo: '20026',
    servicio: '',
    zona: '',
    agenda: '',
    fecha: '2026-12-01',
    asignado: '',
    activa: '',
    pais: 'PE',
    ...relleno,
  });

  it('desactivar un día NO toca el asignado', async () => {
    const dto = await validar(conVacios({ servicio: 'S', activa: 'false' }));

    expect(dto.activa).toBe(false);
    expect(dto.asignado).toBeUndefined();
  });

  it('cambiar el asignado NO toca el estado', async () => {
    const dto = await validar(conVacios({ servicio: 'S', asignado: '1800' }));

    expect(dto.asignado).toBe(1800);
    expect(dto.activa).toBeUndefined();
  });

  it('un cero pedido a propósito sí es un cero', async () => {
    const dto = await validar(conVacios({ servicio: 'S', asignado: '0' }));

    expect(dto.asignado).toBe(0);
  });

  it('los textos vacíos llegan como ausentes, no como cadena vacía', async () => {
    const dto = await validar(conVacios({ activa: 'true' }));

    // Un '' es "no lo indiqué", que es lo que hace saltar la regla de "hay
    // varias agendas, elige tú". Que llegue como undefined y no como '' evita
    // además que un formato exigido se aplique a un campo que nadie rellenó.
    expect(dto.servicio).toBeUndefined();
    expect(dto.zona).toBeUndefined();
  });

  it('un asignado que no es número se rechaza, no se convierte en NaN', async () => {
    await expect(validar(conVacios({ asignado: 'mil ochocientos' }))).rejects.toThrow(BadRequestException);
  });

  it('sigue habiendo tope para el asignado', async () => {
    // Los motivos de un 400 de validación van en el cuerpo, no en el message
    const motivos = await validar(conVacios({ asignado: '999999999' })).then(
      () => [] as string[],
      (e: { response?: { message?: string[] } }) => e.response?.message ?? [],
    );

    expect(motivos.join(' ')).toMatch(/no puede pasar de/);
  });
});

describe('Edición del agente: varios días de una vez', () => {
  const dias = (n: number) => Array.from({ length: n }, (_, i) => diaPicking(sumarDias(MANANA, i), 350, 0));

  it('cierra todo el rango con una sola llamada al backend', async () => {
    const { servicio, actualizarPicking } = armar({ dias: dias(4) });
    const hasta = sumarDias(MANANA, 3);

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false, hasta }));

    expect(r.oficinas[0].agendas[0].dias).toHaveLength(4);
    expect(r.resumen).toEqual({ pedidos: 4, cambiados: 4, sinCambiar: 0 });
    expect(actualizarPicking).toHaveBeenCalledTimes(4);

    // Y ninguno perdió su capacidad por el camino
    r.oficinas[0].agendas[0].dias.forEach((d) => {
      expect(d.despues?.activo).toBe(false);
      expect(d.despues?.asignado).toBe(350);
    });
  });

  it('lee la agenda una sola vez, no una por día', async () => {
    const { servicio, obtenerPicking } = armar({ dias: dias(4) });
    const hasta = sumarDias(MANANA, 3);

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false, hasta }));

    // Escribir un día no cambia los otros, así que una lectura basta
    expect(obtenerPicking).toHaveBeenCalledTimes(1);
  });

  it('un día que falla no arrastra a los demás', async () => {
    // Solo existen el primero y el tercero
    const { servicio } = armar({
      dias: [diaPicking(MANANA, 350, 0), diaPicking(sumarDias(MANANA, 2), 350, 0)],
    });

    const r = await servicio.editarCapacidad(
      USUARIO,
      editar({ servicio: 'S', activa: false, hasta: sumarDias(MANANA, 2) }),
    );

    expect(r.resumen).toEqual({ pedidos: 3, cambiados: 2, sinCambiar: 1 });
    expect(r.oficinas[0].agendas[0].dias[1].error).toMatch(/no se crean días nuevos/);
    expect(r.oficinas[0].agendas[0].dias[1].despues).toBeNull();
    expect(r.oficinas[0].agendas[0].dias[2].despues?.activo).toBe(false);
  });

  it('el historial guarda el conjunto, no el último día', async () => {
    const { servicio, registrarCambio } = armar({ dias: dias(3) });

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false, hasta: sumarDias(MANANA, 2) }));

    const [antes, despues] = registrarCambio.mock.calls[0] as [{ dias: unknown[] }, { dias: unknown[] }];

    expect(antes.dias).toHaveLength(3);
    expect(despues.dias).toHaveLength(3);
  });

  it('rechaza un rango al revés', async () => {
    const { servicio, actualizarPicking } = armar({ dias: dias(4) });

    await expect(
      servicio.editarCapacidad(
        USUARIO,
        editar({
          servicio: 'S',
          activa: false,
          fecha: sumarDias(MANANA, 3),
          hasta: MANANA,
        }),
      ),
    ).rejects.toThrow(/al revés/);

    expect(actualizarPicking).not.toHaveBeenCalled();
  });

  it('rechaza un rango más largo que el tope', async () => {
    const { servicio, actualizarPicking } = armar({ dias: dias(4) });

    await expect(
      servicio.editarCapacidad(
        USUARIO,
        editar({
          servicio: 'S',
          activa: false,
          hasta: sumarDias(MANANA, 40),
        }),
      ),
    ).rejects.toThrow(/máximo por vez/);

    expect(actualizarPicking).not.toHaveBeenCalled();
  });
});

describe('Edición del agente: las agendas NO FUNCIONAL no se editan', () => {
  it('con el servicio RC no pregunta nada: solo una es utilizable', async () => {
    // Cinco agendas comparten el servicio RC y cuatro están marcadas fuera de
    // uso. Preguntar a cuál aplicar el cambio es preguntar por algo que solo
    // tiene una respuesta posible.
    const { servicio, actualizarPicking } = armar({ agendas: AGENDAS_20026 });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }));

    expect(r.oficinas[0].agendas[0].agenda).toBe('RC - Agenda Picking RC - 20026');
    expect(actualizarPicking).toHaveBeenCalledWith('c-rc', expect.objectContaining({ active: false }), 'PE');
  });

  it('también deja fuera las que tienen la vigencia vencida', async () => {
    // Las cuatro RC apartadas del 20026 vencieron el 31-12-2025 y las que se
    // usan llegan a 2030: la fecha es mejor señal que el rótulo del nombre
    const { servicio, actualizarPicking } = armar({
      agendas: [
        {
          scheduleId: 'c-rc',
          nombre: 'Agenda Picking RC - 20026',
          typeOfService: 'RC',
          vigenteHasta: '2030-12-31',
        },
        {
          scheduleId: 'c-vieja',
          nombre: 'Agenda Picking RC del año pasado',
          typeOfService: 'RC',
          vigenteHasta: '2025-12-31',
        },
      ],
    });

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }));

    expect(actualizarPicking).toHaveBeenCalledWith('c-rc', expect.anything(), 'PE');
  });

  it('una vigencia que aún no ha vencido no estorba', async () => {
    const { servicio, actualizarPicking } = armar({
      agendas: [
        {
          scheduleId: 'c-rc',
          nombre: 'Agenda Picking RC - 20026',
          typeOfService: 'RC',
          vigenteHasta: '2030-12-31',
        },
      ],
    });

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }));

    expect(actualizarPicking).toHaveBeenCalledOnce();
  });

  it('se niega si nombran una a propósito, y dice por qué', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: AGENDAS_20026 });

    await expect(
      servicio.editarCapacidad(USUARIO, editar({ agenda: 'Agenda Picking Olva - NO FUNCIONAL', activa: false })),
    ).rejects.toThrow(/NO FUNCIONAL: no se edita desde el chat/);

    expect(actualizarPicking).not.toHaveBeenCalled();
  });

  it('tampoco cuentan para decidir si hay ambigüedad', async () => {
    // Dos utilizables con el mismo servicio: ahí sí hay que preguntar, y las
    // opciones que se ofrecen son solo las que se pueden tocar.
    const { servicio } = armar({
      agendas: [
        ...AGENDAS_20026,
        {
          scheduleId: 'c-rc2',
          nombre: 'Agenda Picking RC turno tarde',
          typeOfService: 'RC',
        },
      ],
    });

    const error = await servicio
      .editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }))
      .catch((e: Error) => e.message);

    expect(error).toMatch(/Hay 2 opciones/);
    expect(error).toMatch(/Agenda Picking RC - 20026/);
    expect(error).toMatch(/turno tarde/);
    expect(error).not.toMatch(/NO FUNCIONAL/);
  });

  it('cuando hay que preguntar, dice que el desempate va en "agenda"', async () => {
    const { servicio } = armar({
      agendas: [
        {
          scheduleId: 'a',
          nombre: 'Agenda Picking RC - 20026',
          typeOfService: 'RC',
        },
        {
          scheduleId: 'b',
          nombre: 'Agenda Picking RC turno tarde',
          typeOfService: 'RC',
        },
      ],
    });

    await expect(servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }))).rejects.toThrow(
      /indicando el nombre exacto en "agenda"/,
    );
  });
});

/**
 * Varias jornadas en una sola llamada.
 *
 * "Cierra la ST y la RC del 20026" es una decisión, no dos. Confirmarla
 * jornada por jornada era lo que convertía una frase en cuatro turnos de chat.
 */
describe('Edición del agente: varias jornadas de una vez', () => {
  /** Dos jornadas utilizables en el mismo almacén */
  const DOS = [
    { scheduleId: 'cap-s', nombre: 'Picking S', typeOfService: 'S' },
    { scheduleId: 'cap-st', nombre: 'Picking ST', typeOfService: 'ST' },
  ];

  it('cambia las dos y devuelve una entrada por agenda', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S, ST', activa: false }));

    expect(r.oficinas[0].agendas).toHaveLength(2);
    expect(r.oficinas[0].agendas.map((a) => a.agenda)).toEqual(['S - Picking S', 'ST - Picking ST']);
    expect(actualizarPicking).toHaveBeenCalledTimes(2);
  });

  it('la lista viene igual aunque se pida una sola', async () => {
    const { servicio } = armar({ agendas: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false }));

    expect(r.oficinas[0].agendas).toHaveLength(1);
  });

  it('una jornada que no existe no arrastra a las demás', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S, ZZ', activa: false }));

    expect(r.oficinas[0].agendas[1].error).toBeTruthy();
    expect(r.oficinas[0].agendas[1].dias).toHaveLength(0);

    // La que sí existe se escribió
    expect(actualizarPicking).toHaveBeenCalledOnce();
    expect(r.resumen.cambiados).toBe(1);
  });

  it('una jornada repetida se escribe una sola vez', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S, s', activa: false }));

    expect(r.oficinas[0].agendas).toHaveLength(1);
    expect(actualizarPicking).toHaveBeenCalledOnce();
  });

  it('hay tope, y remite a la herramienta del CD si son muchas', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: DOS });

    const muchas = Array.from({ length: 31 }, (_, i) => `J${i}`).join(', ');

    await expect(servicio.editarCapacidad(USUARIO, editar({ servicio: muchas, activa: false }))).rejects.toThrow(
      /máximo por vez es 30[\s\S]*herramienta del CD/,
    );

    expect(actualizarPicking).not.toHaveBeenCalled();
  });
});

/**
 * Lo exacto gana sobre lo parecido.
 *
 * El filtro usaba `includes` a secas, así que la jornada "S" casaba también
 * con "ST", "SD" y "SE": no había forma de apuntarla en un almacén que
 * tuviera varias, y la petición se quedaba pidiendo desempatar algo que ya
 * venía sin ambigüedad.
 */
describe('Edición del agente: el servicio se busca exacto primero', () => {
  const VARIAS = [
    { scheduleId: 'cap-s', nombre: 'Picking S', typeOfService: 'S' },
    { scheduleId: 'cap-st', nombre: 'Picking ST', typeOfService: 'ST' },
    { scheduleId: 'cap-sd', nombre: 'Picking SD', typeOfService: 'SD' },
  ];

  it('"S" es la S, no las tres que empiezan por S', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: VARIAS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'S', activa: false }));

    expect(r.oficinas[0].agendas[0].agenda).toBe('S - Picking S');
    expect(actualizarPicking).toHaveBeenCalledOnce();
    expect(actualizarPicking.mock.calls[0][0]).toBe('cap-s');
  });

  it('y sigue valiendo buscar por parte del nombre', async () => {
    const { servicio } = armar({ agendas: VARIAS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'SD', agenda: 'Picking SD', activa: false }));

    expect(r.oficinas[0].agendas[0].agenda).toBe('SD - Picking SD');
  });
});

/**
 * Varias oficinas en una sola llamada.
 *
 * "De los 3 opls desactiva el día 02-10" cambiaba el primero y preguntaba por
 * los otros dos. La consulta ya aceptaba listas; la edición no.
 */
describe('Edición del agente: varias oficinas de una vez', () => {
  const DOS = {
    '20026': [{ scheduleId: 'c-26', nombre: 'Picking S', typeOfService: 'S' }],
    '20096': [{ scheduleId: 'c-96', nombre: 'Picking S', typeOfService: 'S' }],
  };

  it('cambia las dos y devuelve un grupo por oficina', async () => {
    const { servicio, actualizarPicking } = armar({ porAlmacen: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026, 20096', servicio: 'S', activa: false }));

    expect(r.oficinas).toHaveLength(2);
    expect(r.oficinas.map((o) => o.oficina)).toEqual(['20026', '20096']);
    expect(actualizarPicking).toHaveBeenCalledTimes(2);
  });

  /** La frase de la captura: los códigos seguidos, sin comas */
  it('los separa por espacios', async () => {
    const { servicio, listarAgendasPorOficina } = armar({ porAlmacen: DOS });

    await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026 20096', servicio: 'S', activa: false }));

    expect(listarAgendasPorOficina.mock.calls.map((c) => c[0])).toEqual(['20026', '20096']);
  });

  it('la lista viene igual aunque se pida una sola', async () => {
    const { servicio } = armar({ porAlmacen: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026', servicio: 'S', activa: false }));

    expect(r.oficinas).toHaveLength(1);
  });

  it('una que falla no arrastra a las demás', async () => {
    const { servicio, actualizarPicking } = armar({ porAlmacen: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026, 99999', servicio: 'S', activa: false }));

    expect(r.oficinas[1].agendas[0].error).toMatch(/No se encontró el almacén/);
    expect(actualizarPicking).toHaveBeenCalledOnce();
    expect(r.resumen.cambiados).toBe(1);
  });

  it('una repetida se escribe una sola vez', async () => {
    const { servicio, actualizarPicking } = armar({ porAlmacen: DOS });

    const r = await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026, 20026', servicio: 'S', activa: false }));

    expect(r.oficinas).toHaveLength(1);
    expect(actualizarPicking).toHaveBeenCalledOnce();
  });

  it('el historial guarda de qué oficina es cada día', async () => {
    // Con varias, "agenda S del día 2" no dice de cuál almacén se habla
    const { servicio, registrarCambio } = armar({ porAlmacen: DOS });

    await servicio.editarCapacidad(USUARIO, editar({ codigo: '20026, 20096', servicio: 'S', activa: false }));

    const [antes] = registrarCambio.mock.calls[0] as [{ dias: Array<{ oficina: string }> }];

    expect(antes.dias.map((x) => x.oficina)).toEqual(['20026', '20096']);
  });
});

/**
 * El tope que de verdad acota no es el número de oficinas: es cuántos días de
 * agenda se escriben, que es oficinas × jornadas × días y crece muy rápido.
 */
describe('Edición del agente: el tope de escrituras', () => {
  it('más de treinta oficinas se rechaza', async () => {
    const { servicio, actualizarPicking } = armar();
    const codigos = Array.from({ length: 31 }, (_, i) => String(4000 + i)).join(' ');

    await expect(
      servicio.editarCapacidad(USUARIO, editar({ codigo: codigos, servicio: 'S', activa: false })),
    ).rejects.toThrow(/máximo por vez es 30/);

    expect(actualizarPicking).not.toHaveBeenCalled();
  });

  /**
   * Lo que pidió la operación: "desactiva el despacho del 08-10 de estos
   * operadores" con una lista larga. Treinta no los frena el tope; si algo
   * falla después, es por otra cosa.
   */
  it('treinta oficinas no las frena el tope', async () => {
    const { servicio } = armar();
    const codigos = Array.from({ length: 30 }, (_, i) => String(4000 + i)).join(', ');

    const error = await servicio
      .editarCapacidad(USUARIO, editar({ codigo: codigos, servicio: 'S', activa: false }))
      .then(
        () => null,
        (e: Error) => e,
      );

    expect(error?.message ?? '').not.toMatch(/máximo por vez/);
  });

  it('y la multiplicación también, diciendo de dónde sale', async () => {
    const { servicio, actualizarPicking } = armar();

    // 5 oficinas × 2 jornadas × 31 días = 310… con 3 jornadas son 465
    await expect(
      servicio.editarCapacidad(
        USUARIO,
        editar({
          codigo: '1, 2, 3, 4, 5',
          servicio: 'S, ST, RC',
          fecha: MANANA,
          hasta: sumarDias(MANANA, 30),
          activa: false,
        }),
      ),
    ).rejects.toThrow(/5 oficinas × 3 jornada\(s\) × 31 día\(s\)/);

    expect(actualizarPicking).not.toHaveBeenCalled();
  });

  it('pero lo que cabía en una oficina sigue cabiendo', async () => {
    // 1 × 1 × 31 = 31, muy por debajo del tope
    const { servicio } = armar();

    const r = await servicio.editarCapacidad(
      USUARIO,
      editar({
        codigo: '20026',
        servicio: 'S',
        fecha: MANANA,
        hasta: sumarDias(MANANA, 30),
        activa: false,
      }),
    );

    expect(r.oficinas).toHaveLength(1);
  });
});

/**
 * El bucle del operador 1100.
 *
 * Tenía cinco zonas. El backend decía "hay 5 opciones... repite indicando el
 * nombre exacto en \"agenda\"" — pero lo ambiguo era la ZONA. El agente
 * obedecía, mandaba el nombre de la zona en "agenda", el filtro de zona seguía
 * vacío, y el backend respondía exactamente lo mismo. Una y otra vez.
 */
describe('Edición del agente: el mensaje dice en qué campo responder', () => {
  const CINCO_ZONAS = [
    { zoneId: 'z-1', nombre: 'CT Chorrillos - 99 Min' },
    { zoneId: 'z-2', nombre: 'Flota Exclusiva' },
    { zoneId: 'z-3', nombre: 'Centralizado HUB San Luis' },
    { zoneId: 'z-4', nombre: 'Centralizado HUB Cedros' },
    { zoneId: 'z-5', nombre: 'Centralizado HUB Surquillo' },
  ];

  function conZonas(zonas = CINCO_ZONAS) {
    const base = armar();
    const despacho = (base.servicio as unknown as { despacho: { listarZonas: unknown } }).despacho;

    (despacho as { listarZonas: unknown }).listarZonas = vi.fn().mockResolvedValue(zonas);

    return base;
  }

  it('si lo ambiguo es la zona, dice "zona" y no "agenda"', async () => {
    const { servicio } = conZonas();

    await expect(
      servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1100', activa: false })),
    ).rejects.toThrow(/nombre exacto en "zona"/);
  });

  it('y ofrece "todas" como salida', async () => {
    const { servicio } = conZonas();

    await expect(
      servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1100', activa: false })),
    ).rejects.toThrow(/"zona": "todas"/);
  });

  it('nombrar la zona desempata', async () => {
    const { servicio, actualizarDespacho } = conZonas();

    await servicio.editarCapacidad(
      USUARIO,
      editar({
        tipo: 'despacho',
        codigo: '1100',
        zona: 'CT Chorrillos - 99 Min',
        activa: false,
      }),
    );

    expect(actualizarDespacho).toHaveBeenCalledOnce();
    expect(actualizarDespacho.mock.calls[0][1]).toBe('z-1');
  });
});

/**
 * "A todos" es una respuesta explícita, y ahora se puede atender.
 *
 * Omitir el campo y escribir "todas" NO son lo mismo: el silencio sigue
 * provocando la pregunta —no se elige por nadie— y "todas" la contesta.
 */
describe('Edición del agente: "todas" las agendas', () => {
  const TRES = [
    { scheduleId: 'c-1', nombre: 'Picking RC uno', typeOfService: 'RC' },
    { scheduleId: 'c-2', nombre: 'Picking RC dos', typeOfService: 'RC' },
    { scheduleId: 'c-3', nombre: 'Picking RC tres', typeOfService: 'RC' },
  ];

  it('sin decir nada, sigue preguntando', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: TRES });

    await expect(servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', activa: false }))).rejects.toThrow(
      /no voy a elegir por ti/,
    );

    expect(actualizarPicking).not.toHaveBeenCalled();
  });

  it('con "todas", las toca todas', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: TRES });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', agenda: 'todas', activa: false }));

    expect(r.oficinas[0].agendas).toHaveLength(3);
    expect(actualizarPicking).toHaveBeenCalledTimes(3);
  });

  it('"todas" no se usa como nombre a buscar', async () => {
    // Si viajara como filtro, buscaría una agenda llamada "todas"
    const { servicio } = armar({ agendas: TRES });

    const r = await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', agenda: 'todos', activa: false }));

    expect(r.oficinas[0].agendas).toHaveLength(3);
  });

  it('y nombrar una sigue tocando solo esa', async () => {
    const { servicio, actualizarPicking } = armar({ agendas: TRES });

    await servicio.editarCapacidad(USUARIO, editar({ servicio: 'RC', agenda: 'Picking RC dos', activa: false }));

    expect(actualizarPicking).toHaveBeenCalledOnce();
    expect(actualizarPicking.mock.calls[0][0]).toBe('c-2');
  });
});

/**
 * Editar recepción desde el chat.
 *
 * Lo que se vigila aquí es lo que cuesta caro: que la agenda se resuelva **una
 * vez por agenda y no una por día**. Con un rango de treinta y un días la
 * diferencia son treinta relecturas de una respuesta que trae dos mil días.
 */
describe('Editar recepción', () => {
  const editar = (extra: Record<string, unknown> = {}) => ({
    tipo: 'recepcion' as const,
    codigo: '20021',
    fecha: HOY,
    activa: false,
    ...extra,
  });

  it('va por su rama, no por la de despacho', async () => {
    const { servicio, prepararAgenda, actualizarDespacho } = armar();

    await servicio.editarCapacidad(USUARIO, editar() as never);

    expect(prepararAgenda).toHaveBeenCalled();
    expect(actualizarDespacho).not.toHaveBeenCalled();
  });

  it('resuelve la agenda una sola vez para todo el rango', async () => {
    const { servicio, prepararAgenda } = armar();

    await servicio.editarCapacidad(USUARIO, editar({ hasta: sumarDias(HOY, 4) }) as never);

    expect(prepararAgenda).toHaveBeenCalledTimes(1);
  });

  it('y escribe con la agenda ya preparada, no volviéndola a resolver', async () => {
    const { servicio, guardarDia } = armar();

    await servicio.editarCapacidad(USUARIO, editar() as never);

    expect(guardarDia).toHaveBeenCalledWith(
      { capacityId: 'r-se-cap' },
      expect.objectContaining({ active: false }),
      'PE',
    );
  });

  it('deja el asignado como estaba si no se pide otro', async () => {
    const { servicio, guardarDia } = armar();

    await servicio.editarCapacidad(USUARIO, editar() as never);

    expect(guardarDia.mock.calls[0][1]).toMatchObject({ assigned: 50 });
  });
});

/**
 * "Pon la disponibilidad de la 1401 en 30": se pedía como asignado 30 y el
 * día, con 94 ocupados, se negaba. Lo disponible fija el asignado con lo
 * ocupado de ESE día.
 */
describe('Edición del agente: la disponibilidad', () => {
  it('disponible 30 con 120 ocupados deja el asignado en 150', async () => {
    const { servicio, actualizarDespacho } = armar();
    await servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1130', disponible: 30 }));
    expect(actualizarDespacho.mock.calls[0][3]).toMatchObject({ assigned: 150, active: true });
  });

  it('asignado y disponible a la vez no: el disponible ya fija el asignado', async () => {
    const { servicio, actualizarDespacho } = armar();
    await expect(
      servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1130', asignado: 200, disponible: 30 })),
    ).rejects.toThrow(/"asignado" o "disponible", no los dos/);
    expect(actualizarDespacho).not.toHaveBeenCalled();
  });
});

/**
 * Cambiar algo sobre lo que enseñó un atajo ("BT LIMA"): cada
 * código va con la zona y la agenda que ella guarda. Antes se volvía a buscar
 * entre todas las zonas del operador, se preguntaba cuál y, con un "a todas",
 * se cambiaba también la que el atajo no enseña.
 */
describe('Edición del agente: sobre un atajo', () => {
  const DOS_ZONAS = [
    { zoneId: 'z-1', nombre: 'Agenda 1401 - Suc. Aldea 6 Lima/Metropolitana' },
    { zoneId: 'z-2', nombre: 'Zona 1401 - Suc. Aldea 6 Lima/Metropolitana BT' },
  ];
  const BT_LIMA = {
    nombre: 'BT LIMA',
    agendas: [
      { codigo: '1401', servicio: null, zona: 'Agenda 1401', agenda: null },
      { codigo: '1402', servicio: null, zona: 'Agenda 1402', agenda: null },
    ],
  };

  function conAtajo() {
    const base = armar({ atajo: BT_LIMA });
    const despacho = (base.servicio as unknown as { despacho: { listarZonas: unknown } }).despacho;
    (despacho as { listarZonas: unknown }).listarZonas = vi.fn((codigo: string) =>
      Promise.resolve(
        codigo === '1401'
          ? DOS_ZONAS
          : [
              { zoneId: 'z-9', nombre: `Agenda ${codigo} - Suc. Aldea 6 Perif.` },
              { zoneId: 'z-8', nombre: `Zona ${codigo} BT` },
            ],
      ),
    );
    return base;
  }

  it('sin el atajo, el 1401 tiene dos zonas y pregunta cuál', async () => {
    const { servicio } = conAtajo();
    await expect(
      servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1401', activa: false })),
    ).rejects.toThrow(/nombre exacto en "zona"/);
  });

  it('con ella, cambia solo la zona guardada, sin preguntar', async () => {
    const { servicio, actualizarDespacho } = conAtajo();
    await servicio.editarCapacidad(
      USUARIO,
      editar({ tipo: 'despacho', codigo: '1401', disponible: 30, atajo: 'bt lima' }),
    );
    expect(actualizarDespacho).toHaveBeenCalledOnce();
    expect(actualizarDespacho.mock.calls[0].slice(0, 3)).toEqual(['1401', 'z-1', 'ms-1']);
  });

  it('"todos" son todos los códigos del atajo, cada uno con su zona', async () => {
    const { servicio, actualizarDespacho } = conAtajo();
    const r = await servicio.editarCapacidad(
      USUARIO,
      editar({ tipo: 'despacho', codigo: 'todos', activa: false, atajo: 'BT LIMA' }),
    );
    expect(r.oficinas.map((o) => o.oficina)).toEqual(['1401', '1402']);
    expect(actualizarDespacho.mock.calls.map((c) => c[1])).toEqual(['z-1', 'z-9']);
  });

  it('un código que no está en ella se cambia como siempre', async () => {
    const { servicio } = conAtajo();
    await expect(
      servicio.editarCapacidad(USUARIO, editar({ tipo: 'despacho', codigo: '1404', activa: false, atajo: 'BT LIMA' })),
    ).rejects.toThrow(/nombre exacto en "zona"/);
  });

  it('lo que se dice explícitamente manda sobre lo guardado', async () => {
    const { servicio, actualizarDespacho } = conAtajo();
    await servicio.editarCapacidad(
      USUARIO,
      editar({ tipo: 'despacho', codigo: '1401', zona: 'BT', activa: false, atajo: 'BT LIMA' }),
    );
    expect(actualizarDespacho.mock.calls[0][1]).toBe('z-2');
  });
});
