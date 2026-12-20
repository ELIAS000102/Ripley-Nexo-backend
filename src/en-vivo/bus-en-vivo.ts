import { Injectable } from '@nestjs/common';

/** Lo que le pasa a una persona y su panel tiene que saber ya (p. ej. «tienes un aviso nuevo») */
export interface AvisoPersonal {
  usuarioId: string;
  /** El nombre del evento que le llega al panel: 'avisos'… */
  evento: string;
  datos?: unknown;
}

type Oyente = (aviso: AvisoPersonal) => void;

/**
 * El buzón entre quien cambia algo y el canal «en vivo». No importa nada a
 * propósito: así cualquier service (las notificaciones, por ejemplo) puede
 * avisar sin crear un ciclo de imports con el canal, que sí conoce los reportes.
 */
@Injectable()
export class BusEnVivo {
  private readonly oyentes = new Set<Oyente>();

  escuchar(oyente: Oyente): () => void {
    this.oyentes.add(oyente);
    return () => this.oyentes.delete(oyente);
  }

  /** Avisar nunca rompe a quien avisa */
  avisarA(usuarioId: string, evento: string, datos?: unknown): void {
    for (const oyente of this.oyentes) {
      try {
        oyente({ usuarioId, evento, datos });
      } catch {
        /* el canal se ocupa de sus errores */
      }
    }
  }
}
