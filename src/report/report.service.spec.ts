import { Test, TestingModule } from '@nestjs/testing';

import { ReportService } from './report.service';
import { WalletService } from '../payments/wallet.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

// Outubro de 2026 em Lisboa (a hora de inverno começa a 25)
const october = {
  from: '2026-09-30T23:00:00.000Z',
  to: '2026-11-01T00:00:00.000Z',
};
const unix = (iso: string) => Date.parse(iso) / 1000;

const store = {
  id: 'store_1',
  name: 'Padaria Artesanal',
  address: 'Rua Augusta 100, Lisboa',
  stripe_account_id: 'acct_store' as string | null,
};

/** Um pagamento da loja na Stripe, como a pesquisa o devolve (com a cobrança). */
const intent = (
  id: string,
  {
    amount,
    fee,
    paidAt,
    refunded = 0,
    method,
  }: {
    amount: number;
    /** application_fee_amount: comissão e portes da Coentros */
    fee: number;
    paidAt: string;
    refunded?: number;
    method: object;
  },
) => ({
  id,
  amount,
  amount_received: amount,
  application_fee_amount: fee,
  created: unix(paidAt) - 60,
  metadata: { order_id: `order-${id}`, store_id: 'store_1' },
  latest_charge: {
    created: unix(paidAt),
    amount_refunded: refunded,
    payment_method_details: method,
  },
});

/** Um levantamento, como o WalletService.listWithdrawals o devolve. */
const withdrawal = (
  id: string,
  amount: number,
  status: string,
  reference: string | null = null,
) => ({
  kind: 'withdrawal',
  id,
  amount_cents: amount,
  method: 'standard',
  status,
  arrival_date: '2026-10-22T00:00:00.000Z',
  created_at: '2026-10-20T09:00:00.000Z',
  reference,
});

