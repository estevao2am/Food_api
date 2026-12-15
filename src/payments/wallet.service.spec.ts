import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import Stripe from 'stripe';

import { WalletService } from './wallet.service';
import { WalletStatusService } from './wallet-status.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

const REQUEST_ID = 'ad055968-f204-42ae-a557-0c1204dbd5ca';

/** Uma foto PNG (só o cabeçalho conta para a verificação) com estas dimensões. */
const photo = (name: string, width = 1600, height = 1000) => {
  const buffer = Buffer.alloc(8 * 1024);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return {
    buffer,
    size: buffer.length,
    originalname: `${name}.png`,
  } as Express.Multer.File;
};

/** Um PDF digitalizado (sem palavra-passe). */
const pdf = (name: string) => {
  const buffer = Buffer.concat([
    Buffer.from('%PDF-1.7\n'),
    Buffer.alloc(8 * 1024, ' '),
    Buffer.from('%%EOF'),
  ]);
  return {
    buffer,
    size: buffer.length,
    originalname: `${name}.pdf`,
  } as Express.Multer.File;
};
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
  // Estado da verificação e auditoria (testados em wallet-status.service.spec)
  const walletStatus = {
    apply: jest.fn(),
    record: jest.fn(),
    notifyBankAccountChanged: jest.fn(),
    documentsSent: jest.fn(),
  };
  const stripeClient = {
    v2: {
      core: {
        accounts: { create: jest.fn(), retrieve: jest.fn(), update: jest.fn() },
      },
    },
    accounts: {
      createExternalAccount: jest.fn(),
      deleteExternalAccount: jest.fn(),
      listExternalAccounts: jest.fn(),
    },
    files: { create: jest.fn() },
    balanceSettings: { retrieve: jest.fn(), update: jest.fn() },
    balance: { retrieve: jest.fn() },
    balanceTransactions: { list: jest.fn() },
    payouts: { create: jest.fn(), list: jest.fn() },
  };

  /** Conta v2 da loja (sem painel Stripe), como o retrieve com include a devolve. */
  const v2Account = ({
    status = 'active',
    fromUser = [],
    errors = [],
  }: {
    status?: string;
    /** Campos que o vendedor ainda tem de dar (ex.: "identity.individual.date_of_birth"). */
    fromUser?: string[];
    errors?: string[];
  } = {}) => ({
    id: 'acct_store',
    dashboard: 'none',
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
        ...fromUser.map((description) => ({
          awaiting_action_from: 'user',
          description,
          minimum_deadline: { status: 'currently_due' },
          errors: errors.map((code) => ({ code, description: code })),
        })),
        {
          awaiting_action_from: 'stripe',
          description: 'identity.individual.verification',
          minimum_deadline: { status: 'currently_due' },
          errors: [],
        },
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

  // Configuração da API (nos testes os instantâneos estão ligados)
  let config: Record<string, string>;

  beforeEach(async () => {
    jest.resetAllMocks();
    config = { PLATFORM_FEE_PERCENT: '5', INSTANT_PAYOUTS_ENABLED: 'true' };
    prisma.$transaction.mockImplementation(
      (fn: (client: typeof tx) => unknown) => fn(tx),
    );
    stripeClient.payouts.list.mockReturnValue({ autoPagingToArray });
    walletStatus.apply.mockResolvedValue({ changed: false });
    walletStatus.record.mockResolvedValue(undefined);
    walletStatus.notifyBankAccountChanged.mockResolvedValue(undefined);
    walletStatus.documentsSent.mockResolvedValue({
      identity: false,
      address: false,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        { provide: PrismaService, useValue: prisma },
        { provide: WalletStatusService, useValue: walletStatus },
        {
          provide: StripeService,
          useValue: { getClient: () => stripeClient },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(
              (key: string) => config[key] ?? 'http://localhost:3000',
            ),
          },
        },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
  });

  /** O que o vendedor preenche no formulário da carteira. */
  const activation = {
    given_name: 'Ana',
    surname: 'Silva',
    date_of_birth: '1990-06-15',
    nif: '123456789',
    address_line1: 'Rua Augusta 100',
    address_line2: '',
    postal_code: '1100-053',
    city: 'Lisboa',
    iban: 'PT50000201231234567890154',
    resides_in_portugal: true as const,
    accept_terms: true as const,
  };
  const consent = { ip: '85.240.1.10', userAgent: 'Mozilla/5.0' };

  it('ativa a carteira na Coentros: conta sem painel Stripe, com os dados, os termos e o IBAN', async () => {
    prisma.store.findUnique
      .mockResolvedValueOnce(storeWithoutAccount)
      .mockResolvedValueOnce({ id: 'store_1', stripe_account_id: 'acct_new' });
    stripeClient.v2.core.accounts.create.mockResolvedValue({ id: 'acct_new' });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
      v2Account({ status: 'pending' }),
    );
    manualPayouts('daily');
    stripeClient.accounts.createExternalAccount.mockResolvedValue({
      id: 'ba_new',
    });
    stripeClient.accounts.listExternalAccounts.mockResolvedValue({
      data: [{ id: 'ba_new' }],
    });

    await expect(
      service.activateWallet('seller_1', activation, consent),
    ).resolves.toMatchObject({ connected: true, transfers_enabled: false });

    const [params, options] = stripeClient.v2.core.accounts.create.mock
      .calls[0] as [Record<string, unknown>, { idempotencyKey: string }];
    expect(params).toMatchObject({
      contact_email: 'loja@example.pt',
      display_name: 'Padaria Artesanal',
      // Sem painel Stripe: o vendedor nunca sai da Coentros
      dashboard: 'none',
      identity: {
        country: 'PT',
        entity_type: 'individual',
        individual: {
          given_name: 'Ana',
          surname: 'Silva',
          email: 'loja@example.pt',
          date_of_birth: { day: 15, month: 6, year: 1990 },
          id_numbers: [{ type: 'pt_nif', value: '123456789' }],
          address: {
            line1: 'Rua Augusta 100',
            line2: undefined,
            postal_code: '1100-053',
            city: 'Lisboa',
            country: 'PT',
          },
        },
        attestations: {
          terms_of_service: {
            account: {
              date: expect.any(String) as string,
              ip: '85.240.1.10',
              user_agent: 'Mozilla/5.0',
            },
          },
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
    expect(options.idempotencyKey).toMatch(
      new RegExp(
        `^connect-account-v2-store_1-${UPDATED_AT.getTime()}-[0-9a-f]{16}$`,
      ),
    );
    expect(prisma.store.update).toHaveBeenCalledWith({
      where: { id: 'store_1' },
      data: { stripe_account_id: 'acct_new' },
    });
    expect(stripeClient.balanceSettings.update).toHaveBeenCalledWith(
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      { stripeAccount: 'acct_new' },
    );
    expect(stripeClient.accounts.createExternalAccount).toHaveBeenCalledWith(
      'acct_new',
      {
        external_account: {
          object: 'bank_account',
          country: 'PT',
          currency: 'eur',
          account_number: 'PT50000201231234567890154',
          account_holder_name: 'Ana Silva',
          account_holder_type: 'individual',
        },
        default_for_currency: true,
      },
    );
  });

  it('completa uma conta que já existe, sem criar outra, e troca o IBAN antigo', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.update.mockResolvedValue({
      id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(v2Account());
    stripeClient.accounts.createExternalAccount.mockResolvedValue({
      id: 'ba_new',
    });
    stripeClient.accounts.listExternalAccounts.mockResolvedValue({
      data: [{ id: 'ba_new' }, { id: 'ba_old' }],
    });

    await service.activateWallet('seller_1', activation, consent);

    expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
    expect(stripeClient.v2.core.accounts.update).toHaveBeenCalledWith(
      'acct_store',
      {
        identity: {
          individual: expect.objectContaining({
            given_name: 'Ana',
          }) as unknown,
          attestations: expect.objectContaining({
            terms_of_service: expect.anything() as unknown,
          }) as unknown,
        },
      },
    );
    expect(stripeClient.accounts.deleteExternalAccount).toHaveBeenCalledWith(
      'acct_store',
      'ba_old',
    );
  });

  it.each([
    [{ iban: 'PT50000201231234567890155' }, 'invalid_iban'],
    [{ nif: '123456780' }, 'invalid_nif'],
    [
      { date_of_birth: `${new Date().getFullYear() - 16}-01-01` },
      'seller_under_age',
    ],
  ])('recusa %o sem ir ao Stripe', async (change, code) => {
    prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);

    await expect(
      service.activateWallet('seller_1', { ...activation, ...change }, consent),
    ).rejects.toMatchObject({ status: 400, response: { code } });
    expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
  });

  it.each([
    'account_create_activation_required',
    'account_creation_requirement_collection_unacknowledged',
    'account_creation_liability_unacknowledged',
  ])(
    'responde 503 (e não "tente daqui a pouco") quando falta configurar a plataforma: %s',
    async (code) => {
      prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);
      stripeClient.v2.core.accounts.create.mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          code,
          message: 'Please review the responsibilities…',
        }),
      );

      await expect(
        service.activateWallet('seller_1', activation, consent),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'wallet_platform_not_ready' },
      });
      expect(prisma.store.update).not.toHaveBeenCalled();
    },
  );

  it('troca uma conta Express que nunca ficou ativa por uma conta da Coentros', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_express',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      ...v2Account({ status: 'restricted' }),
      dashboard: 'express',
    });
    stripeClient.balance.retrieve.mockResolvedValue({
      available: [{ currency: 'eur', amount: 0 }],
      pending: [{ currency: 'eur', amount: 0 }],
    });
    stripeClient.v2.core.accounts.create.mockResolvedValue({ id: 'acct_new' });
    manualPayouts();
    stripeClient.accounts.createExternalAccount.mockResolvedValue({
      id: 'ba_new',
    });
    stripeClient.accounts.listExternalAccounts.mockResolvedValue({
      data: [{ id: 'ba_new' }],
    });

    await service.activateWallet('seller_1', activation, consent);

    // Nas contas Express o Stripe não deixa a plataforma aceitar os termos
    expect(stripeClient.v2.core.accounts.update).not.toHaveBeenCalled();
    expect(stripeClient.v2.core.accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({ dashboard: 'none' }),
      expect.anything(),
    );
    expect(prisma.store.update).toHaveBeenCalledWith({
      where: { id: 'store_1' },
      data: { stripe_account_id: 'acct_new' },
    });
  });

  it('não mexe numa conta Express que já recebe vendas', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_express',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      ...v2Account(),
      dashboard: 'express',
    });
    stripeClient.balance.retrieve.mockResolvedValue({
      available: [{ currency: 'eur', amount: 1_250 }],
      pending: [],
    });

    await expect(
      service.activateWallet('seller_1', activation, consent),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'wallet_managed_by_stripe' },
    });
    expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
    expect(prisma.store.update).not.toHaveBeenCalled();
  });

  it('responde 400 com uma mensagem clara quando o banco recusa o IBAN', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(v2Account());
    stripeClient.v2.core.accounts.update.mockResolvedValue({
      id: 'acct_store',
    });
    stripeClient.accounts.createExternalAccount.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        param: 'external_account[account_number]',
        message: 'Invalid account number',
      }),
    );

    await expect(
      service.activateWallet('seller_1', activation, consent),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'wallet_details_rejected',
        message:
          'O banco não aceitou este IBAN. Confirme-o ou use outra conta.',
      },
    });
  });

  it('muda o IBAN na Coentros, mas não nas contas Express antigas', async () => {
    prisma.store.findUnique.mockResolvedValue({
      ...storeWithoutAccount,
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(v2Account());
    stripeClient.accounts.createExternalAccount.mockResolvedValue({
      id: 'ba_new',
    });
    stripeClient.accounts.listExternalAccounts
      .mockResolvedValueOnce({ data: [{ id: 'ba_new' }, { id: 'ba_old' }] })
      .mockResolvedValueOnce({
        data: [
          {
            id: 'ba_new',
            object: 'bank_account',
            bank_name: 'Caixa Geral de Depósitos',
            last4: '0154',
            default_for_currency: true,
            available_payout_methods: ['standard'],
          },
        ],
      });

    await expect(
      service.updateBankAccount('seller_1', { iban: activation.iban }),
    ).resolves.toEqual({
      bank_account: {
        bank_name: 'Caixa Geral de Depósitos',
        last4: '0154',
        instant: false,
      },
    });
    expect(stripeClient.accounts.deleteExternalAccount).toHaveBeenCalledWith(
      'acct_store',
      'ba_old',
    );
    // Fica registado e o dono é avisado (só com os últimos 4 dígitos)
    const last4 = activation.iban.replace(/\s/g, '').slice(-4);
    expect(walletStatus.record).toHaveBeenCalledWith({
      storeId: 'store_1',
      actor: 'seller',
      actorId: 'seller_1',
      action: 'bank_account_changed',
      details: { iban_last4: last4 },
    });
    expect(walletStatus.notifyBankAccountChanged).toHaveBeenCalledWith({
      to: 'loja@example.pt',
      recipientName: 'Ana',
      storeId: 'store_1',
      storeName: 'Padaria Artesanal',
      last4,
    });

    // Express: o IBAN só muda nas páginas do Stripe
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue({
      ...v2Account(),
      dashboard: 'express',
    });
    walletStatus.notifyBankAccountChanged.mockClear();
    await expect(
      service.updateBankAccount('seller_1', { iban: activation.iban }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'wallet_managed_by_stripe' },
    });
    expect(walletStatus.notifyBankAccountChanged).not.toHaveBeenCalled();
  });

  it('envia o documento de identificação em nome da conta da loja', async () => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });
    stripeClient.files.create
      .mockResolvedValueOnce({ id: 'file_front' })
      .mockResolvedValueOnce({ id: 'file_back' });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
      v2Account({ status: 'pending' }),
    );
    await service.uploadDocument(
      'seller_1',
      'identity',
      photo('frente'),
      photo('verso'),
    );

    expect(stripeClient.files.create).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'identity_document' }),
      { stripeAccount: 'acct_store' },
    );
    expect(stripeClient.v2.core.accounts.update).toHaveBeenCalledWith(
      'acct_store',
      {
        identity: {
          individual: {
            documents: {
              primary_verification: {
                type: 'front_back',
                front_back: { front: 'file_front', back: 'file_back' },
              },
            },
          },
        },
      },
    );
    // Fica registado, só com as referências dos ficheiros no Stripe
    expect(walletStatus.record).toHaveBeenCalledWith({
      storeId: 'store_1',
      actor: 'seller',
      actorId: 'seller_1',
      action: 'identity_document_sent',
      details: {
        files: { front: 'file_front', back: 'file_back' },
        kinds: { front: 'png', back: 'png' },
      },
    });
  });

  it('envia o comprovativo de morada como documento secundário da pessoa', async () => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });
    stripeClient.files.create.mockResolvedValueOnce({ id: 'file_bill' });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
      v2Account({ status: 'pending' }),
    );

    await service.uploadDocument('seller_1', 'address', pdf('fatura'));

    expect(stripeClient.v2.core.accounts.update).toHaveBeenCalledWith(
      'acct_store',
      {
        identity: {
          individual: {
            documents: {
              secondary_verification: {
                type: 'front_back',
                front_back: { front: 'file_bill', back: undefined },
              },
            },
          },
        },
      },
    );
    expect(walletStatus.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'address_document_sent',
        details: {
          files: { front: 'file_bill', back: null },
          kinds: { front: 'pdf', back: null },
        },
      }),
    );
  });

  it('recusa ficheiros que o Stripe não ia aceitar, sem os enviar', async () => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });

    // Um ficheiro de texto com o nome .jpg
    await expect(
      service.uploadDocument('seller_1', 'identity', {
        buffer: Buffer.alloc(4096, 'a'),
        size: 4096,
        originalname: 'frente.jpg',
      } as Express.Multer.File),
    ).rejects.toMatchObject({
      response: { code: 'invalid_document_file' },
    });
    // Uma foto tirada de longe (300 px)
    await expect(
      service.uploadDocument('seller_1', 'identity', photo('frente', 300, 200)),
    ).rejects.toMatchObject({
      response: { code: 'document_low_resolution' },
    });
    expect(stripeClient.files.create).not.toHaveBeenCalled();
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

  it('mostra o que falta à carteira, agrupado como o ecrã o pede', async () => {
    prisma.store.findUnique.mockResolvedValue({
      id: 'store_1',
      stripe_account_id: 'acct_store',
    });
    stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
      v2Account({
        status: 'pending',
        fromUser: [
          'identity.individual.date_of_birth',
          'identity.individual.address.line1',
          'identity.individual.documents.primary_verification',
        ],
        errors: ['verification_failed_keyed_identity'],
      }),
    );

    await expect(service.getAccount('seller_1')).resolves.toEqual({
      connected: true,
      transfers_enabled: false,
      payouts_enabled: false,
      requirements_due: 2,
      missing: ['personal_details', 'identity_document'],
      urgent: true,
      problem:
        'Não foi possível confirmar a sua identidade com os dados indicados. Envie uma foto do documento de identificação.',
      managed_by_stripe: false,
      documents_sent: { identity: false, address: false },
      platform_fee_percent: 5,
    });
    expect(walletStatus.documentsSent).toHaveBeenCalledWith('store_1');
  });

  it.each([
    [
      'uma localidade fora de Portugal',
      { city: 'Luanda' },
      'address_outside_portugal',
    ],
    [
      'um IBAN de fora da zona SEPA',
      // IBAN angolano (dígito de controlo certo)
      { iban: 'AO06004400006729503010102' },
      'iban_country_unsupported',
    ],
    ['o NIF de uma empresa', { nif: '503504564' }, 'nif_not_personal'],
  ])(
    'recusa ativar a carteira com %s, antes de chamar o Stripe',
    async (_case, change, code) => {
      prisma.store.findUnique.mockResolvedValue(storeWithoutAccount);

      await expect(
        service.activateWallet(
          'seller_1',
          { ...activation, ...change },
          consent,
        ),
      ).rejects.toMatchObject({ status: 400, response: { code } });
      expect(stripeClient.v2.core.accounts.create).not.toHaveBeenCalled();
      expect(
        stripeClient.accounts.createExternalAccount,
      ).not.toHaveBeenCalled();
    },
  );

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

  it('sem os instantâneos ligados, a carteira só conta (e só faz) o levantamento normal', async () => {
    config.INSTANT_PAYOUTS_ENABLED = 'false';
    activeWallet({
      stripeAvailable: 0,
      instantGross: 380,
      sales: [sale('done', OrderStatus.COMPLETED, 380, 20)],
      releasesOn: [1_761_350_400],
    });

    await expect(service.getWallet('seller_1')).resolves.toMatchObject({
      available_cents: 0,
      instant_available_cents: 0,
      clearing_cents: 380,
    });
    await expect(
      service.createPayout('seller_1', {
        amount_cents: 380,
        request_id: REQUEST_ID,
        method: 'instant',
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'instant_payouts_unavailable' },
    });
    expect(stripeClient.payouts.create).not.toHaveBeenCalled();
  });

  it('diz que o instantâneo ainda não está disponível quando o Stripe não o deixa à plataforma', async () => {
    activeWallet({
      stripeAvailable: 0,
      instantGross: 380,
      sales: [sale('done', OrderStatus.COMPLETED, 380, 20)],
    });
    stripeClient.payouts.create.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        message:
          'You have exceeded your daily volume limit of €0.00 eur for Instant Payouts across your connected accounts. Please contact us at https://support.stripe.com/contact/email for assistance.',
      }),
    );

    await expect(
      service.createPayout('seller_1', {
        amount_cents: 380,
        request_id: REQUEST_ID,
        method: 'instant',
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'instant_payouts_unavailable' },
    });
  });

  it('lista os levantamentos de um período para o relatório de vendas', async () => {
    autoPagingToArray.mockResolvedValue([
      payout('po_paid', 5_000, 'paid'),
      payout('po_failed', 1_000, 'failed'),
    ]);
    // Outubro de 2026 em Lisboa (a hora de inverno começa a 25)
    const from = new Date('2026-09-30T23:00:00.000Z');
    const to = new Date('2026-11-01T00:00:00.000Z');

    const withdrawals = await service.listWithdrawals('acct_store', from, to);

    expect(stripeClient.payouts.list).toHaveBeenCalledWith(
      {
        created: { gte: from.getTime() / 1000, lt: to.getTime() / 1000 },
        limit: 100,
      },
      { stripeAccount: 'acct_store' },
    );
    expect(withdrawals).toMatchObject([
      {
        kind: 'withdrawal',
        id: 'po_paid',
        amount_cents: 5_000,
        status: 'paid',
      },
      { kind: 'withdrawal', id: 'po_failed', status: 'failed' },
    ]);
  });
});
