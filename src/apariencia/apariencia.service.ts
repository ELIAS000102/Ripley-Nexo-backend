import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { EnVivoService } from '../en-vivo/en-vivo.service.js';
import { ContextoPeticion } from '../nucleo/contexto/contexto-peticion.service.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { faltaTabla, falloSupabase } from '../nucleo/supabase/errores.js';
import { SupabaseService } from '../nucleo/supabase/supabase.service.js';
import { PerfilService } from '../seguridad/sesion/perfil.service.js';
import { APARIENCIAS, type Apariencia } from './dto/apariencia.dto.js';

const TABLA = 'nexo_apariencia';
const FALTA_SQL = 'Falta crear la tabla de la apariencia: ejecuta docs/sql/supabase/16-apariencia.sql en Supabase.';

/** Los nombres con que puede estar escrito el rol en `profiles` (se asigna por SQL, a mano) */
const ROLES_DESARROLLADOR = ['desarrollador', 'developer'];

/** La lectura es pública: que abrir muchos paneles no sea una consulta a la base por cada uno */
export const VIGENCIA_MS = 60_000;

/** Lo que devuelve la API: qué apariencia está elegida para todos */
export interface AparienciaElegida {
  apariencia: Apariencia;
}

export const esDesarrollador = (rol: string | null | undefined): boolean =>
  ROLES_DESARROLLADOR.includes((rol ?? '').trim().toLowerCase());

/**
 * La apariencia de Nexo (la normal o una de temporada), la misma para todos.
 * La cambia un desarrollador desde Ajustes, sin tocar el código, y llega al
 * momento a los paneles abiertos.
 */
@Injectable()
export class AparienciaService {
  private readonly logger = new Logger(AparienciaService.name);
  private guardada: { valor: Apariencia; hasta: number } | null = null;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly perfiles: PerfilService,
    private readonly contexto: ContextoPeticion,
    private readonly enVivo: EnVivoService,
  ) {}

  /** La elegida. Si nadie ha elegido, o falta el SQL, va por fecha, como siempre */
  async leer(): Promise<AparienciaElegida> {
    if (this.guardada && this.guardada.hasta > Date.now()) return { apariencia: this.guardada.valor };

    const { data, error } = await this.supabase.admin.from(TABLA).select('apariencia').maybeSingle();
    if (error && !faltaTabla(error)) falloSupabase(this.logger, error, 'leer la apariencia');

    const valor = APARIENCIAS.find((a) => a === data?.apariencia) ?? 'fecha';
    this.recordar(valor);
    return { apariencia: valor };
  }

  async cambiar(apariencia: Apariencia, usuario: UsuarioAutenticado): Promise<AparienciaElegida> {
    const perfil = await this.perfiles.obtener(usuario.id, usuario.email);
    if (!esDesarrollador(perfil.rol))
      throw new ForbiddenException('Solo un desarrollador puede cambiar la apariencia de Nexo.');

    const antes = await this.leer();
    const { error } = await this.supabase.admin
      .from(TABLA)
      .upsert(
        { id: true, apariencia, cambiada_por: usuario.email, cambiada_en: new Date().toISOString() },
        { onConflict: 'id' },
      );
    if (error) falloSupabase(this.logger, error, 'guardar la apariencia', FALTA_SQL);

    this.recordar(apariencia);
    const elegida = { apariencia };
    this.contexto.registrarCambio({ ...antes }, elegida);
    this.enVivo.enviarATodos('apariencia', elegida);
    return elegida;
  }

  private recordar(valor: Apariencia): void {
    this.guardada = { valor, hasta: Date.now() + VIGENCIA_MS };
  }
}