describe('ReportService', () => {
  let service: ReportService;

  const prisma = { store: { findUnique: jest.fn() } };
  const autoPagingToArray = jest.fn();
  const stripeClient = {
    paymentIntents: { search: jest.fn() },
    balance: { retrieve: jest.fn() },
    v2: { core: { accounts: { retrieve: jest.fn() } } },
  };
  const wallet = { listWithdrawals: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    stripeClient.paymentIntents.search.mockReturnValue({ autoPagingToArray });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: { getClient: () => stripeClient } },
        { provide: WalletService, useValue: wallet },
      ],
    }).compile();
    service = module.get<ReportService>(ReportService);
  });

  /** Outubro na Stripe: um MB WAY, um cartão reembolsado e um com reembolso parcial. */
  const monthOnStripe = () => {
    prisma.store.findUnique.mockResolvedValue(store);
    autoPagingToArray.mockResolvedValue([
      // 00:30 de 13 de outubro em Lisboa: conta nesse dia
      intent('pi_mbway', {
        amount: 1_300,
        fee: 350,
        paidAt: '2026-10-12T23:30:00.000Z',
        method: { type: 'mb_way', mb_way: {} },
      }),
      intent('pi_card', {
        amount: 2_000,
        fee: 400,
        paidAt: '2026-10-12T10:00:00.000Z',
        refunded: 2_000,
        method: { type: 'card', card: { brand: 'visa', last4: '4242' } },
      }),
      intent('pi_partial', {
        amount: 1_000,
        fee: 200,
        paidAt: '2026-10-05T10:00:00.000Z',
        refunded: 500,
        method: { type: 'mb_way', mb_way: {} },
      }),
    ]);
    wallet.listWithdrawals.mockResolvedValue([
      withdrawal('po_paid', 2_000, 'paid', 'SEPA20261020ABC'),
      withdrawal('po_transit', 500, 'in_transit'),
      withdrawal('po_failed', 700, 'failed'),
    ]);
    stripeClient.balance.retrieve.mockResolvedValue({
      available: [{ currency: 'eur', amount: 1_250 }],
      pending: [{ currency: 'eur', amount: 400 }],
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      id: 'acct_store',
      created: '2026-08-03T09:00:00.000Z',
    });
  };

  it('procura na Stripe só os pagamentos da loja feitos no período', async () => {
    monthOnStripe();

    await service.getSalesReport('seller_1', october);

    expect(stripeClient.paymentIntents.search).toHaveBeenCalledWith({
      query: `metadata['store_id']:'store_1' AND status:'succeeded' AND created>=${unix(october.from)} AND created<${unix(october.to)}`,
      limit: 100,
      expand: ['data.latest_charge'],
    });
    expect(wallet.listWithdrawals).toHaveBeenCalledWith(
      'acct_store',
      new Date(october.from),
      new Date(october.to),
    );
    expect(stripeClient.balance.retrieve).toHaveBeenCalledWith(
      {},
      { stripeAccount: 'acct_store' },
    );
  });

  it('resume o que a Stripe tem: pago, retido, transferido e reembolsado', async () => {
    monthOnStripe();

    const report = await service.getSalesReport('seller_1', october);

    // Loja: 950 + 1 600 + 800 = 3 350; reembolsos revertem 1 600 + 400
    expect(report.summary).toEqual({
      payments: { count: 3, total_cents: 4_300 },
      retained_cents: 950,
      store_cents: 3_350,
      refunds: { count: 2, total_cents: 2_500, store_cents: 2_000 },
      net_cents: 1_350,
      average_cents: 1_433,
    });
    expect(report.by_method).toEqual([
      { method: 'MB WAY', count: 2, total_cents: 2_300 },
      { method: 'Cartão', count: 1, total_cents: 2_000 },
    ]);
    expect(report.days).toEqual([
      { date: '2026-10-05', count: 1, total_cents: 1_000, net_cents: 400 },
      { date: '2026-10-12', count: 1, total_cents: 2_000, net_cents: 0 },
      { date: '2026-10-13', count: 1, total_cents: 1_300, net_cents: 950 },
    ]);
    expect(report.account_created_at).toBe('2026-08-03T09:00:00.000Z');
  });

  it('detalha cada pagamento, do mais recente para o mais antigo', async () => {
    monthOnStripe();

    const { payments } = await service.getSalesReport('seller_1', october);

    expect(payments.map((payment) => payment.id)).toEqual([
      'pi_mbway',
      'pi_card',
      'pi_partial',
    ]);
    expect(payments[0]).toMatchObject({
      order_id: 'order-pi_mbway',
      paid_at: '2026-10-12T23:30:00.000Z',
      method_label: 'MB WAY',
      status: 'paid',
      amount_cents: 1_300,
      retained_cents: 350,
      store_cents: 950,
      net_cents: 950,
    });
    expect(payments[1]).toMatchObject({
      method_label: 'Cartão Visa •••• 4242',
      status: 'refunded',
      store_refunded_cents: 1_600,
      net_cents: 0,
    });
    expect(payments[2]).toMatchObject({
      status: 'partially_refunded',
      refunded_cents: 500,
      store_refunded_cents: 400,
      net_cents: 400,
    });
  });

  it('junta o saldo e os levantamentos da conta na Stripe', async () => {
    monthOnStripe();

    const { wallet: account } = await service.getSalesReport(
      'seller_1',
      october,
    );

    // O falhado voltou à carteira
    expect(account).toMatchObject({
      available_cents: 1_250,
      pending_cents: 400,
      count: 2,
      paid_cents: 2_000,
      in_progress_cents: 500,
      failed_count: 1,
    });
    expect(account.withdrawals).toHaveLength(3);
  });

  it('sem conta na Stripe não há relatório', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...store,
      stripe_account_id: null,
    });

    await expect(
      service.getSalesReport('seller_1', october),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'seller_payout_setup_required' },
    });
    expect(stripeClient.paymentIntents.search).not.toHaveBeenCalled();
  });

  it('recusa períodos invertidos ou maiores do que um ano', async () => {
    for (const period of [
      { from: october.from, to: october.from },
      { from: october.to, to: october.from },
      { from: '2025-01-01T00:00:00.000Z', to: october.to },
    ]) {
      await expect(
        service.getSalesReport('seller_1', period),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'invalid_report_period' },
      });
    }
    expect(prisma.store.findUnique).not.toHaveBeenCalled();
  });

  it('emite o relatório em PDF, com o nome do mês', async () => {
    monthOnStripe();

    const pdf = await service.getSalesReportPdf('seller_1', october);

    expect(pdf.filename).toBe('coentros-vendas-2026-10.pdf');
    expect(pdf.content.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
