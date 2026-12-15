import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import { MAX_DISCOUNT_PERCENT } from '../promotion-price';

/** No máximo, produtos postos em promoção de uma vez. */
export const MAX_PROMOTION_PRODUCTS = 50;

// Uma de duas: a percentagem (`discount_percent`) ou o preço promocional
// (`promo_price`, em cêntimos). Enviar as duas é recusado.

export class CreatePromotionDto {
  // Os produtos da loja que entram na promoção (cada um fica com a sua)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PROMOTION_PRODUCTS)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  product_ids: string[];

  @ValidateIf((dto: CreatePromotionDto) => dto.promo_price === undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_DISCOUNT_PERCENT)
  discount_percent?: number;

  @ValidateIf((dto: CreatePromotionDto) => dto.discount_percent === undefined)
  @IsInt()
  @Min(1)
  promo_price?: number;

  // Por omissão, já
  @IsOptional()
  @IsDateString()
  starts_at?: string;

  @IsDateString()
  ends_at: string;

  // false: fica criada, mas desligada
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class UpdatePromotionDto {
  // Muda para percentagem (tira o preço promocional)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_DISCOUNT_PERCENT)
  discount_percent?: number;

  // Muda para preço promocional (tira a percentagem)
  @IsOptional()
  @IsInt()
  @Min(1)
  promo_price?: number;

  @IsOptional()
  @IsDateString()
  starts_at?: string;

  @IsOptional()
  @IsDateString()
  ends_at?: string;

  // Ligar ou desligar
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
