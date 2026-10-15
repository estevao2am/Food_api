import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

// =====================================================
// CONFIRM PAYMENT
// =====================================================

// Um dos dois (ou nenhum, para só ir buscar o estado ao Stripe)
export class ConfirmPaymentDto {
  // Método de pagamento criado na app pelo Stripe (pm_…). Os dados do cartão
  // nunca passam pela API.
  @IsOptional()
  @IsString()
  @Matches(/^pm_/, { message: 'payment_method tem de ser um id pm_…' })
  payment_method?: string;

  // MB WAY: telemóvel do cliente ("912345678" ou "+351912345678"). O cliente
  // recebe o pedido na app MB WAY e aprova-o lá.
  @IsOptional()
  @IsString()
  @MaxLength(20)
  mb_way_phone?: string;
}
