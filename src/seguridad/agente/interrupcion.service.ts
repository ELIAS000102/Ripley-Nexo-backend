import { Injectable, Logger } from '@nestjs/common';

/** Lo que dura el recuerdo de una petición: de sobra para que termine */
const VIGENCIA_MS = 15 * 60 * 1000;

/** Tope de peticiones recordadas, para que la memoria no crezca sin control */
const MAX_PETICIONES = 2000;

/**
 * Las peticiones al agente que una persona decidió detener.
 *
 * El panel le pone a cada mensaje un id de petición. "Detener" lo apunta aquí, y
 * el agente lo mira antes de cada etapa, de cada consulta y de cada cambio: en
 * cuanto lo ve, cierra el turno y no lee ni escribe nada más.
 *
 * Va por persona: detener una petición con la cuenta de otra no toca nada.
 *
 * Vive en memoria del proceso, como el modo: es algo de minutos, y un reinicio
 * corta igualmente las peticiones en curso.
 */
@Injectable()
export class InterrupcionAgenteService {
  private readonly logger = new Logger(InterrupcionAgenteService.name);

  /** "usuario:petición" → cuándo la detuvo */
  private readonly detenidas = new Map<string, number>();

  /** La persona pulsó "Detener" */
  interrumpir(peticion: string, usuarioId: string): { interrumpida: true } {
    const clave = this.clave(peticion, usuarioId);
    this.detenidas.delete(clave);
    this.detenidas.set(clave, Date.now());
    this.limpiar();
    this.logger.log(`Petición del agente detenida por ${usuarioId}`);
    return { interrumpida: true };
  }

  /** Lo que pregunta el agente antes de seguir con esa petición */
  estaInterrumpida(peticion: string | null | undefined, usuarioId: string): boolean {
    if (!peticion) return false;
    const clave = this.clave(peticion, usuarioId);
    const t = this.detenidas.get(clave);
    if (t === undefined) return false;
    if (Date.now() - t <= VIGENCIA_MS) return true;
    this.detenidas.delete(clave);
    return false;
  }

  private clave(peticion: string, usuarioId: string) {
    return `${usuarioId}:${peticion}`;
  }

  /** Si ya hay demasiadas, quita las caducadas y después las más antiguas */
  private limpiar(): void {
    if (this.detenidas.size <= MAX_PETICIONES) return;
    const limite = Date.now() - VIGENCIA_MS;
    for (const [clave, t] of this.detenidas) if (t < limite) this.detenidas.delete(clave);
    while (this.detenidas.size > MAX_PETICIONES) {
      this.detenidas.delete(this.detenidas.keys().next().value as string);
    }
  }
}
