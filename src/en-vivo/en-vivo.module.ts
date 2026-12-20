import { Global, Module } from '@nestjs/common';
import { BusEnVivo } from './bus-en-vivo.js';
import { EnVivoController } from './en-vivo.controller.js';
import { EnVivoService } from './en-vivo.service.js';

/**
 * Nexo en vivo: el backend empuja a los paneles conectados lo que cambia en
 * los reportes, en vez de que cada pestaña pregunte cada pocos segundos.
 * Global para que cualquier service pueda avisar por el bus sin importarlo.
 */
@Global()
@Module({
  controllers: [EnVivoController],
  providers: [BusEnVivo, EnVivoService],
  exports: [BusEnVivo, EnVivoService],
})
export class EnVivoModule {}
