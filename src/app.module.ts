import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import configuration from './config/configuration.js';
import { AuthModule } from './seguridad/sesion/auth.module.js';
import { SupabaseAuthGuard } from './seguridad/sesion/guards/supabase-auth.guard.js';
import { AuditoriaModule } from './auditoria/auditoria.module.js';
import { AuditoriaInterceptor } from './auditoria/auditoria.interceptor.js';
import { ContextoModule } from './nucleo/contexto/contexto.module.js';
import { ContextoPeticionMiddleware } from './nucleo/contexto/contexto-peticion.middleware.js';
import { SimulacroInterceptor } from './auditoria/simulacro.interceptor.js';
import { AgenteModule } from './agente/agente.module.js';
import { ChatsModule } from './chats/chats.module.js';
import { AgenteGuard } from './seguridad/agente/agente.guard.js';
import { CifradoModule } from './nucleo/cifrado/cifrado.module.js';
import { SupabaseModule } from './nucleo/supabase/supabase.module.js';
import { TokenRipleyModule } from './ripley/token/token-ripley.module.js';
import { PickingModule } from './agendas/picking/picking.module.js';
import { DespachoModule } from './agendas/despacho/despacho.module.js';
import { RecepcionModule } from './agendas/recepcion/recepcion.module.js';
import { TransferenciaAgendasModule } from './agendas/transferencia/transferencia-agendas.module.js';
import { CdsModule } from './reportes/cds/cds.module.js';
import { ReporteStModule } from './reportes/st/reporte-st.module.js';
import { G12Module } from './reportes/g12/g12.module.js';
import { OplMasivoModule } from './configuracion/tipo-servicio/opl-masivo/opl-masivo.module.js';
import { OplModule } from './configuracion/tipo-servicio/opl/opl.module.js';
import { TransfModule } from './configuracion/transf-suc/transf.module.js';
import { RutasModule } from './configuracion/rutas/rutas.module.js';
import { MapaRutasModule } from './mapa-rutas/mapa-rutas.module.js';
import { AtajosModule } from './configuracion/atajos/atajos.module.js';
import { RutinasModule } from './rutinas/rutinas.module.js';
import { NotificacionesModule } from './notificaciones/notificaciones.module.js';
import { SimulacionModule } from './simulacion/simulacion.module.js';
import { LeadTimeModule } from './lead_time/lead-time.module.js';
import { TareasModule } from './tareas/tareas.module.js';
import { N8nModule } from './n8n/n8n.module.js';
import { AgenteV3Module } from './agente-v3/agente-v3.module.js';
import { EnVivoModule } from './en-vivo/en-vivo.module.js';

/**
 * Módulo raíz: registra la configuración global (variables de entorno),
 * cada feature de agendas/configuración/reportes de Ripley como módulo
 * independiente, y dos piezas que aplican a toda la aplicación —
 * el guard que exige sesión y el interceptor que registra el uso.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    ContextoModule,
    SupabaseModule,
    CifradoModule,
    AuthModule,
    AuditoriaModule,
    TokenRipleyModule,
    PickingModule,
    DespachoModule,
    RecepcionModule,
    TransferenciaAgendasModule,
    CdsModule,
    ReporteStModule,
    G12Module,
    OplMasivoModule,
    OplModule,
    TransfModule,
    RutasModule,
    MapaRutasModule,
    AtajosModule,
    RutinasModule,
    NotificacionesModule,
    EnVivoModule,
    SimulacionModule,
    LeadTimeModule,
    TareasModule,
    AgenteModule,
    // La v3 del agente, mientras se construye junto a la v2 (agente-v3/PLAN.md)
    AgenteV3Module,
    ChatsModule,
    // Borra cada día las ejecuciones viejas de n8n
    N8nModule,
  ],
  providers: [
    // Toda ruta exige sesión salvo las marcadas con @Publico()
    { provide: APP_GUARD, useClass: SupabaseAuthGuard },
    // Después de autenticar: si la petición viene del agente de IA, solo la
    // dejan pasar los endpoints marcados con @PermitidoAgente()
    { provide: APP_GUARD, useClass: AgenteGuard },
    // Corre después del guard: registra la operación con el usuario ya resuelto
    { provide: APP_INTERCEPTOR, useClass: AuditoriaInterceptor },
    // Una respuesta en simulacro lo dice: su "después" es lo que quedaría
    { provide: APP_INTERCEPTOR, useClass: SimulacroInterceptor },
  ],
})
export class AppModule implements NestModule {
  /** Abre el contexto de la petición antes que nada, para toda la petición */
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ContextoPeticionMiddleware).forRoutes('*');
  }
}
