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
      count: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    store: { findUnique: jest.fn() },
    order: { findUnique: jest.fn() },
  };
  const orderService = {
    getPayableOrder: jest.fn(),
    markAsPaid: jest.fn(),
    markRefunded: jest.fn(),
  };
  const stripeClient = {
    v2: { core: { accounts: { retrieve: jest.fn() } } },
    paymentIntents: {
      create: jest.fn(),
      retrieve: jest.fn(),
      cancel: jest.fn(),
    },
    refunds: { create: jest.fn() },
  };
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
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'PLATFORM_FEE_PERCENT' ? '5' : 'http://localhost:3000',
            ),
          },
        },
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
    stripeClient.paymentIntents.retrieve.mockResolvedValue({
      transfer_data: null,
      application_fee_amount: null,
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

  it('não cobra enquanto a conta da loja não pode receber', async () => {
    orderService.getPayableOrder.mockResolvedValue({
      id: 'order_3',
      total: 1_000,
      order_stores: [{ store_id: 'store_1', subtotal: 1_000, delivery_fee: 0 }],
    });
    prisma.store.findUnique.mockResolvedValue({
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      id: 'acct_store',
      configuration: {
        recipient: {
          capabilities: {
            stripe_balance: {
              stripe_transfers: { status: 'pending' },
              payouts: { status: 'pending' },
            },
          },
        },
      },
    });

    await expect(
      service.createPayment('buyer_1', 'order_3'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'seller_payout_setup_incomplete' },
    });
    expect(stripeClient.v2.core.accounts.retrieve).toHaveBeenCalledWith(
      'acct_store',
      { include: ['configuration.recipient', 'requirements'] },
    );
    expect(stripeClient.paymentIntents.create).not.toHaveBeenCalled();
  });

  it('retém os portes e 5% dos produtos no destination charge e regista a divisão', async () => {
    const order = {
      id: 'order_2',
      total: 10_400,
      payment_expires_at: new Date(Date.now() + 60_000),
      order_stores: [
        { store_id: 'store_1', subtotal: 10_001, delivery_fee: 399 },
      ],
    };
    orderService.getPayableOrder.mockResolvedValue(order);
    prisma.store.findUnique.mockResolvedValue({
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      id: 'acct_store',
      configuration: {
        recipient: {
          capabilities: {
            stripe_balance: {
              stripe_transfers: { status: 'active' },
              payouts: { status: 'active' },
            },
          },
        },
      },
    });
    prisma.payment.findFirst.mockResolvedValue(null);
    prisma.payment.count.mockResolvedValue(0);
    stripeClient.paymentIntents.create.mockResolvedValue({
      id: 'pi_split',
      amount: order.total,
      currency: 'eur',
      client_secret: 'secret',
    });
    prisma.payment.upsert.mockResolvedValue({
      ...payment,
      stripe_payment_intent_id: 'pi_split',
      amount: order.total,
    });

    await service.createPayment('buyer_1', order.id);

    expect(stripeClient.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: order.total,
        application_fee_amount: 899,
        transfer_data: { destination: 'acct_store' },
      }),
      { idempotencyKey: `order-${order.id}-0` },
    );
    // 10 400 = 10 001 de produtos + 399 de portes; a loja fica com 10 001 - 500
    const [{ create }] = prisma.payment.upsert.mock.calls[0] as [
      { create: Record<string, unknown> },
    ];
    expect(create).toMatchObject({
      platform_fee: 500,
      seller_amount: 9_501,
      destination_account: 'acct_store',
    });
  });
});
