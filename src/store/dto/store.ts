import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';

import type { StoreClosure, WeeklyHours } from '../opening-hours';

export class CreateStoreDto {
  @IsNotEmpty()
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  profile_image?: string;

  @IsOptional()
  @IsString()
  address?: string;

  // Localização da loja (chega como texto no multipart)
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  longitude?: number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  cover_image?: string;

  @IsNotEmpty()
  @IsString()
  category!: string;

  @IsNotEmpty()
  @IsString()
  origin_country!: string;
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// Editar a loja (multipart, como na criação). Só muda o que vier; as imagens
// vêm como ficheiros (profile_image, cover_image) e substituem as antigas.
export class UpdateStoreDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  name?: string;

  // Texto vazio apaga a descrição / a morada
  @IsOptional()
  @Transform(trim)
  @IsString()
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  address?: string;

  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  longitude?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  category?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  origin_country?: string;
}

// Horário e encerramentos (JSON). O conteúdo é validado no serviço com
// validateWeeklyHours / validateClosures (ver opening-hours.ts).
export class UpdateStoreHoursDto {
  // null = sem horário: a loja está aberta a qualquer hora
  @IsDefined()
  @ValidateIf((_dto, value) => value !== null)
  @IsObject()
  opening_hours!: WeeklyHours | null;

  @IsArray()
  closures!: StoreClosure[];
}

// Pausa rápida ou fecho até reabrir
export class UpdateStoreAvailabilityDto {
  // Pausa até esta hora (ISO); null tira a pausa
  @IsOptional()
  @ValidateIf((_dto, value) => value !== null)
  @IsDateString()
  paused_until?: string | null;

  @IsOptional()
  @IsBoolean()
  temporarily_closed?: boolean;
}
