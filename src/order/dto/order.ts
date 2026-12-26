import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsDateString,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  Max,
  ValidateIf,
} from 'class-validator';
import { DeliveryMode, OrderStatus, PaymentMethod } from '@prisma/client';

import { CARRIER_IDS, type CarrierId } from '../../store/shipping';

const POSTAL_CODE = /^\d{4}-\d{3}$/;

// =====================================================
// LIST ORDERS (cliente e loja)
// =====================================================

export class ListOrdersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;
}

// =====================================================
// UPDATE ORDER STATUS (loja)
// =====================================================

export class UpdateOrderStatusDto {
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  // Motivo, quando a loja cancela
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  // Levantamento: o código que o cliente mostrou (para dar como levantado)
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'O código de levantamento tem 4 algarismos.' })
  pickup_code?: string;

  // Envio: o nº de seguimento do comprovativo da transportadora, ao marcar
  // como enviado (espaços e hífenes são tirados; letras ficam maiúsculas)
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value.replace(/[\s-]/g, '').toUpperCase()
      : value,
  )
  @Matches(/^[A-Z0-9]{8,39}$/, {
    message: 'O número de seguimento tem de 8 a 39 letras e números.',
  })
  tracking_number?: string;
}

// =====================================================
// PORTES (cotação para o checkout)
// =====================================================

export class ShippingQuoteQueryDto {
  @IsUUID()
  store_id!: string;

  @Matches(POSTAL_CODE, {
    message: 'O código postal tem o formato 1000-001.',
  })
  postal_code!: string;
}

// =====================================================
// CANCEL ORDER (cliente)
// =====================================================

export class CancelOrderDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class ReviewOrderDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  review?: string;
}

// =====================================================
// CHECKOUT
// =====================================================

/** Fecha a parte de uma loja do carrinho num pedido. */
export class CheckoutDto {
  @IsUUID()
  store_id!: string;

  @IsEnum(DeliveryMode)
  delivery_mode!: DeliveryMode;

  // AT_STORE só no levantamento
  @IsEnum(PaymentMethod)
  payment_method!: PaymentMethod;

  @IsOptional()
  @IsDateString()
  pickup_at?: string;

  // Só no envio (no levantamento é a morada da loja)
  @ValidateIf((dto: CheckoutDto) => dto.delivery_mode === DeliveryMode.SHIPPING)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  delivery_address?: string;

  // Só no envio: decide a rota e os portes. Sem ele, procura-se na morada
  @IsOptional()
  @Matches(POSTAL_CODE, {
    message: 'O código postal tem o formato 1000-001.',
  })
  delivery_postal_code?: string;

  // Só no envio: a transportadora escolhida (por omissão, a predefinida)
  @IsOptional()
  @IsIn(CARRIER_IDS)
  shipping_carrier?: CarrierId;

  // Os portes (em cêntimos) que o cliente viu. Se mudaram entretanto, o
  // checkout falha com "shipping_changed" em vez de cobrar outro valor.
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_delivery_fee?: number;

  // Coordenadas da morada (a app do cliente obtém-nas do GPS ou do mapa)
  @IsOptional()
  @IsLatitude()
  delivery_latitude?: number;

  @IsOptional()
  @IsLongitude()
  delivery_longitude?: number;

  // Notas para a loja ("É para oferta", "Tocar à campainha"…)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  delivery_instructions?: string;

  // O total (em cêntimos) que o cliente viu. Se os preços mudaram entretanto,
  // o checkout falha com "price_changed" em vez de cobrar outro valor.
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_total?: number;
}
