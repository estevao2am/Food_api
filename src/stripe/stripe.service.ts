import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);
  private readonly stripe: Stripe;

  constructor() {
    const secretKey = process.env.STRIPE_SECRET_KEY;

    if (!secretKey) {
      throw new Error('STRIPE_SECRET_KEY não está configurada');
    }

    // A app arranca na mesma; só os webhooks é que falham até isto estar certo
    if (!process.env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) {
      this.logger.warn(
        'STRIPE_WEBHOOK_SECRET em falta ou inválida (começa por whsec_): os webhooks vão ser rejeitados.',
      );
    }

    // Em live, o Stripe só aceita links de retorno em HTTPS (ativação das carteiras)
    if (
      secretKey.includes('_live_') &&
      !process.env.FRONTEND_URL?.startsWith('https://')
    ) {
      this.logger.warn(
        'Chave Stripe live com FRONTEND_URL sem https: o Stripe vai recusar os links de ativação das carteiras.',
      );
    }

    this.stripe = new Stripe(secretKey);
  }

  getClient(): Stripe {
    return this.stripe;
  }

  /** Valida a assinatura (header stripe-signature) sobre o corpo original. */
  constructWebhookEvent(payload: Buffer, signature: string): Stripe.Event {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!secret) {
      throw new Error('STRIPE_WEBHOOK_SECRET não está configurada');
    }

    return this.stripe.webhooks.constructEvent(payload, signature, secret);
  }
}
