import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import Stripe from 'stripe';

import { WalletService } from './wallet.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

const REQUEST_ID = 'ad055968-f204-42ae-a557-0c1204dbd5ca';
const UPDATED_AT = new Date('2026-10-15T17:00:00.000Z');

/** Loja sem carteira, com o que a Coentros sabe dela e do dono. */
const storeWithoutAccount = {
  id: 'store_1',
  name: 'Padaria Artesanal',
  description: '  ',
  category: 'Alimentação',
  updated_at: UPDATED_AT,
  stripe_account_id: null,
  owner: { email: 'loja@example.pt', first_name: 'Ana', last_name: 'Silva' },
};

/** Pagamento de uma venda, como o findMany da carteira o devolve. */
const sale = (
  id: string,
  orderStatus: OrderStatus,
  sellerAmount: number,
  platformFee: number,
  {
    status = PaymentStatus.SUCCEEDED,
    paymentReference = `pi_${id}`,
    paidAt = '2026-10-10T10:00:00.000Z',
  }: {
    status?: PaymentStatus;
    paymentReference?: string;
    paidAt?: string;
  } = {},
) => ({
  id,
  status,
  platform_fee: platformFee,
  seller_amount: sellerAmount,
  stripe_payment_intent_id: `pi_${id}`,
  created_at: new Date(paidAt),
  order: {
    id: `order_${id}`,
    status: orderStatus,
    paid_at: new Date(paidAt),
    payment_reference: paymentReference,
  },
});

const payout = (
  id: string,
  amount: number,
  status: string,
  metadata: Record<string, string> = {},
) => ({
  id,
  amount,
  status,
  metadata,
  currency: 'eur',
  arrival_date: 1_760_400_000,
  created: 1_760_300_000,
});

