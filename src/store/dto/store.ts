import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import type { StoreClosure, WeeklyHours } from '../opening-hours';
import { CARRIER_IDS } from '../shipping';
import {
  AMENITIES,
  INSTAGRAM_RE,
  MAX_CATERING_NOTES,
  MAX_DAILY_DISH_TAGLINE,
  MAX_CHEF_NAME,
  MAX_CUISINE_LENGTH,
  MAX_DIRECTIONS,
  MAX_GALLERY_PHOTOS,
  MAX_MENU_SECTION_NAME,
  MAX_MENU_SECTIONS,
  MAX_PARTY_SIZE,
  MAX_PREP_MINUTES,
  MAX_SEATS,
  MAX_SET_MENU_INCLUDES,
  MAX_SET_MENU_PRICE,
  MAX_SET_MENU_WHEN,
  MAX_STORY_LENGTH,
  MAX_WEBSITE_LENGTH,
  MIN_FOUNDED_YEAR,
  MIN_PREP_MINUTES,
  PAYMENT_OPTIONS,
  PHONE_RE,
} from '../restaurant';
import {
  DAYS_AHEAD_OPTIONS,
  MAX_SLOT_CAPACITY,
  NOTICE_OPTIONS,
} from '../../reservations/reservation-rules';

/** Campo opcional que aceita null (limpa). */
const Nullable = () => ValidateIf((_dto, value) => value !== null);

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

/** "912 345 678" / "+351 912-345-678" → só os algarismos (e o +). */
const phoneDigits = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s().-]/g, '') : value;

// Começou a criar a loja: para onde vai o lembrete, se não acabar (JSON)
export class SaveStoreDraftDto {
  @Transform(trim)
  @MaxLength(254)
  @IsEmail({}, { message: 'Indique um email válido.' })
  email!: string;

  @IsIn(['store', 'restaurant'])
  kind!: 'store' | 'restaurant';

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  name?: string;
}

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

  // O contacto da loja (lojas e restaurantes). Texto vazio apaga.
  @IsOptional()
  @Transform(phoneDigits)
  @ValidateIf((_dto, value) => value !== '')
  @IsString()
  @Matches(PHONE_RE, { message: 'Telefone inválido.' })
  phone?: string;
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

// Perfil do restaurante (JSON). Só muda o que vier; null limpa.
export class UpdateRestaurantDto {
  // Tipo de cozinha (ex.: "Angolana")
  @IsOptional()
  @ValidateIf((_dto, value) => value !== null)
  @IsString()
  @MaxLength(MAX_CUISINE_LENGTH)
  cuisine?: string | null;

  // Preço médio: 1 (€) a 4 (€€€€)
  @IsOptional()
  @ValidateIf((_dto, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(4)
  price_level?: number | null;

  // Minutos para preparar um pedido para levantar
  @IsOptional()
  @ValidateIf((_dto, value) => value !== null)
  @IsInt()
  @Min(MIN_PREP_MINUTES)
  @Max(MAX_PREP_MINUTES)
  prep_minutes?: number | null;

  @IsOptional()
  @IsBoolean()
  accepts_reservations?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE)
  max_party_size?: number;

  // ---------- Reservas (ver src/reservations/reservation-rules.ts) ----------

  // Confirma sozinho os pedidos que cabem na lotação
  @IsOptional()
  @IsBoolean()
  reservations_auto_confirm?: boolean;

  // Pessoas que podem chegar na mesma meia hora; null = sem limite
  @IsOptional()
  @Nullable()
  @IsInt()
  @Min(1)
  @Max(MAX_SLOT_CAPACITY)
  reservation_slot_capacity?: number | null;

  // Antecedência mínima, em minutos
  @IsOptional()
  @IsIn(NOTICE_OPTIONS)
  reservation_notice_minutes?: number;

  // Até quantos dias antes
  @IsOptional()
  @IsIn(DAYS_AHEAD_OPTIONS)
  reservation_days_ahead?: number;

  // ---------- A casa ----------

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_STORY_LENGTH)
  story?: string | null;

  // O ano não pode ser no futuro (o serviço confirma)
  @IsOptional()
  @Nullable()
  @IsInt()
  @Min(MIN_FOUNDED_YEAR)
  founded_year?: number | null;

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_CHEF_NAME)
  chef_name?: string | null;

  @IsOptional()
  @Nullable()
  @IsInt()
  @Min(1)
  @Max(MAX_SEATS)
  seats?: number | null;

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_DIRECTIONS)
  directions?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AMENITIES, { each: true })
  amenities?: string[];

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(PAYMENT_OPTIONS, { each: true })
  payment_options?: string[];

  // Para tirar ou reordenar fotos: só as que já estão na galeria (as novas
  // entram pelo POST /store/gallery)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_GALLERY_PHOTOS)
  @ArrayUnique()
  @IsString({ each: true })
  gallery?: string[];

  // ---------- Contactos ----------

  @IsOptional()
  @Nullable()
  @Matches(PHONE_RE, { message: 'Telefone inválido.' })
  phone?: string | null;

  @IsOptional()
  @Nullable()
  @Matches(PHONE_RE, { message: 'Número de WhatsApp inválido.' })
  whatsapp?: string | null;

  @IsOptional()
  @Nullable()
  @Matches(INSTAGRAM_RE, { message: 'Nome do Instagram inválido.' })
  instagram?: string | null;

  @IsOptional()
  @Nullable()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'Endereço do site inválido.' },
  )
  @MaxLength(MAX_WEBSITE_LENGTH)
  website?: string | null;

  // ---------- Menu do dia ----------

  // Em cêntimos; null tira o menu do dia
  @IsOptional()
  @Nullable()
  @IsInt()
  @Min(1)
  @Max(MAX_SET_MENU_PRICE)
  set_menu_price?: number | null;

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_SET_MENU_INCLUDES)
  set_menu_includes?: string | null;

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_SET_MENU_WHEN)
  set_menu_when?: string | null;

  // ---------- Encomendas para festas ----------

  @IsOptional()
  @IsBoolean()
  catering?: boolean;

  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_CATERING_NOTES)
  catering_notes?: string | null;

  // ---------- Marketing: prato do dia no início ----------

  // Os pratos do dia de hoje aparecem em destaque no início da app
  @IsOptional()
  @IsBoolean()
  promote_daily_dish?: boolean;

  // A frase do destaque (ex.: "Com sumo de bissap grátis")
  @IsOptional()
  @Nullable()
  @IsString()
  @MaxLength(MAX_DAILY_DISH_TAGLINE)
  daily_dish_tagline?: string | null;
}

export class MenuSectionInputDto {
  // Secção que já existe (para a manter, com os pratos); sem id é nova
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MENU_SECTION_NAME)
  name!: string;
}

// A ementa toda, pela ordem: as secções que não vierem são apagadas (os
// pratos delas ficam sem secção)
export class ReplaceMenuSectionsDto {
  @IsArray()
  @ArrayMaxSize(MAX_MENU_SECTIONS)
  @ValidateNested({ each: true })
  @Type(() => MenuSectionInputDto)
  sections!: MenuSectionInputDto[];
}

// As transportadoras com que a loja envia (ver ../shipping.ts). A
// predefinida junta-se sempre, mesmo que não venha.
export class UpdateStoreShippingDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(CARRIER_IDS.length)
  @IsIn(CARRIER_IDS, { each: true })
  carriers!: string[];
}

// Encerrar a loja: o nome dela, escrito pelo dono, para confirmar
export class CloseStoreDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  confirm_name!: string;
}
