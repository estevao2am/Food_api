import { IsOptional, IsString, Matches } from 'class-validator';

// =====================================================
// CONFIRM PAYMENT
// =====================================================

export class ConfirmPaymentDto {
  // Método de pagamento criado na app pelo Stripe (pm_…). Os dados do cartão
  // nunca passam pela API. Sem ele, só se vai buscar o estado ao Stripe.
  @IsOptional()
  @IsString()
  @Matches(/^pm_/, { message: 'payment_method tem de ser um id pm_…' })
  payment_method?: string;
}
