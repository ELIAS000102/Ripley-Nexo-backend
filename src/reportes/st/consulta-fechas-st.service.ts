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
  /** Con qué grupo de Lead time se calculó */
  leadtime: string | null;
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
    const mallas = await this.reporte.mallasPorGrupo(pais, configuracion);
    // Sin ninguna matriz, todas las filas darían el mismo error: se dice una vez
    if (mallas.todas.every((m) => !m.valle.size && !m.eventos.length))
      throw new BadRequestException(mallas.info.aviso ?? `No hay ninguna malla cargada en ${pais}.`);

    const delReporte = new Map(
      configuracion.grupos.flatMap((g) =>
        g.tiendas.map((t) => [t.codigo, { nombre: t.nombre, grupo: g.nombre }] as const),
      ),
    );
    /** La malla de una tienda: la de su grupo; si no está en el reporte, la primera vinculada que la tenga */
    const mallasDe = (codigo: string) => {
      const suya = delReporte.get(codigo);
      if (suya) return mallas.deGrupo(suya.grupo);
      return mallas.todas.find((m) => m.valle.has(codigo) || m.eventos.some((e) => e.porCodigo.has(codigo))) ?? null;
    };
    const vinculadas = (mallas.info.grupos ?? []).map((g) => `"${g.nombre}"`).join(', ');
    const orden = ordenDeFechas(filas.map((f) => f.fecha ?? ''));

    const responder = (f: { codigo?: string; fecha?: string }): FilaFechaSt => {
      const escrito = (f.codigo ?? '').trim();
      const fecha = (f.fecha ?? '').trim();
      const codigo = leerCodigoTienda(escrito);
      const dada = fecha ? leerFecha(fecha, orden, hoy) : null;
      const fila = { codigo: codigo ?? escrito, tienda: null, dada, leadtime: null, resultado: null, bloqueo: null };
      if (!codigo)
        return {
          ...fila,
          error: escrito ? 'No es un código de tienda (de 3 a 6 cifras).' : 'Falta el código de tienda.',
        };

      const hallada = mallasDe(codigo);
      const m = hallada ?? mallas.todas[0];
      const deTienda = mallasDeTienda(pais, codigo, m.valle.get(codigo) ?? null, m.eventos, 'auto');
      const conNombre = {
        ...fila,
        tienda: delReporte.get(codigo)?.nombre ?? deTienda.candidatas[0]?.tienda.tienda ?? null,
        leadtime: hallada?.info.grupo?.nombre ?? null,
      };
      if (!deTienda.candidatas.length)
        return {
          ...conNombre,
          error:
            !hallada && vinculadas
              ? `La tienda no está en ninguna de las mallas vinculadas (${vinculadas}).`
              : `La tienda no está en la malla "${m.info.grupo?.nombre ?? m.info.base}".`,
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
