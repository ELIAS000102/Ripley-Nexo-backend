import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Usuario } from '../seguridad/sesion/decorators/usuario.decorator.js';
import type { UsuarioAutenticado } from '../nucleo/contexto/usuario.interface.js';
import { EnVivoService } from './en-vivo.service.js';

/** Un comentario cada 25 s: que ningún proxy dé la conexión por muerta */
export const LATIDO_MS = 25_000;
/**
 * Cada 20 min se cierra y el panel se reconecta con su token de ese momento:
 * una sesión cerrada o caducada no sigue recibiendo.
 */
export const DURACION_MS = 20 * 60_000;

/**
 * Nexo en vivo. Silvana no lo alcanza: no lleva `@PermitidoAgente()`, y es
 * del panel, no del chat.
 */
@Controller('en-vivo')
export class EnVivoController {
  constructor(private readonly enVivo: EnVivoService) {}

  /**
   * GET /en-vivo — un flujo text/event-stream que no se cierra (hasta 20 min):
   * al conectarse, `hola` y el estado de cada reporte; después, cada cambio.
   * Eventos: `hola` {avisos}, `estado` {reporte, pais, datos}, `mio` {reporte}
   * (relee tu estado de ese reporte) y `avisos` (tienes una notificación nueva).
   */
  @Get()
  abrir(@Usuario() usuario: UsuarioAutenticado, @Req() req: Request, @Res() res: Response): void {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // Que ningún proxy lo guarde para mandarlo de una vez
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 5000\n\n');

    const escribir = (texto: string) => {
      if (res.writableEnded || res.destroyed) throw new Error('El panel ya no está');
      res.write(texto);
    };
    const dejar = this.enVivo.suscribir({
      usuarioId: usuario.id,
      enviar: (evento, datos) => escribir(`event: ${evento}\ndata: ${JSON.stringify(datos)}\n\n`),
    });
    const latido = setInterval(() => {
      try {
        escribir(': latido\n\n');
      } catch {
        cerrar();
      }
    }, LATIDO_MS);
    const fin = setTimeout(() => cerrar(), DURACION_MS);
    let cerrado = false;
    function cerrar() {
      if (cerrado) return;
      cerrado = true;
      clearInterval(latido);
      clearTimeout(fin);
      dejar();
      if (!res.writableEnded) res.end();
    }
    req.on('close', cerrar);
    res.on('close', cerrar);
  }
}
