import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';

import { PaymentsService } from './payments.service';
import { ConfirmPaymentDto } from './dto/payment';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * Inicia (ou retoma) o pagamento de um pedido AWAITING_PAYMENT.
   * Devolve o client_secret do PaymentIntent.
   */
  @UseGuards(AuthGuard)
  @Post('orders/:orderId')
  async createPayment(
    @CurrentUser() user: { sub: string },
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.paymentsService.createPayment(user.sub, orderId);
  }

  /**
   * Finaliza o pagamento no backend, sem esperar pelo webhook.
   * Com `payment_method` (pm_…) confirma-o aqui; com `mb_way_phone` manda o
   * pedido para a app MB WAY do cliente; sem corpo, vai buscar o estado ao
   * Stripe (serve para ir vendo se o MB WAY já foi aprovado). Pago → pedido PENDING.
   */
  @UseGuards(AuthGuard)
  @Post('orders/:orderId/confirm')
  @HttpCode(HttpStatus.OK)
  async confirmPayment(
    @CurrentUser() user: { sub: string },
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() data: ConfirmPaymentDto,
  ) {
    return this.paymentsService.confirmPayment(user.sub, orderId, data);
  }

  // Chamado pelo Stripe, sem sessão: a assinatura prova que vem dele
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.paymentsService.handleWebhook(req.rawBody, signature);
  }
}
