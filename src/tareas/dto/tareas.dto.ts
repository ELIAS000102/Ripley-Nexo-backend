import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf } from 'class-validator';

/** Las columnas del tablero, en orden */
export const ESTADOS = ['pendiente', 'en_curso', 'en_revision', 'hecha'] as const;
export type EstadoTarea = (typeof ESTADOS)[number];

export const PRIORIDADES = ['baja', 'media', 'alta'] as const;
export type PrioridadTarea = (typeof PRIORIDADES)[number];

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const recortar = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** "" en un campo opcional es quitarlo: llega como null */
const vacioEsNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? null : recortar({ value });

/** POST /tareas: una tarea nueva */
export class TareaDto {
  @Transform(recortar)
  @IsString()
  @Length(3, 120, { message: 'el título va de 3 a 120 caracteres' })
  titulo: string;

  @IsOptional()
  @Transform(vacioEsNull)
  @IsString()
  @MaxLength(2000)
  descripcion?: string | null;

  @IsOptional()
  @IsIn(ESTADOS, { message: `estado es uno de: ${ESTADOS.join(', ')}` })
  estado?: EstadoTarea;

  @IsOptional()
  @IsIn(PRIORIDADES, { message: `prioridad es una de: ${PRIORIDADES.join(', ')}` })
  prioridad?: PrioridadTarea;

  /** Un usuario del panel; null es dejarla sin responsable */
  @IsOptional()
  @Transform(vacioEsNull)
  @ValidateIf((_, v) => v !== null)
  @IsUUID('all', { message: 'responsableId es el id de un usuario del panel' })
  responsableId?: string | null;

  /** AAAA-MM-DD; null es quitarla */
  @IsOptional()
  @Transform(vacioEsNull)
  @ValidateIf((_, v) => v !== null)
  @Matches(FECHA, { message: 'fechaLimite va como AAAA-MM-DD' })
  fechaLimite?: string | null;
}

/** PUT /tareas/:id: lo que no se manda se queda como estaba */
export class EditarTareaDto {
  @IsOptional()
  @Transform(recortar)
  @IsString()
  @Length(3, 120, { message: 'el título va de 3 a 120 caracteres' })
  titulo?: string;

  @IsOptional()
  @Transform(vacioEsNull)
  @IsString()
  @MaxLength(2000)
  descripcion?: string | null;

  @IsOptional()
  @IsIn(PRIORIDADES, { message: `prioridad es una de: ${PRIORIDADES.join(', ')}` })
  prioridad?: PrioridadTarea;

  @IsOptional()
  @Transform(vacioEsNull)
  @ValidateIf((_, v) => v !== null)
  @IsUUID('all', { message: 'responsableId es el id de un usuario del panel' })
  responsableId?: string | null;

  @IsOptional()
  @Transform(vacioEsNull)
  @ValidateIf((_, v) => v !== null)
  @Matches(FECHA, { message: 'fechaLimite va como AAAA-MM-DD' })
  fechaLimite?: string | null;
}

/** PUT /tareas/:id/estado: mover la tarea de columna */
export class MoverTareaDto {
  @IsIn(ESTADOS, { message: `estado es uno de: ${ESTADOS.join(', ')}` })
  estado: EstadoTarea;
}

/** GET /tareas: filtros del tablero */
export class FiltroTareasDto {
  /** Un usuario, o "sin" para las que no tienen responsable */
  @IsOptional()
  @ValidateIf((_, v) => v !== 'sin')
  @IsUUID('all', { message: 'responsable es el id de un usuario o "sin"' })
  responsable?: string;
}
