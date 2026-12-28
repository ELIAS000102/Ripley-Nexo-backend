import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { faltaFuncion } from '../nucleo/supabase/errores.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';

/** La primera, con el arranque ya pasado; después, una al día */
export const PRIMERA_MS = 5 * 60_000;
export const CADA_MS = 24 * 60 * 60_000;

/**
 * Una vez al día borra lo que ya caducó: los mensajes del agente y el registro
 * de uso de hace más de 2 meses, y los turnos del agente y las peticiones del G12
 * de hace más de 30 días.
 *
 * Qué se borra y desde cuándo lo dice la base (`nexo_limpiar_antiguos()`, en
 * docs/sql/supabase/15-limpieza.sql): aquí solo se le avisa. Sin ese script no
 * se borra nada.
 */
@Injectable()
export class LimpiezaService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LimpiezaService.name);
  private readonly relojes: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly supabase: SupabaseService) {}

  onApplicationBootstrap(): void {
    // En las pruebas no se toca la base
    if (!process.env.VITEST) this.programar();
  }

  onModuleDestroy(): void {
    this.relojes.forEach(clearTimeout);
  }

  programar(): void {
    this.relojes.push(
      setTimeout(() => void this.limpiar(), PRIMERA_MS),
      setInterval(() => void this.limpiar(), CADA_MS),
    );
    this.relojes.forEach((r) => r.unref?.());
  }

  /** Nunca rompe nada: si falla, se anota y se intenta al día siguiente */
  async limpiar(): Promise<void> {
    try {
      const { data, error } = await this.supabase.admin.rpc('nexo_limpiar_antiguos');
      if (faltaFuncion(error))
        this.logger.warn('No se borra lo antiguo: falta ejecutar docs/sql/supabase/15-limpieza.sql en Supabase');
      else if (error) this.logger.warn(`No se pudo borrar lo antiguo: ${error.message}`);
      else this.logger.log(`Limpieza diaria: ${JSON.stringify(data)}`);
    } catch (e) {
      this.logger.warn(`No se pudo borrar lo antiguo: ${(e as Error).message}`);
    }
  }
}
