import { Module } from '@nestjs/common';
import { EnVivoController } from './en-vivo.controller.js';
import { EnVivoService } from './en-vivo.service.js';

/**
 * Nexo en vivo: el backend empuja a los paneles conectados lo que cambia en
 * los reportes, en vez de que cada pestaña pregunte cada pocos segundos.
 */
@Module({
  controllers: [EnVivoController],
  providers: [EnVivoService],
  exports: [EnVivoService],
})
export class EnVivoModule {}
