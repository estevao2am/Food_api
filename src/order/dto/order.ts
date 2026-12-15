import { Type } from 'class-transformer';
import {
  IsEnum,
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
