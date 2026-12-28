import { Module } from '@nestjs/common';
import { LimpiezaService } from './limpieza.service.js';

/** Lo que caduca en la base: chats y registro de uso (2 meses), turnos del agente y peticiones del G12 (30 días). */
@Module({ providers: [LimpiezaService] })
export class LimpiezaModule {}
