import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderStatus,
  Payment,
  PaymentStatus,
  RefundStatus,
} from '@prisma/client';
import Stripe from 'stripe';

import { errorBody } from '../common/http-error';
import { normalizePhone } from '../common/validators';
import { acceptsOnlinePayments, retrieveStoreAccount } from './connect-account';
import { ConfirmPaymentDto } from './dto/payment';
import { platformFee, platformFeePercent } from './platform-fee';
import { OrderService } from '../order/order.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

const CURRENCY = 'eur';
const SWEEP_INTERVAL_MS = 60_000;
const SWEEP_BATCH = 50;

// Estados em que o backend ainda pode confirmar o PaymentIntent
const CONFIRMABLE = new Set<Stripe.PaymentIntent.Status>([
  'requires_payment_method',
  'requires_confirmation',
  'requires_action',
]);

// Os erros que o MB WAY devolve quando o cliente não chega a pagar
const PAYMENT_ERRORS: Record<string, string> = {
  payment_method_customer_decline: 'Recusou o pagamento na app MB WAY.',
  payment_intent_payment_attempt_expired:
    'O pedido de pagamento expirou antes de ser aprovado. Tente outra vez.',
  payment_method_provider_decline:
    'O pagamento foi recusado pelo MB WAY. Tente outro método.',
  payment_method_not_available:
    'O MB WAY não está disponível para este número. Use outro método.',
};
const DEFAULT_PAYMENT_ERROR =
  'O pagamento não foi concluído. Tente outra vez ou use outro método.';

type PaymentMethodParams = Pick<
  Stripe.PaymentIntentConfirmParams,
  'payment_method' | 'payment_method_data'
> | null;

/**
 * Cobranças dos pedidos ONLINE com PaymentIntents do Stripe.
 *
 * 1. O cliente faz o checkout (pedido AWAITING_PAYMENT) e pede o pagamento:
 *    recebe o client_secret para o Payment Element (web) ou a PaymentSheet (mobile).
 * 2. A app paga e chama a rota de confirmação: o backend confirma com o Stripe e,
 *    se o dinheiro entrou, o pedido passa logo a PENDING. O webhook faz o mesmo
 *    (é a rede de segurança se a app fechar a meio).
 * 3. De minuto a minuto, acerta o Stripe com os pedidos: cancela os PaymentIntents
 *    de pedidos que já não estão por pagar e reembolsa os pedidos pagos e cancelados.
 */
