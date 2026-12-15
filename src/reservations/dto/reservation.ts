import { ReservationStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { MAX_PARTY_SIZE, PHONE_RE } from '../../store/restaurant';
import {
  MAX_GUEST_NAME,
  MAX_NOTES_LENGTH,
  MAX_STATUS_NOTE_LENGTH,
} from '../reservation-rules';

// "912 345 678" ou "+351 912-345-678" → "912345678" / "+351912345678"; "" → null
const toPhone = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s().-]/g, '') || null : value;

const PHONE_MESSAGE =
  'O telefone tem de ter 9 a 15 algarismos (com + no início, se for de fora).';

// Pedido de mesa (o cliente)
export class CreateReservationDto {
  @IsUUID()
  store_id!: string;

  // Hora de chegada (ISO)
  @IsDateString()
  starts_at!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE)
  party_size!: number;

  // Ex.: "cadeira de bebé", "aniversário"
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;

  // Para o restaurante ligar, se precisar (ex.: um atraso)
  @IsOptional()
  @Transform(toPhone)
  @ValidateIf((_dto, value) => value !== null)
  @Matches(PHONE_RE, { message: PHONE_MESSAGE })
  contact_phone?: string | null;
}

// O cliente altera uma reserva por vir. Só muda o que vier.
export class ChangeReservationDto {
  @IsOptional()
  @IsDateString()
  starts_at?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE)
  party_size?: number;

  // "" apaga
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;

  // "" apaga
  @IsOptional()
  @Transform(toPhone)
  @ValidateIf((_dto, value) => value !== null)
  @Matches(PHONE_RE, { message: PHONE_MESSAGE })
  contact_phone?: string | null;
}

// O restaurante regista uma reserva feita fora da app (telefone, ao balcão)
export class StoreReservationDto {
  @IsDateString()
  starts_at!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE)
  party_size!: number;

  // Em nome de quem
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_GUEST_NAME)
  guest_name!: string;

  @IsOptional()
  @Transform(toPhone)
  @ValidateIf((_dto, value) => value !== null)
  @Matches(PHONE_RE, { message: PHONE_MESSAGE })
  contact_phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_NOTES_LENGTH)
  notes?: string;
}

// O restaurante responde (confirmar, recusar), cancela uma confirmada, ou
// marca depois da hora se o cliente veio
export class DecideReservationDto {
  @IsIn([
    ReservationStatus.CONFIRMED,
    ReservationStatus.DECLINED,
    ReservationStatus.CANCELLED,
    ReservationStatus.COMPLETED,
    ReservationStatus.NO_SHOW,
  ])
  status!: ReservationStatus;

  // Motivo, ao recusar ou cancelar (o cliente vê-o)
  @IsOptional()
  @IsString()
  @MaxLength(MAX_STATUS_NOTE_LENGTH)
  note?: string;
}

export const RESERVATION_SCOPES = ['upcoming', 'past'] as const;

export class StoreReservationsQueryDto {
  @IsOptional()
  @IsIn(RESERVATION_SCOPES)
  scope?: (typeof RESERVATION_SCOPES)[number];
}
