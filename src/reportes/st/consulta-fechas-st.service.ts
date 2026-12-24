import { BadRequestException, Injectable } from '@nestjs/common';
import { hoyEnPais } from '../../nucleo/fechas.js';
import { ConfiguracionStService } from './configuracion-st.service.js';
import {
  bloqueoDeRecepcion,
  leerCodigoTienda,
  leerFecha,
  ordenDeFechas,
  recepcionPorMalla,
  transferenciaPorMalla,
  type BloqueoDeRecepcion,
  type BuscarFecha,
  type FechaPorMalla,
  type OrdenFechas,
} from './fechas-malla-st.js';
import type { InfoMallaSt } from './interfaces/reporte-st.interface.js';
import { mallasDeTienda, ReporteStService } from './reporte-st.service.js';

/** Una fila de la consulta, en el mismo orden en que se pegó */
export interface FilaFechaSt {
  codigo: string;
  tienda: string | null;
  /** La fecha que se dio, ya leída */
  dada: string | null;
  resultado: FechaPorMalla | null;
  bloqueo: BloqueoDeRecepcion | null;
  error: string | null;
}

export interface ConsultaFechasSt {
  buscar: BuscarFecha;
  malla: InfoMallaSt;
  orden: OrdenFechas;
  filas: FilaFechaSt[];
}

/**
 * Las fechas de una lista de tiendas según la malla vinculada al Reporte ST:
 * las mismas reglas que el reporte (la base, o la de un evento en su vigencia),
 * para cualquier fecha y sin actualizarlo. No llama a Ripley.
 */
@Injectable()
export class ConsultaFechasStService {
  constructor(
    private readonly configuracion: ConfiguracionStService,
    private readonly reporte: ReporteStService,
  ) {}

  async consultar(
    pais: string,
    buscar: BuscarFecha,
    filas: { codigo?: string; fecha?: string }[],
    hoy = hoyEnPais(pais),
  ): Promise<ConsultaFechasSt> {
    const { configuracion } = await this.configuracion.actual(pais);
    const mallas = await this.reporte.mallasDelPais(pais, configuracion.grupoLeadtimeId);
    // Sin ninguna matriz, todas las filas darían el mismo error: se dice una vez
    if (!mallas.valle.size && !mallas.eventos.length)
      throw new BadRequestException(mallas.info.aviso ?? `No hay ninguna malla cargada en ${pais}.`);

    const nombres = new Map(configuracion.grupos.flatMap((g) => g.tiendas.map((t) => [t.codigo, t.nombre] as const)));
    const orden = ordenDeFechas(filas.map((f) => f.fecha ?? ''));

    const responder = (f: { codigo?: string; fecha?: string }): FilaFechaSt => {
      const escrito = (f.codigo ?? '').trim();
      const fecha = (f.fecha ?? '').trim();
      const codigo = leerCodigoTienda(escrito);
      const dada = fecha ? leerFecha(fecha, orden, hoy) : null;
      const fila = { codigo: codigo ?? escrito, tienda: null, dada, resultado: null, bloqueo: null };
      if (!codigo)
        return {
          ...fila,
          error: escrito ? 'No es un código de tienda (de 3 a 6 cifras).' : 'Falta el código de tienda.',
        };

      const valle = mallas.valle.get(codigo) ?? null;
      const deTienda = mallasDeTienda(pais, codigo, valle, mallas.eventos, 'auto');
      const conNombre = { ...fila, tienda: nombres.get(codigo) ?? deTienda.candidatas[0]?.tienda.tienda ?? null };
      if (!deTienda.candidatas.length)
        return {
          ...conNombre,
          error: `La tienda no está en la malla "${mallas.info.grupo?.nombre ?? mallas.info.base}".`,
        };
      if (!dada)
        return { ...conNombre, error: fecha ? `"${fecha}" no es una fecha: usa día/mes/año.` : 'Falta la fecha.' };

      const r = buscar === 'recepcion' ? recepcionPorMalla(dada, deTienda) : transferenciaPorMalla(dada, deTienda);
      if ('error' in r) return { ...conNombre, error: r.error };
      const recepcion = buscar === 'recepcion' ? r.fecha : dada;
      return {
        ...conNombre,
        resultado: r,
        bloqueo: bloqueoDeRecepcion(recepcion, codigo, deTienda, configuracion.bloqueos),
        error: null,
      };
    };
    return { buscar, malla: mallas.info, orden, filas: filas.map(responder) };
  }
}