@Injectable()
export class PaymentsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentsService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly orderService: OrderService,
    private readonly stripeService: StripeService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  private get stripe() {
    return this.stripeService.getClient();
  }

  // ============================================
  // INICIAR O PAGAMENTO
  // ============================================

  /**
   * Devolve o PaymentIntent do pedido, criando-o se for preciso. Chamar outra
   * vez (ex.: o cliente reabriu o ecrã de pagamento) devolve o mesmo.
   */
  async createPayment(userId: string, orderId: string) {
    const { order, payment, intent } = await this.ensureIntent(userId, orderId);

    return this.toResponse(payment, intent, order.payment_expires_at);
  }

  // ============================================
  // FINALIZAR O PAGAMENTO
  // ============================================

  /**
   * Finaliza o pagamento sem esperar pelo webhook:
   * - `payment_method` (pm_… criado na app pelo Stripe): confirma-o aqui;
   * - `mb_way_phone`: manda o pedido para a app MB WAY do cliente, que o aprova
   *   lá; a app vai chamando esta rota sem corpo até ficar pago ou falhar;
   * - sem corpo: a app já confirmou (Stripe.js / PaymentSheet) e só se acerta.
   * O estado vem sempre do Stripe, nunca da app. O webhook continua a tratar
   * do mesmo pagamento se chegar depois (é idempotente).
   */
  async confirmPayment(
    userId: string,
    orderId: string,
    data: ConfirmPaymentDto = {},
  ) {
    const method = this.paymentMethodParams(data);

    const owned = await this.prismaService.order.findFirst({
      where: { id: orderId, user_id: userId },
      select: { id: true },
    });

    if (!owned) {
      throw new NotFoundException('Pedido não encontrado');
    }

    let intent: Stripe.PaymentIntent;

    if (method) {
      const { intent: open } = await this.ensureIntent(userId, orderId);

      intent = CONFIRMABLE.has(open.status)
        ? await this.confirmIntent(open.id, orderId, method)
        : open;
    } else {
      const payment = await this.prismaService.payment.findFirst({
        where: { order_id: orderId },
        orderBy: { created_at: 'desc' },
      });

      if (!payment) {
        throw new BadRequestException(
          errorBody(
            'payment_not_started',
            'Ainda não iniciou o pagamento deste pedido.',
          ),
        );
      }

      intent = await this.stripe.paymentIntents.retrieve(
        payment.stripe_payment_intent_id,
      );
    }

    if (intent.status === 'succeeded') {
      await this.onIntentSucceeded(intent);
    } else if (intent.status === 'canceled') {
      await this.onIntentCanceled(intent);
    }

    return {
      // succeeded: pago (o pedido já está PENDING).
      // requires_action: falta o cliente. Com next_action
      //   "mb_way_await_authorization" está à espera da aprovação na app MB WAY
      //   (a app vai chamando esta rota sem corpo); noutros casos (3D Secure)
      //   a app autentica com o client_secret e chama esta rota outra vez.
      // processing: espera.
      // requires_payment_method: falhou (ver error); pode tentar outra vez.
      payment_status: intent.status,
      next_action: intent.next_action?.type ?? null,
      client_secret: intent.client_secret,
      error:
        intent.status === 'requires_payment_method'
          ? this.paymentError(intent)
          : null,
      order: await this.orderService.findOrder(userId, orderId),
    };
  }

  /** O que a app escolheu: um pm_… criado pelo Stripe, ou MB WAY com o telemóvel. */
  private paymentMethodParams(data: ConfirmPaymentDto): PaymentMethodParams {
    if (data.payment_method && data.mb_way_phone) {
      throw new BadRequestException(
        errorBody(
          'choose_one_method',
          'Envie payment_method ou mb_way_phone, não os dois.',
        ),
      );
    }

    if (data.payment_method) {
      return { payment_method: data.payment_method };
    }

    if (data.mb_way_phone) {
      const phone = normalizePhone(data.mb_way_phone);

      if (!phone) {
        throw new BadRequestException(
          errorBody(
            'invalid_phone',
            'Número de telemóvel inválido para MB WAY.',
          ),
        );
      }

      return {
        payment_method_data: { type: 'mb_way', billing_details: { phone } },
      };
    }

    return null;
  }

  /** Porque falhou a última tentativa, numa mensagem para o cliente. */
  private paymentError(intent: Stripe.PaymentIntent) {
    const code = intent.last_payment_error?.code;

    if (!intent.last_payment_error) {
      return null;
    }

    return {
      code: code ?? 'payment_failed',
      message: (code && PAYMENT_ERRORS[code]) ?? DEFAULT_PAYMENT_ERROR,
    };
  }

  private async confirmIntent(
    intentId: string,
    orderId: string,
    method: NonNullable<PaymentMethodParams>,
  ) {
    try {
      return await this.stripe.paymentIntents.confirm(intentId, {
        ...method,
        // Métodos que saem da app (ex.: 3D Secure numa página do banco) voltam aqui
        return_url: `${this.frontendUrl()}/dashboard/orders/${orderId}`,
      });
    } catch (error) {
      if (error instanceof Stripe.errors.StripeCardError) {
        throw new HttpException(
          errorBody(
            'payment_declined',
            'O pagamento foi recusado. Tente outro cartão ou método de pagamento.',
          ),
          HttpStatus.PAYMENT_REQUIRED,
        );
      }

      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new BadRequestException(
          errorBody('invalid_payment_method', 'Método de pagamento inválido.'),
        );
      }

      throw error;
    }
  }

  private async ensureIntent(userId: string, orderId: string) {
    const order = await this.orderService.getPayableOrder(userId, orderId);
    const storeId = order.order_stores[0]?.store_id;
    const store = storeId
      ? await this.prismaService.store.findUnique({
          where: { id: storeId },
          select: { stripe_account_id: true },
        })
      : null;

    if (!store?.stripe_account_id) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_required',
          'A loja ainda não concluiu a configuração dos pagamentos.',
        ),
      );
    }

    const connectedAccount = await retrieveStoreAccount(
      this.stripe,
      store.stripe_account_id,
    );
    if (!acceptsOnlinePayments(connectedAccount)) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_incomplete',
          'A loja ainda não pode receber pagamentos online.',
        ),
      );
    }

    const feePercent = platformFeePercent(this.configService);
    const orderStore = order.order_stores[0];
    const deliveryFee = orderStore?.delivery_fee ?? 0;
    const commission = platformFee(
      orderStore?.subtotal ?? order.total,
      feePercent,
    );
    // A plataforma fica com a comissão e os portes; o resto vai para a loja
    const applicationFee = deliveryFee + commission;

    const open = await this.prismaService.payment.findFirst({
      where: {
        order_id: order.id,
        status: PaymentStatus.PENDING,
        amount: order.total,
      },
      orderBy: { created_at: 'desc' },
    });

    if (open) {
      const intent = await this.stripe.paymentIntents.retrieve(
        open.stripe_payment_intent_id,
      );

      const destination =
        typeof intent.transfer_data?.destination === 'string'
          ? intent.transfer_data.destination
          : intent.transfer_data?.destination?.id;
      if (
        intent.status !== 'canceled' &&
        destination === store.stripe_account_id &&
        intent.application_fee_amount === applicationFee
      ) {
        return { order, payment: open, intent };
      }

      if (intent.status !== 'canceled') {
        await this.stripe.paymentIntents.cancel(intent.id);
      }
      await this.setStatus(open, PaymentStatus.CANCELLED);
    }

    // Dois pedidos ao mesmo tempo usam a mesma chave: o Stripe devolve o mesmo intent
    const attempt = await this.prismaService.payment.count({
      where: { order_id: order.id },
    });

    const intent = await this.stripe.paymentIntents.create(
      {
        amount: order.total,
        currency: CURRENCY,
        application_fee_amount: applicationFee,
        transfer_data: { destination: store.stripe_account_id },
        // Os métodos (cartão, MB WAY…) ligam-se no Dashboard do Stripe
        automatic_payment_methods: { enabled: true },
        description: `Pedido ${order.id}`,
        metadata: {
          order_id: order.id,
          user_id: userId,
          store_id: storeId ?? '',
          platform_fee_percent: String(feePercent),
        },
      },
      { idempotencyKey: `order-${order.id}-${attempt}` },
    );

    const payment = await this.prismaService.payment.upsert({
      where: { stripe_payment_intent_id: intent.id },
      create: {
        order_id: order.id,
        stripe_payment_intent_id: intent.id,
        amount: intent.amount,
        currency: intent.currency,
        platform_fee: commission,
        seller_amount: intent.amount - applicationFee,
        destination_account: store.stripe_account_id,
      },
      update: {},
    });

    return { order, payment, intent };
  }

  // ============================================
  // WEBHOOK
  // ============================================

  async handleWebhook(rawBody: Buffer | undefined, signature?: string) {
    if (!rawBody || !signature) {
      throw new BadRequestException('Webhook sem corpo ou sem assinatura');
    }

    let event: Stripe.Event;

    try {
      event = this.stripeService.constructWebhookEvent(rawBody, signature);
    } catch (error) {
      this.logger.warn(`Webhook rejeitado: ${(error as Error).message}`);
      throw new BadRequestException('Assinatura do webhook inválida');
    }

    // O Stripe pode mandar o mesmo evento mais de uma vez: tudo aqui é idempotente.
    // Se algo falhar, responde 500 e o Stripe volta a tentar.
    switch (event.type) {
      case 'payment_intent.succeeded':
        await this.onIntentSucceeded(event.data.object);
        break;
      case 'payment_intent.canceled':
        await this.onIntentCanceled(event.data.object);
        break;
      case 'charge.refunded':
        await this.onChargeRefunded(event.data.object);
        break;
      case 'refund.failed':
        this.logger.error(
          `Reembolso ${event.data.object.id} falhou no Stripe: tratar à mão no Dashboard.`,
        );
        break;
    }

    return { received: true };
  }

  private async onIntentSucceeded(intent: Stripe.PaymentIntent) {
    const payment = await this.findPayment(intent.id);

    if (!payment) {
      return;
    }

    const { accepted } = await this.orderService.markAsPaid(
      payment.order_id,
      intent.id,
    );

    if (
      payment.status === PaymentStatus.PENDING ||
      payment.status === PaymentStatus.CANCELLED
    ) {
      await this.setStatus(payment, PaymentStatus.SUCCEEDED);
    }

    // O pedido já não esperava este dinheiro (expirou, foi cancelado ou já
    // estava pago): devolve-se logo
    if (!accepted) {
      await this.refund(payment.id);
    }
  }

  // Cancelado por nós (pedido já não estava por pagar) ou no Dashboard.
  // O pedido não muda: o cliente pode tentar outra vez até ao prazo.
  private async onIntentCanceled(intent: Stripe.PaymentIntent) {
    const payment = await this.findPayment(intent.id);

    if (payment?.status === PaymentStatus.PENDING) {
      await this.setStatus(payment, PaymentStatus.CANCELLED);
    }
  }

  private async onChargeRefunded(charge: Stripe.Charge) {
    const intentId =
      typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : charge.payment_intent?.id;
    const payment = intentId && (await this.findPayment(intentId));

    if (!payment || payment.status === PaymentStatus.REFUNDED) {
      return;
    }

    if (!charge.refunded) {
      this.logger.warn(
        `Reembolso parcial no pagamento ${payment.id}: o pedido não muda.`,
      );
      return;
    }

    await this.setStatus(payment, PaymentStatus.REFUNDED);
    await this.completeOrderRefund(payment);
  }

  // ============================================
  // ACERTOS PERIÓDICOS
  // ============================================

  private async sweep() {
    try {
      await this.reconcile();
    } catch (error) {
      this.logger.error('Falha a acertar os pagamentos com o Stripe', error);
    }
  }

  async reconcile() {
    await this.cancelStalePayments();
    await this.refundCancelledOrders();
  }

  /**
   * PaymentIntents ainda abertos de pedidos que já não estão por pagar
   * (expiraram, foram cancelados ou pagos por outro intent): cancela-os para
   * o cliente não pagar um pedido que já não existe.
   */
  async cancelStalePayments() {
    const stale = await this.prismaService.payment.findMany({
      where: {
        status: PaymentStatus.PENDING,
        order: { status: { not: OrderStatus.AWAITING_PAYMENT } },
      },
      take: SWEEP_BATCH,
    });

    for (const payment of stale) {
      try {
        await this.stripe.paymentIntents.cancel(
          payment.stripe_payment_intent_id,
        );
        await this.setStatus(payment, PaymentStatus.CANCELLED);
      } catch (error) {
        await this.handleCancelFailure(payment, error);
      }
    }
  }

  /** Pedidos cancelados depois de pagos: devolve cada pagamento que entrou. */
  async refundCancelledOrders() {
    const payments = await this.prismaService.payment.findMany({
      where: {
        status: PaymentStatus.SUCCEEDED,
        order: { refund_status: RefundStatus.PENDING },
      },
      take: SWEEP_BATCH,
    });

    for (const payment of payments) {
      try {
        await this.refund(payment.id);
      } catch (error) {
        this.logger.error(
          `Não foi possível reembolsar o pagamento ${payment.id}`,
          error,
        );
      }
    }
  }

  // ============================================
  // AUXILIARES
  // ============================================

  /** Pede o reembolso total. A mesma chave impede reembolsar duas vezes. */
  private async refund(paymentId: string) {
    const payment = await this.prismaService.payment.findUniqueOrThrow({
      where: { id: paymentId },
    });

    if (payment.status !== PaymentStatus.SUCCEEDED) {
      return;
    }

    const intent = await this.stripe.paymentIntents.retrieve(
      payment.stripe_payment_intent_id,
    );
    const refundParams: Stripe.RefundCreateParams = {
      payment_intent: payment.stripe_payment_intent_id,
      metadata: { order_id: payment.order_id },
    };
    if (intent.transfer_data?.destination) {
      refundParams.reverse_transfer = true;
      refundParams.refund_application_fee =
        intent.application_fee_amount !== null;
    }

    let refund: Stripe.Refund;

    try {
      refund = await this.stripe.refunds.create(refundParams, {
        idempotencyKey: `refund-${payment.id}`,
      });
    } catch (error) {
      // Já reembolsado fora daqui (ex.: no Dashboard)
      if (this.stripeCode(error) === 'charge_already_refunded') {
        await this.setStatus(payment, PaymentStatus.REFUNDED);
        await this.completeOrderRefund(payment);
        return;
      }

      throw error;
    }

    const done = refund.status === 'succeeded';

    await this.prismaService.payment.update({
      where: { id: payment.id },
      data: {
        status: done ? PaymentStatus.REFUNDED : PaymentStatus.REFUND_PENDING,
        stripe_refund_id: refund.id,
      },
    });

    // Os outros chegam por webhook (charge.refunded)
    if (done) {
      await this.completeOrderRefund(payment);
    }
  }

  /** O refund_status do pedido só fecha com o pagamento que ficou nele. */
  private async completeOrderRefund(payment: Payment) {
    const order = await this.prismaService.order.findUnique({
      where: { id: payment.order_id },
      select: { payment_reference: true },
    });

    if (order?.payment_reference === payment.stripe_payment_intent_id) {
      await this.orderService.markRefunded(payment.order_id);
    }
  }

  private async handleCancelFailure(payment: Payment, error: unknown) {
    if (this.stripeCode(error) !== 'payment_intent_unexpected_state') {
      this.logger.error(
        `Não foi possível cancelar o pagamento ${payment.id}`,
        error,
      );
      return;
    }

    // Já não dá para cancelar: vê em que estado ficou
    const intent = await this.stripe.paymentIntents.retrieve(
      payment.stripe_payment_intent_id,
    );

    if (intent.status === 'canceled') {
      await this.setStatus(payment, PaymentStatus.CANCELLED);
    } else if (intent.status === 'succeeded') {
      // Pagou mesmo a tempo e o webhook ainda não chegou (ou perdeu-se)
      await this.onIntentSucceeded(intent);
    }
    // 'processing': espera pelo webhook
  }

  private findPayment(intentId: string) {
    return this.prismaService.payment.findUnique({
      where: { stripe_payment_intent_id: intentId },
    });
  }

  private setStatus(payment: Payment, status: PaymentStatus) {
    return this.prismaService.payment.update({
      where: { id: payment.id },
      data: { status },
    });
  }

  private frontendUrl() {
    return (
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000'
    );
  }

  private stripeCode(error: unknown) {
    return error instanceof Stripe.errors.StripeError ? error.code : undefined;
  }

  private toResponse(
    payment: Payment,
    intent: Stripe.PaymentIntent,
    expiresAt: Date | null,
  ) {
    return {
      payment_id: payment.id,
      // Para o stripe.confirmPayment (web) ou a PaymentSheet (mobile)
      client_secret: intent.client_secret,
      amount: payment.amount,
      currency: payment.currency,
      expires_at: expiresAt,
    };
  }
}