describe('WalletService', () => {
  let service: WalletService;

  const tx = { $executeRaw: jest.fn() };
  const prisma = {
    $transaction: jest.fn(),
    payment: { findMany: jest.fn() },
    store: { findUnique: jest.fn(), update: jest.fn() },
  };
  const autoPagingToArray = jest.fn();
  const stripeClient = {
    v2: {
      core: { accounts: { create: jest.fn(), retrieve: jest.fn() } },
    },
    accountLinks: { create: jest.fn() },
    accounts: {
      createLoginLink: jest.fn(),
      listExternalAccounts: jest.fn(),
    },
    balanceSettings: { retrieve: jest.fn(), update: jest.fn() },
    balance: { retrieve: jest.fn() },
    balanceTransactions: { list: jest.fn() },
    payouts: { create: jest.fn(), list: jest.fn() },
  };

  /** Conta v2 da loja, como o retrieve com include a devolve. */
  const v2Account = ({
    status = 'active',
    requirementsFromUser = 0,
  }: { status?: string; requirementsFromUser?: number } = {}) => ({
    id: 'acct_store',
    configuration: {
      recipient: {
        capabilities: {
          stripe_balance: {
            stripe_transfers: { status },
            payouts: { status },
          },
        },
      },
    },
    requirements: {
      entries: [
        ...Array.from({ length: requirementsFromUser }, () => ({
          awaiting_action_from: 'user',
        })),
        { awaiting_action_from: 'stripe' },
      ],
    },
  });

  const manualPayouts = (interval = 'manual') =>
    stripeClient.balanceSettings.retrieve.mockResolvedValue({
      payments: { payouts: { schedule: { interval } } },
    });

  /** Loja com a carteira ativa, `stripeAvailable` libertado pelo Stripe. */
  const activeWallet = ({
    stripeAvailable,
    sales,
    payouts = [],
    instantGross = stripeAvailable,
    instantNet = instantGross,
    instantBank = true,
    releasesOn = [],
  }: {
    stripeAvailable: number;
    sales: ReturnType<typeof sale>[];
    payouts?: ReturnType<typeof payout>[];
    /** O que o Stripe deixa levantar já (bruto e líquido de taxa). */
    instantGross?: number;
    instantNet?: number;
    /** A conta bancária aceita levantamentos instantâneos. */
    instantBank?: boolean;
    /** Datas (unix) em que o Stripe liberta o que está pendente. */
    releasesOn?: number[];
  }) => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(v2Account());
    manualPayouts();
    stripeClient.accounts.listExternalAccounts.mockResolvedValue({
      data: [
        {
          id: 'ba_store',
          object: 'bank_account',
          bank_name: 'Millennium BCP',
          last4: '4821',
          default_for_currency: true,
          available_payout_methods: instantBank
            ? ['standard', 'instant']
            : ['standard'],
        },
      ],
    });
    prisma.payment.findMany.mockResolvedValue(sales);
    autoPagingToArray.mockResolvedValue(payouts);
    stripeClient.balance.retrieve.mockResolvedValue({
      available: [{ currency: 'eur', amount: stripeAvailable }],
      instant_available: [
        {
          currency: 'eur',
          amount: instantGross,
          net_available: instantBank
            ? [{ destination: 'ba_store', amount: instantNet }]
            : [],
        },
      ],
    });
    stripeClient.balanceTransactions.list.mockResolvedValue({
      data: releasesOn.map((availableOn) => ({
        status: 'pending',
        amount: 1_000,
        available_on: availableOn,
      })),
    });
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (fn: (client: typeof tx) => unknown) => fn(tx),
    );
    stripeClient.payouts.list.mockReturnValue({ autoPagingToArray });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: StripeService,
          useValue: { getClient: () => stripeClient },
        },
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

    service = module.get<WalletService>(WalletService);
  });

  it('cria a conta da loja em Accounts v2, já preenchida, com levantamentos manuais', async () => {
    prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);
    stripeClient.v2.core.accounts.create.mockResolvedValue({ id: 'acct_new' });
    manualPayouts('daily');
    stripeClient.accountLinks.create.mockResolvedValue({
      url: 'https://connect.stripe.com/setup/e/acct_new',
    });

    await expect(service.createOnboardingLink('seller_1')).resolves.toEqual({
      url: 'https://connect.stripe.com/setup/e/acct_new',
    });

    const [params, options] = stripeClient.v2.core.accounts.create.mock
      .calls[0] as [Record<string, unknown>, unknown];
    expect(params).toMatchObject({
      contact_email: 'loja@example.pt',
      display_name: 'Padaria Artesanal',
      dashboard: 'express',
      // O que a Coentros já sabe não volta a ser pedido na ativação
      identity: {
        country: 'PT',
        entity_type: 'individual',
        individual: {
          given_name: 'Ana',
          surname: 'Silva',
          email: 'loja@example.pt',
        },
      },
      defaults: {
        currency: 'eur',
        profile: {
          doing_business_as: 'Padaria Artesanal',
          product_description: 'Venda de alimentação na Coentros',
          // Em localhost não vai: o Stripe não aceita endereços locais
          business_url: undefined,
        },
        responsibilities: {
          fees_collector: 'application',
          losses_collector: 'application',
        },
      },
      configuration: {
        recipient: {
          capabilities: {
            stripe_balance: { stripe_transfers: { requested: true } },
          },
        },
      },
    });
    expect(options).toEqual({
      idempotencyKey: `connect-account-v2-store_1-${UPDATED_AT.getTime()}`,
    });
    expect(prisma.store.update).toHaveBeenCalledWith({
      where: { id: 'store_1' },
      data: { stripe_account_id: 'acct_new' },
    });
    expect(stripeClient.balanceSettings.update).toHaveBeenCalledWith(
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      { stripeAccount: 'acct_new' },
    );
    expect(stripeClient.accountLinks.create).toHaveBeenCalledWith({
      account: 'acct_new',
      type: 'account_onboarding',
      refresh_url:
        'http://localhost:3000/dashboard/store-profile/dashboard?tab=wallet&connect=refresh',
      return_url:
        'http://localhost:3000/dashboard/store-profile/dashboard?tab=wallet&connect=return',
      collection_options: {
        fields: 'currently_due',
        future_requirements: 'omit',
      },
    });
  });

  it('continua a ativação de uma conta que já existe, sem criar outra', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_store',
    });
    stripeClient.accountLinks.create.mockResolvedValue({
      url: 'https://connect.stripe.com/setup/e/acct_store',
    });

    await expect(service.createOnboardingLink('seller_1')).resolves.toEqual({
      url: 'https://connect.stripe.com/setup/e/acct_store',
    });
    expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
    expect(stripeClient.accountLinks.create).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'acct_store' }),
    );
  });

  it('responde 502 com uma mensagem clara quando o Stripe recusa a ativação', async () => {
    prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);
    stripeClient.v2.core.accounts.create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        message: 'Stripe no longer recommends Accounts v1…',
      }),
    );

    await expect(
      service.createOnboardingLink('seller_1'),
    ).rejects.toMatchObject({
      status: 502,
      response: { code: 'wallet_activation_failed' },
    });
    expect(prisma.store.update).not.toHaveBeenCalled();
  });

  it('responde 503 (e não "tente daqui a pouco") quando a plataforma ainda não pode criar contas', async () => {
    prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);
    stripeClient.v2.core.accounts.create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        code: 'account_create_activation_required',
        message:
          'Your account must be activated in order to create accounts. You can activate your accounts at https://dashboard.stripe.com/account/onboarding.',
      }),
    );

    await expect(
      service.createOnboardingLink('seller_1'),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'wallet_platform_not_ready' },
    });
    expect(prisma.store.update).not.toHaveBeenCalled();
    expect(stripeClient.accountLinks.create).not.toHaveBeenCalled();
  });

  it('responde 503 quando o Stripe recusa o link por o FRONTEND_URL não ser https (live)', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_existing',
    });
    stripeClient.accountLinks.create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        message: 'Livemode requests must always be redirected via HTTPS.',
      }),
    );

    await expect(
      service.createOnboardingLink('seller_1'),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'wallet_platform_not_ready' },
    });
    expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
  });

  it('diz ao checkout se a loja aceita pagamentos online', async () => {
    // Sem carteira: nem pergunta ao Stripe
    prisma.store.findUnique.mockResolvedValueOnce({ stripe_account_id: null });
    await expect(
      service.storeAcceptsOnlinePayments('store_1'),
    ).resolves.toEqual({ online_payments: false });
    expect(stripeClient.v2.core.accounts.retrieve).not.toHaveBeenCalled();

    // Carteira ainda em verificação
    prisma.store.findUnique.mockResolvedValueOnce({
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValueOnce(
      v2Account({ status: 'pending' }),
    );
    await expect(
      service.storeAcceptsOnlinePayments('store_1'),
    ).resolves.toEqual({ online_payments: false });

    // Carteira ativa
    prisma.store.findUnique.mockResolvedValueOnce({
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValueOnce(v2Account());
    await expect(
      service.storeAcceptsOnlinePayments('store_1'),
    ).resolves.toEqual({ online_payments: true });
  });

  it('mostra se a carteira espera por dados da loja ou pela verificação', async () => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
      v2Account({ status: 'pending', requirementsFromUser: 2 }),
    );

    await expect(service.getAccount('seller_1')).resolves.toEqual({
      connected: true,
      transfers_enabled: false,
      payouts_enabled: false,
      requirements_due: 2,
      platform_fee_percent: 5,
    });
  });

  it('separa o saldo disponível, em liquidação e a receber', async () => {
    activeWallet({
      stripeAvailable: 6_000,
      sales: [
        // Concluída: 100 € - 5 € de comissão
        sale('done', OrderStatus.COMPLETED, 9_500, 500),
        // Ainda a caminho do cliente
        sale('shipping', OrderStatus.SHIPPED, 1_900, 100, {
          paidAt: '2026-10-12T10:00:00.000Z',
        }),
        // Cancelada e devolvida ao cliente
        sale('cancelled', OrderStatus.CANCELLED, 4_750, 250, {
          status: PaymentStatus.REFUNDED,
        }),
        // Pagou depois de o pedido expirar: devolvido, não é uma venda
        sale('late', OrderStatus.CANCELLED, 4_750, 250, {
          status: PaymentStatus.REFUNDED,
          paymentReference: 'pi_outro',
        }),
      ],
      payouts: [
        payout('po_paid', 2_000, 'paid'),
        payout('po_failed', 1_000, 'failed'),
      ],
    });

    const wallet = await service.getWallet('seller_1');

    // Concluídas e por levantar: 9 500 - 2 000 = 7 500, mas o Stripe só
    // libertou 6 000; os outros 1 500 ainda estão em liquidação
    expect(wallet).toMatchObject({
      available_cents: 6_000,
      clearing_cents: 1_500,
      pending_cents: 1_900,
      pending_orders: 1,
      platform_fee_percent: 5,
      bank_account: { bank_name: 'Millennium BCP', last4: '4821' },
    });
    expect(wallet.movements.map((movement) => movement.id)).toEqual([
      'shipping',
      'done',
      'cancelled',
      'po_paid',
      'po_failed',
    ]);
    expect(wallet.movements[1]).toMatchObject({
      kind: 'sale',
      order_id: 'order_done',
      gross_cents: 10_000,
      commission_cents: 500,
      net_cents: 9_500,
      status: 'available',
    });
    expect(wallet.movements[2]).toMatchObject({ status: 'refunded' });
  });

  it('não deixa levantar dinheiro de pedidos ainda em curso', async () => {
    // O Stripe já libertou 10 000, mas só 3 000 são de pedidos concluídos
    activeWallet({
      stripeAvailable: 10_000,
      sales: [
        sale('done', OrderStatus.COMPLETED, 3_000, 158),
        sale('open', OrderStatus.PREPARING, 7_000, 368),
      ],
    });

    await expect(
      service.createPayout('seller_1', {
        amount_cents: 5_000,
        request_id: REQUEST_ID,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'insufficient_available_balance' },
    });
    expect(stripeClient.payouts.create).not.toHaveBeenCalled();
  });

  it('levanta o saldo disponível, um levantamento de cada vez por loja', async () => {
    activeWallet({
      stripeAvailable: 5_000,
      sales: [sale('done', OrderStatus.COMPLETED, 4_000, 211)],
    });
    // Conta ainda com levantamentos automáticos
    manualPayouts('daily');
    stripeClient.payouts.create.mockResolvedValue(
      payout('po_new', 1_500, 'pending', { request_id: REQUEST_ID }),
    );

    await expect(
      service.createPayout('seller_1', {
        amount_cents: 1_500,
        request_id: REQUEST_ID,
      }),
    ).resolves.toMatchObject({ id: 'po_new', amount_cents: 1_500 });

    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(stripeClient.balanceSettings.update).toHaveBeenCalledWith(
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      { stripeAccount: 'acct_store' },
    );
    expect(stripeClient.payouts.create).toHaveBeenCalledWith(
      {
        amount: 1_500,
        currency: 'eur',
        method: 'standard',
        metadata: { request_id: REQUEST_ID, store_id: 'store_1' },
      },
      {
        stripeAccount: 'acct_store',
        idempotencyKey: `store-payout-acct_store-${REQUEST_ID}`,
      },
    );
  });

  it('deixa levantar já, com instantâneo, o que ainda está em liquidação', async () => {
    // O caso real: duas vendas concluídas (9,50 € e 3,80 €) que o Stripe só
    // liberta para levantamento normal daqui a 7 dias
    const releaseOn = Date.parse('2026-10-22T00:00:00.000Z') / 1000;
    activeWallet({
      stripeAvailable: 0,
      instantGross: 1_330,
      sales: [
        sale('a', OrderStatus.COMPLETED, 950, 50),
        sale('b', OrderStatus.COMPLETED, 380, 20),
      ],
      releasesOn: [releaseOn],
    });

    await expect(service.getWallet('seller_1')).resolves.toMatchObject({
      available_cents: 0,
      instant_available_cents: 1_330,
      instant_fee_rate: 0,
      clearing_cents: 1_330,
      clearing_available_on: '2026-10-22T00:00:00.000Z',
      bank_account: { last4: '4821', instant: true },
    });

    // O normal ainda não dá; o instantâneo sim, para a conta bancária da loja
    await expect(
      service.createPayout('seller_1', {
        amount_cents: 1_330,
        request_id: REQUEST_ID,
      }),
    ).rejects.toMatchObject({
      response: { code: 'insufficient_available_balance' },
    });

    stripeClient.payouts.create.mockResolvedValue({
      ...payout('po_instant', 1_330, 'pending'),
      method: 'instant',
    });
    await expect(
      service.createPayout('seller_1', {
        amount_cents: 1_330,
        request_id: REQUEST_ID,
        method: 'instant',
      }),
    ).resolves.toMatchObject({ id: 'po_instant', method: 'instant' });
    expect(stripeClient.payouts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1_330,
        method: 'instant',
        destination: 'ba_store',
      }),
      expect.objectContaining({ stripeAccount: 'acct_store' }),
    );
  });

  it('com taxa no instantâneo, só deixa levantar o valor líquido', async () => {
    activeWallet({
      stripeAvailable: 0,
      instantGross: 1_000,
      instantNet: 990,
      sales: [sale('a', OrderStatus.COMPLETED, 1_000, 53)],
    });

    await expect(service.getWallet('seller_1')).resolves.toMatchObject({
      instant_available_cents: 990,
      instant_fee_rate: 0.01,
    });
  });

  it('recusa o instantâneo se a conta bancária não o aceita ou abaixo do mínimo', async () => {
    activeWallet({
      stripeAvailable: 0,
      instantGross: 1_000,
      instantBank: false,
      sales: [sale('a', OrderStatus.COMPLETED, 1_000, 53)],
    });
    await expect(
      service.createPayout('seller_1', {
        amount_cents: 500,
        request_id: REQUEST_ID,
        method: 'instant',
      }),
    ).rejects.toMatchObject({ response: { code: 'instant_unavailable' } });

    activeWallet({
      stripeAvailable: 0,
      instantGross: 1_000,
      sales: [sale('a', OrderStatus.COMPLETED, 1_000, 53)],
    });
    await expect(
      service.createPayout('seller_1', {
        amount_cents: 39,
        request_id: REQUEST_ID,
        method: 'instant',
      }),
    ).rejects.toMatchObject({ response: { code: 'instant_minimum' } });
    expect(stripeClient.payouts.create).not.toHaveBeenCalled();
  });

  it('devolve o mesmo levantamento quando o pedido se repete', async () => {
    activeWallet({
      stripeAvailable: 0,
      sales: [sale('done', OrderStatus.COMPLETED, 1_500, 79)],
      payouts: [
        payout('po_done', 1_500, 'pending', { request_id: REQUEST_ID }),
      ],
    });

    await expect(
      service.createPayout('seller_1', {
        amount_cents: 1_500,
        request_id: REQUEST_ID,
      }),
    ).resolves.toMatchObject({ id: 'po_done', amount_cents: 1_500 });
    expect(stripeClient.payouts.create).not.toHaveBeenCalled();
  });

  it('devolve 409 quando o Stripe recusa o levantamento', async () => {
    activeWallet({
      stripeAvailable: 2_000,
      sales: [sale('done', OrderStatus.COMPLETED, 2_000, 105)],
    });
    stripeClient.payouts.create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        code: 'balance_insufficient',
        message: 'Insufficient funds in Stripe account.',
      }),
    );

    await expect(
      service.createPayout('seller_1', {
        amount_cents: 1_500,
        request_id: REQUEST_ID,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'insufficient_available_balance' },
    });
  });
});
