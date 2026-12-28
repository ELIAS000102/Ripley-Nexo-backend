import { Module } from '@nestjs/common';
import { SaludController } from './salud.controller.js';

/** La dirección que mira Railway para saber si el servidor nuevo ya atiende */
@Module({ controllers: [SaludController] })
export class SaludModule {}
