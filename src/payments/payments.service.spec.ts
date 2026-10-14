import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { PaymentStatus } from '@prisma/client';

import { PaymentsService } from './payments.service';
import { OrderService } from '../order/order.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

const payment = {
  id: 'pay_1',
  order_id: 'order_1',
  stripe_payment_intent_id: 'pi_1',
  stripe_refund_id: null,
  amount: 3300,
  currency: 'eur',
  status: PaymentStatus.PENDING,
  created_at: new Date(),
  updated_at: new Date(),
};

const succeededEvent = {
  type: 'payment_intent.succeeded',
  data: { object: { id: 'pi_1', status: 'succeeded' } },
};

describe('PaymentsService', () => {
  let service: PaymentsService;

  const prisma = {
    payment: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    order: { findUnique: jest.fn() },
  };
  const orderService = { markAsPaid: jest.fn(), markRefunded: jest.fn() };
  const stripeClient = { refunds: { create: jest.fn() } };
  const stripeService = {
    getClient: () => stripeClient,
    constructWebhookEvent: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: OrderService, useValue: orderService },
        { provide: StripeService, useValue: stripeService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get<PaymentsService>(PaymentsService);
  });

  it('rejeita webhooks com assinatura inválida', async () => {
    stripeService.constructWebhookEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature');
    });

    await expect(
      service.handleWebhook(Buffer.from('{}'), 't=1,v1=errada'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orderService.markAsPaid).not.toHaveBeenCalled();
  });

  it('rejeita webhooks sem assinatura', async () => {
    await expect(
      service.handleWebhook(Buffer.from('{}'), undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('marca o pedido como pago quando o pagamento entra', async () => {
    stripeService.constructWebhookEvent.mockReturnValue(succeededEvent);
    prisma.payment.findUnique.mockResolvedValue(payment);
    orderService.markAsPaid.mockResolvedValue({ accepted: true });

    await expect(
      service.handleWebhook(Buffer.from('{}'), 'sig'),
    ).resolves.toEqual({ received: true });

    expect(orderService.markAsPaid).toHaveBeenCalledWith('order_1', 'pi_1');
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay_1' },
      data: { status: PaymentStatus.SUCCEEDED },
    });
    expect(stripeClient.refunds.create).not.toHaveBeenCalled();
  });

  it('reembolsa o pagamento que chega a um pedido que já não o esperava', async () => {
    stripeService.constructWebhookEvent.mockReturnValue(succeededEvent);
    prisma.payment.findUnique.mockResolvedValue(payment);
    prisma.payment.findUniqueOrThrow.mockResolvedValue({
      ...payment,
      status: PaymentStatus.SUCCEEDED,
    });
    prisma.order.findUnique.mockResolvedValue({ payment_reference: 'pi_1' });
    orderService.markAsPaid.mockResolvedValue({ accepted: false });
    stripeClient.refunds.create.mockResolvedValue({
      id: 're_1',
      status: 'succeeded',
    });

    await service.handleWebhook(Buffer.from('{}'), 'sig');

    expect(stripeClient.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1', metadata: { order_id: 'order_1' } },
      { idempotencyKey: 'refund-pay_1' },
    );
    expect(prisma.payment.update).toHaveBeenLastCalledWith({
      where: { id: 'pay_1' },
      data: { status: PaymentStatus.REFUNDED, stripe_refund_id: 're_1' },
    });
    expect(orderService.markRefunded).toHaveBeenCalledWith('order_1');
  });

  it('ignora pagamentos que não foram criados por esta API', async () => {
    stripeService.constructWebhookEvent.mockReturnValue(succeededEvent);
    prisma.payment.findUnique.mockResolvedValue(null);

    await expect(
      service.handleWebhook(Buffer.from('{}'), 'sig'),
    ).resolves.toEqual({ received: true });
    expect(orderService.markAsPaid).not.toHaveBeenCalled();
  });
});
