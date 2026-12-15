import { createHash } from 'crypto';

import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import Stripe from 'stripe';

import { errorBody } from '../common/http-error';
import {
  isForeignLocality,
  isPersonalNif,
  isSepaIban,
  isValidIban,
  isValidNif,
} from '../common/validators';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import {
  type TermsConsent,
  type WalletRequirement,
  acceptsOnlinePayments,
  individualIdentity,
  retrieveStoreAccount,
  termsAttestation,
} from './connect-account';
import { assertValidDocument } from './document-check';
import { ActivateWalletDto, BankAccountDto } from './dto/connect';
import { CreatePayoutDto, type PayoutMethod } from './dto/payout';
import { platformFeePercent } from './platform-fee';
import { WalletStatusService } from './wallet-status.service';

const CURRENCY = 'eur';
const MOVEMENTS_LIMIT = 50;
// Mínimo do Stripe para um levantamento instantâneo em euros
const MIN_INSTANT_PAYOUT_CENTS = 40;
const PAYOUT_LOCK_TIMEOUT_MS = 30_000;

// Levantamentos que tiram dinheiro do saldo (os falhados e cancelados voltam)
const WITHDRAWN_STATUSES = new Set(['pending', 'in_transit', 'paid']);
// Idade mínima para receber pagamentos (o Stripe recusa menores)
const MIN_SELLER_AGE = 18;

/**
 * Os documentos que o vendedor envia, e onde ficam na conta do Stripe:
 * - identity: o documento de identificação (Cartão de Cidadão ou passaporte);
 * - address: o comprovativo de morada (o documento "secundário" da pessoa).
 */
export type SellerDocument = 'identity' | 'address';

const DOCUMENT_SLOT = {
  identity: 'primary_verification',
  address: 'secondary_verification',
} as const;

const DOCUMENT_SIDES = {
  identity: {
    front: 'frente do documento',
    back: 'parte de trás do documento',
  },
  address: {
    front: 'primeira página do comprovativo',
    back: 'segunda página do comprovativo',
  },
} as const;

// Configuração da plataforma que falta no Dashboard do Stripe: repetir não
// adianta, por isso o log diz o que corrigir
const PLATFORM_SETUP: Record<string, string> = {
  account_create_activation_required:
    'concluir a ativação do Connect no Dashboard do Stripe (Connect → Continue setup)',
  account_creation_requirement_collection_unacknowledged:
    'aceitar a responsabilidade pela recolha dos dados dos vendedores (Settings → Connect → Platform profile)',
  account_creation_liability_unacknowledged:
    'aceitar a responsabilidade pelas perdas das contas ligadas (Settings → Connect → Platform profile)',
};

type SaleStatus = 'pending' | 'available' | 'refunded';

/** Uma venda online da loja, como a carteira a mostra (em cêntimos). */
type Sale = {
  id: string;
  order_id: string;
  created_at: string;
  gross_cents: number;
  commission_cents: number;
  net_cents: number;
  status: SaleStatus;
};

// Estados de pagamento que contam como venda (reembolsadas incluídas)
const SALE_PAYMENT_STATUSES = [
  PaymentStatus.SUCCEEDED,
  PaymentStatus.REFUND_PENDING,
  PaymentStatus.REFUNDED,
];

/**
 * Carteira Coentros da loja. O dinheiro fica numa conta Stripe Connect da loja
 * (Accounts v2, ver connect-account.ts), mas o vendedor só vê a carteira:
 * - em cada venda online, a plataforma retém a comissão e os portes (ver
 *   PaymentsService.ensureIntent) e o resto vai para a conta da loja;
 * - a venda fica "a receber" enquanto o pedido está em curso e passa a
 *   disponível quando é concluído (o cliente confirmou ou passou o prazo);
 * - só se levanta o que está concluído E já foi libertado pelo Stripe, por
 *   isso o saldo disponível é sempre dinheiro que existe;
 * - os levantamentos são transferências bancárias (IBAN) feitas pelo Stripe.
 */
@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly stripeService: StripeService,
    private readonly configService: ConfigService,
    private readonly walletStatusService: WalletStatusService,
  ) {}

  private get stripe() {
    return this.stripeService.getClient();
  }

  // ============================================
  // ATIVAÇÃO
  // ============================================

  async getAccount(userId: string) {
    const store = await this.findOwnedStore(userId);
    const feePercent = platformFeePercent(this.configService);
    if (!store.stripe_account_id) {
      return {
        connected: false,
        transfers_enabled: false,
        payouts_enabled: false,
        requirements_due: 0,
        missing: ['personal_details', 'bank_account'] as WalletRequirement[],
        urgent: true,
        problem: null,
        managed_by_stripe: false,
        documents_sent: { identity: false, address: false },
        platform_fee_percent: feePercent,
      };
    }

    const [account, documentsSent] = await Promise.all([
      retrieveStoreAccount(this.stripe, store.stripe_account_id),
      this.walletStatusService.documentsSent(store.id),
    ]);
    // O vendedor abriu a carteira: o estado guardado fica igual ao do Stripe
    // (se mudou e o webhook ainda não chegou, o aviso sai já)
    await this.walletStatusService
      .apply(store, account, 'seller', userId)
      .catch((error: unknown) =>
        this.logger.warn(
          `Estado da carteira da loja ${store.id} por guardar: ${(error as Error).message}`,
        ),
      );
    return {
      connected: true,
      transfers_enabled: account.transfersEnabled,
      payouts_enabled: account.payoutsEnabled,
      // 0 com a carteira por ativar: os dados estão em verificação no Stripe
      requirements_due: account.missing.length,
      // O que falta (ex.: "identity_document" → pedir a foto do documento)
      missing: account.missing,
      // false: só fará falta a partir de um certo volume de vendas
      urgent: account.urgent,
      problem: account.problem,
      // Conta Express antiga: o IBAN não se muda na Coentros
      managed_by_stripe: account.managedByStripe,
      // Os documentos pedem-se logo na ativação (mesmo antes de o Stripe os
      // pedir), para os pagamentos não pararem quando ele os pedir
      documents_sent: documentsSent,
      platform_fee_percent: feePercent,
    };
  }

  /**
   * Se os clientes podem pagar online nesta loja (o checkout só mostra o
   * MB WAY, e o envio, quando a carteira da loja está ativa).
   */
  async storeAcceptsOnlinePayments(storeId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId },
      select: { stripe_account_id: true },
    });
    if (!store) {
      throw new NotFoundException('Loja não encontrada');
    }
    if (!store.stripe_account_id) {
      return { online_payments: false };
    }

    const account = await retrieveStoreAccount(
      this.stripe,
      store.stripe_account_id,
    );
    return { online_payments: acceptsOnlinePayments(account) };
  }

  /**
   * Ativa (ou completa) a carteira com o que o vendedor preencheu na Coentros:
   * cria a conta da loja no Stripe (ou atualiza-a) e põe o IBAN para os
   * levantamentos. O vendedor nunca sai da Coentros nem cria conta no Stripe.
   */
  async activateWallet(
    userId: string,
    data: ActivateWalletDto,
    consent: TermsConsent,
  ) {
    const store = await this.findOwnedStoreWithOwner(userId);
    this.assertValidIban(data.iban);
    if (!isValidNif(data.nif)) {
      throw new BadRequestException(
        errorBody('invalid_nif', 'O NIF não é válido. Confirme os 9 dígitos.'),
      );
    }
    if (!isPersonalNif(data.nif)) {
      throw new BadRequestException(
        errorBody(
          'nif_not_personal',
          'Use o seu NIF pessoal (começa por 1, 2, 3 ou 45): a carteira é em nome individual, não de uma empresa.',
        ),
      );
    }
    if (isForeignLocality(data.city)) {
      throw new BadRequestException(
        errorBody(
          'address_outside_portugal',
          'A carteira só pode ser ativada por quem vive em Portugal. Indique a sua morada de residência em Portugal.',
        ),
      );
    }
    if (ageOn(data.date_of_birth, new Date()) < MIN_SELLER_AGE) {
      throw new BadRequestException(
        errorBody(
          'seller_under_age',
          'É preciso ter pelo menos 18 anos para receber pagamentos.',
        ),
      );
    }

    const individual = individualIdentity(data, store.owner.email);
    const attestations = termsAttestation(consent);

    const accountId = await this.callStripe(store.id, async () => {
      const existing =
        store.stripe_account_id &&
        (await this.reusableAccount(store.id, store.stripe_account_id));
      const id = existing
        ? await this.stripe.v2.core.accounts
            .update(existing, { identity: { individual, attestations } })
            .then((account) => account.id)
        : await this.createStoreAccount(store, { individual, attestations });

      await this.replaceBankAccount(
        id,
        data.iban,
        `${data.given_name} ${data.surname}`,
      );
      return id;
    });

    // Fica registado de onde se aceitaram os termos (o mesmo que vai para o Stripe)
    await this.walletStatusService.record({
      storeId: store.id,
      actor: 'seller',
      actorId: userId,
      action: 'wallet_activated',
      details: {
        stripe_account_id: accountId,
        iban_last4: data.iban.replace(/\s/g, '').slice(-4),
        terms_accepted: true,
        user_agent: consent.userAgent ?? null,
      },
      ip: consent.ip || null,
    });

    return this.getAccount(userId);
  }

  /** Muda a conta bancária dos levantamentos (só o IBAN, sem sair da Coentros). */
  async updateBankAccount(userId: string, data: BankAccountDto) {
    const store = await this.findOwnedStoreWithOwner(userId);
    const accountId = store.stripe_account_id;
    if (!accountId) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_required',
          'Ative a carteira para receber pagamentos e levantar o saldo.',
        ),
      );
    }
    this.assertValidIban(data.iban);

    const account = await retrieveStoreAccount(this.stripe, accountId);
    if (account.managedByStripe) {
      throw new ConflictException(
        errorBody(
          'wallet_managed_by_stripe',
          'A conta bancária desta loja ainda não pode ser mudada na Coentros. Contacte o suporte.',
        ),
      );
    }

    const holder = [store.owner.first_name, store.owner.last_name]
      .filter(Boolean)
      .join(' ');
    await this.callStripe(store.id, () =>
      this.replaceBankAccount(accountId, data.iban, holder),
    );
    const last4 = data.iban.replace(/\s/g, '').slice(-4);
    await this.walletStatusService.record({
      storeId: store.id,
      actor: 'seller',
      actorId: userId,
      action: 'bank_account_changed',
      details: { iban_last4: last4 },
    });
    await this.walletStatusService.notifyBankAccountChanged({
      to: store.owner.email,
      recipientName: store.owner.first_name,
      storeId: store.id,
      storeName: store.name,
      last4,
    });

    const bank = await this.bankAccount(accountId);
    return {
      bank_account: bank && {
        bank_name: bank.bank_name,
        last4: bank.last4,
        instant: bank.instant,
      },
    };
  }

  /**
   * Documento do vendedor, só quando o Stripe o pede: o de identificação
   * (frente e, se tiver, verso) ou o comprovativo de morada (uma ou duas
   * páginas). Os ficheiros são verificados aqui (o Stripe ia recusar os maus)
   * e vão direto para o Stripe: a Coentros não os guarda.
   */
  async uploadDocument(
    userId: string,
    document: SellerDocument,
    front: Express.Multer.File,
    back?: Express.Multer.File,
  ) {
    const store = await this.findOwnedStore(userId);
    const accountId = store.stripe_account_id;
    if (!accountId) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_required',
          'Ative a carteira para receber pagamentos e levantar o saldo.',
        ),
      );
    }

    const sides = DOCUMENT_SIDES[document];
    const kinds = {
      front: assertValidDocument(front, sides.front).kind,
      back: back ? assertValidDocument(back, sides.back).kind : null,
    };

    const files = await this.callStripe(store.id, async () => {
      // Enviado em nome da conta da loja, que é de quem é o documento
      const upload = (file: Express.Multer.File) =>
        this.stripe.files.create(
          {
            purpose: 'identity_document',
            file: {
              data: file.buffer,
              name: file.originalname,
              type: 'application/octet-stream',
            },
          },
          { stripeAccount: accountId },
        );
      const [frontFile, backFile] = await Promise.all([
        upload(front),
        back ? upload(back) : undefined,
      ]);

      await this.stripe.v2.core.accounts.update(accountId, {
        identity: {
          individual: {
            documents: {
              [DOCUMENT_SLOT[document]]: {
                type: 'front_back',
                front_back: { front: frontFile.id, back: backFile?.id },
              },
            },
          },
        },
      });
      return { front: frontFile.id, back: backFile?.id ?? null };
    });

    await this.walletStatusService.record({
      storeId: store.id,
      actor: 'seller',
      actorId: userId,
      action:
        document === 'identity'
          ? 'identity_document_sent'
          : 'address_document_sent',
      // Só as referências no Stripe e o tipo de ficheiro, nunca o documento
      details: { files, kinds },
    });
    // getAccount guarda o novo estado (ex.: "em verificação")
    return this.getAccount(userId);
  }

  // ============================================
  // CARTEIRA
  // ============================================

  async getWallet(userId: string) {
    const { accountId } = await this.requirePayoutAccount(userId);
    const wallet = await this.loadWallet(accountId);

    const movements = this.movements(wallet.sales, wallet.payouts).slice(
      0,
      MOVEMENTS_LIMIT,
    );

    const instantEnabled = this.instantPayoutsEnabled();
    return {
      // Levantamento normal (grátis)
      available_cents: wallet.available,
      // Levantamento instantâneo (inclui o que está em liquidação); 0 enquanto
      // o Stripe não deixar a plataforma fazê-los
      instant_available_cents: instantEnabled ? wallet.instant : 0,
      // Parte que fica para a taxa do instantâneo (0 sem taxa definida)
      instant_fee_rate: instantEnabled ? wallet.instantFeeRate : 0,
      clearing_cents: wallet.clearing,
      clearing_available_on: wallet.clearingAvailableOn,
      pending_cents: wallet.pending,
      pending_orders: wallet.pendingOrders,
      platform_fee_percent: platformFeePercent(this.configService),
      bank_account: wallet.bank && {
        bank_name: wallet.bank.bank_name,
        last4: wallet.bank.last4,
        instant: wallet.bank.instant,
      },
      movements,
    };
  }

  /**
   * Levantamentos da conta da loja feitos no período (`to` não entra), do
   * mais recente para o mais antigo. Para o relatório de vendas.
   */
  async listWithdrawals(accountId: string, from: Date, to: Date) {
    const payouts = await this.stripe.payouts
      .list(
        {
          created: { gte: unixSeconds(from), lt: unixSeconds(to) },
          limit: 100,
        },
        { stripeAccount: accountId },
      )
      .autoPagingToArray({ limit: 10_000 });
    return payouts.map((payout) => ({
      kind: 'withdrawal' as const,
      ...this.toWithdrawal(payout),
    }));
  }

  /**
   * Levanta parte do saldo disponível para a conta bancária da loja.
   * `request_id` torna o pedido idempotente: repetir devolve o mesmo levantamento.
   */
  async createPayout(userId: string, data: CreatePayoutDto) {
    const { store, accountId } = await this.requirePayoutAccount(userId);

    const withdrawal = await this.prismaService.$transaction(
      async (tx) => {
        // Um levantamento de cada vez por loja: dois pedidos em paralelo não
        // podem gastar o mesmo saldo
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${store.id}))`;

        const wallet = await this.loadWallet(accountId);

        // Já feito (ex.: a resposta perdeu-se na rede e a app repetiu)
        const repeated = wallet.payouts.find(
          (payout) => payout.metadata?.request_id === data.request_id,
        );
        if (repeated) {
          return this.toWithdrawal(repeated);
        }

        const method = data.method ?? 'standard';
        const instant = method === 'instant';
        if (instant && !this.instantPayoutsEnabled()) {
          throw new ConflictException(
            errorBody(
              'instant_payouts_unavailable',
              'Os levantamentos instantâneos ainda não estão disponíveis. Use o levantamento normal.',
            ),
          );
        }
        if (instant && !wallet.bank?.instant) {
          throw new ConflictException(
            errorBody(
              'instant_unavailable',
              'A conta bancária não aceita levantamentos instantâneos.',
            ),
          );
        }
        if (instant && data.amount_cents < MIN_INSTANT_PAYOUT_CENTS) {
          throw new ConflictException(
            errorBody(
              'instant_minimum',
              'O levantamento instantâneo tem de ser de pelo menos 0,40 €.',
            ),
          );
        }
        if (data.amount_cents > (instant ? wallet.instant : wallet.available)) {
          throw new ConflictException(
            errorBody(
              'insufficient_available_balance',
              'O valor excede o saldo disponível para levantamento.',
            ),
          );
        }

        return this.toWithdrawal(
          await this.sendPayout(accountId, store.id, data, {
            method,
            destination: instant ? wallet.bank?.id : undefined,
          }),
        );
      },
      { timeout: PAYOUT_LOCK_TIMEOUT_MS },
    );

    await this.walletStatusService.record({
      storeId: store.id,
      actor: 'seller',
      actorId: userId,
      action: 'payout_requested',
      details: {
        payout_id: withdrawal.id,
        amount_cents: withdrawal.amount_cents,
        method: withdrawal.method,
        request_id: data.request_id,
      },
    });
    return withdrawal;
  }

  // ============================================
  // AUXILIARES
  // ============================================

  /** Vendas e levantamentos da loja, e os saldos que daí resultam. */
  private async loadWallet(accountId: string) {
    const [sales, payouts, balance, transactions, bank] = await Promise.all([
      this.findSales(accountId),
      this.stripe.payouts
        .list({ limit: 100 }, { stripeAccount: accountId })
        .autoPagingToArray({ limit: 10_000 }),
      // net_available: o que se pode levantar já, para cada conta bancária
      // elegível, descontada a taxa que a plataforma definir no Stripe
      this.stripe.balance.retrieve(
        { expand: ['instant_available.net_available'] },
        { stripeAccount: accountId },
      ),
      // Para saber quando o Stripe liberta o que está em liquidação
      this.stripe.balanceTransactions.list(
        { limit: 100 },
        { stripeAccount: accountId },
      ),
      this.bankAccount(accountId),
    ]);

    const netOf = (status: SaleStatus) =>
      sales
        .filter((sale) => sale.status === status)
        .reduce((sum, sale) => sum + sale.net_cents, 0);
    const withdrawn = payouts
      .filter((payout) => WITHDRAWN_STATUSES.has(payout.status))
      .reduce((sum, payout) => sum + payout.amount, 0);
    const stripeAvailable = Math.max(
      0,
      balance.available.find((row) => row.currency === CURRENCY)?.amount ?? 0,
    );

    // Vendas concluídas ainda por levantar; parte pode estar à espera de o
    // Stripe a libertar (alguns dias depois do pagamento)
    const settled = Math.max(0, netOf('available') - withdrawn);
    const available = Math.min(stripeAvailable, settled);

    // Levantamento instantâneo: pode usar também o que está em liquidação
    // (pagamentos com cartão e MB WAY), se a conta bancária o aceitar. Com
    // taxa, o Stripe dá o valor líquido; a parte das vendas concluídas
    // limita na mesma proporção.
    const instantRow = balance.instant_available?.find(
      (row) => row.currency === CURRENCY,
    );
    const instantGross = instantRow?.amount ?? 0;
    const instantNet = bank?.instant
      ? (instantRow?.net_available?.find((row) => row.destination === bank.id)
          ?.amount ?? 0)
      : 0;
    const instant =
      instantGross > 0
        ? Math.min(
            instantNet,
            Math.floor((settled * instantNet) / instantGross),
          )
        : 0;

    const clearing = settled - available;
    const releases = transactions.data
      .filter((row) => row.status === 'pending' && row.amount > 0)
      .map((row) => row.available_on);

    return {
      sales,
      payouts,
      bank,
      available,
      instant,
      instantFeeRate:
        instantGross > 0
          ? Math.round((1 - instantNet / instantGross) * 10_000) / 10_000
          : 0,
      clearing,
      // Primeiro dia em que o Stripe liberta parte do que está em liquidação
      clearingAvailableOn:
        clearing > 0 && releases.length > 0
          ? new Date(Math.min(...releases) * 1000).toISOString()
          : null,
      pending: netOf('pending'),
      pendingOrders: sales.filter((sale) => sale.status === 'pending').length,
    };
  }

  /** Vendas online da loja, da mais recente para a mais antiga. */
  private async findSales(accountId: string): Promise<Sale[]> {
    const payments = await this.prismaService.payment.findMany({
      where: {
        destination_account: accountId,
        status: { in: SALE_PAYMENT_STATUSES },
      },
      select: {
        id: true,
        status: true,
        platform_fee: true,
        seller_amount: true,
        stripe_payment_intent_id: true,
        created_at: true,
        order: {
          select: {
            id: true,
            status: true,
            paid_at: true,
            payment_reference: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    // Só conta o pagamento que ficou no pedido: os que chegaram depois de o
    // pedido expirar foram devolvidos ao cliente
    return payments
      .filter(
        (payment) =>
          payment.order.payment_reference === payment.stripe_payment_intent_id,
      )
      .map((payment) => ({
        id: payment.id,
        order_id: payment.order.id,
        created_at: (payment.order.paid_at ?? payment.created_at).toISOString(),
        gross_cents: payment.seller_amount + payment.platform_fee,
        commission_cents: payment.platform_fee,
        net_cents: payment.seller_amount,
        status: saleStatus(payment.status, payment.order.status),
      }));
  }

  /** Vendas e levantamentos numa só lista, do mais recente para o mais antigo. */
  private movements(sales: Sale[], payouts: Stripe.Payout[]) {
    return [
      ...sales.map((sale) => ({ kind: 'sale' as const, ...sale })),
      ...payouts.map((payout) => ({
        kind: 'withdrawal' as const,
        ...this.toWithdrawal(payout),
      })),
    ].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  private async sendPayout(
    accountId: string,
    storeId: string,
    data: CreatePayoutDto,
    { method, destination }: { method: PayoutMethod; destination?: string },
  ) {
    try {
      return await this.stripe.payouts.create(
        {
          amount: data.amount_cents,
          currency: CURRENCY,
          method,
          destination,
          metadata: { request_id: data.request_id, store_id: storeId },
        },
        {
          stripeAccount: accountId,
          idempotencyKey: `store-payout-${accountId}-${data.request_id}`,
        },
      );
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) {
        throw error;
      }

      this.logger.warn(
        `Levantamento recusado pelo Stripe (${accountId}, ${error.code ?? '-'}): ${error.message}`,
      );

      // A plataforma ainda não tem Instant Payouts (limite diário do Stripe,
      // ex.: €0.00): não é a conta da loja, por isso não se pede para a confirmar
      if (
        method === 'instant' &&
        (error.code?.startsWith('instant_payouts') ||
          /instant payouts/i.test(error.message))
      ) {
        throw new ConflictException(
          errorBody(
            'instant_payouts_unavailable',
            'Os levantamentos instantâneos ainda não estão disponíveis. Use o levantamento normal.',
          ),
        );
      }

      throw new ConflictException(
        error.code === 'balance_insufficient'
          ? errorBody(
              'insufficient_available_balance',
              'O valor excede o saldo disponível para levantamento.',
            )
          : errorBody(
              'payout_failed',
              'O levantamento não foi aceite. Confirme a conta bancária e tente outra vez.',
            ),
      );
    }
  }

  private toWithdrawal(payout: Stripe.Payout) {
    return {
      id: payout.id,
      amount_cents: payout.amount,
      method: payout.method === 'instant' ? 'instant' : 'standard',
      status: payout.status,
      arrival_date: new Date(payout.arrival_date * 1000).toISOString(),
      created_at: new Date(payout.created * 1000).toISOString(),
      // Referência da transferência no banco, quando o Stripe a tem
      reference: payout.trace_id?.value ?? null,
    };
  }

  /**
   * Conta da loja: Accounts v2, só para receber transferências e levantar.
   * Sem painel Stripe: os dados vêm do formulário da Coentros.
   */
  private async createStoreAccount(
    store: {
      id: string;
      name: string;
      description: string | null;
      category: string | null;
      updated_at: Date;
      owner: { email: string };
    },
    identity: {
      individual: ReturnType<typeof individualIdentity>;
      attestations: ReturnType<typeof termsAttestation>;
    },
  ) {
    const params: Stripe.V2.Core.AccountCreateParams = {
      contact_email: store.owner.email,
      display_name: store.name,
      dashboard: 'none',
      identity: {
        country: 'PT',
        entity_type: 'individual',
        individual: identity.individual,
        attestations: identity.attestations,
      },
      defaults: {
        currency: 'eur',
        locales: ['pt-PT'],
        profile: {
          doing_business_as: store.name,
          product_description:
            store.description?.trim() ||
            `Venda de ${store.category?.toLowerCase() ?? 'produtos'} na Coentros`,
          business_url: this.publicStoreUrl(store.id),
        },
        // Destination charges: o Stripe cobra as taxas à plataforma, e é a
        // plataforma que responde por saldos negativos (reembolsos, disputas)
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
      metadata: { store_id: store.id },
    };

    // Dois cliques seguidos (os mesmos dados) dão a mesma conta; com dados
    // corrigidos, ou depois de a conta ser desligada da loja (muda o
    // updated_at), é um pedido novo
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          ...params,
          identity: { ...params.identity, attestations: undefined },
        }),
      )
      .digest('hex')
      .slice(0, 16);
    const account = await this.stripe.v2.core.accounts.create(params, {
      idempotencyKey: `connect-account-v2-${store.id}-${store.updated_at.getTime()}-${fingerprint}`,
    });

    await this.prismaService.store.update({
      where: { id: store.id },
      data: { stripe_account_id: account.id },
    });

    // Volta a ser garantido antes de cada consulta da carteira
    await this.ensureManualPayouts(account.id).catch((error: unknown) =>
      this.logger.warn(
        `Levantamentos manuais por configurar em ${account.id}: ${(error as Error).message}`,
      ),
    );

    return account.id;
  }

  /**
   * O saldo fica no Stripe até a loja pedir o levantamento na carteira (com
   * levantamentos automáticos, o Stripe transferia-o sozinho).
   */
  private async ensureManualPayouts(accountId: string) {
    const settings = await this.stripe.balanceSettings.retrieve(
      {},
      { stripeAccount: accountId },
    );
    if (settings.payments?.payouts?.schedule?.interval === 'manual') {
      return;
    }
    await this.stripe.balanceSettings.update(
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      { stripeAccount: accountId },
    );
  }

  /** A conta bancária para onde vão os levantamentos (a predefinida em euros). */
  private async bankAccount(accountId: string) {
    const accounts = await this.stripe.accounts.listExternalAccounts(
      accountId,
      { object: 'bank_account', limit: 10 },
    );
    const banks = accounts.data.filter(
      (item): item is Stripe.BankAccount => item.object === 'bank_account',
    );
    const bank = banks.find((item) => item.default_for_currency) ?? banks.at(0);
    return bank
      ? {
          id: bank.id,
          bank_name: bank.bank_name,
          last4: bank.last4,
          instant: bank.available_payout_methods?.includes('instant') ?? false,
        }
      : null;
  }

  /**
   * A conta que a loja já tem serve para o formulário da Coentros? As contas
   * Express antigas não: nelas é o Stripe que pede os dados (e os termos). Se
   * nunca chegou a funcionar nem tem dinheiro, troca-se por uma nova (null);
   * se já recebe vendas, não se mexe.
   */
  private async reusableAccount(storeId: string, accountId: string) {
    const account = await retrieveStoreAccount(this.stripe, accountId);
    if (!account.managedByStripe) {
      return accountId;
    }

    const balance = await this.stripe.balance.retrieve(
      {},
      { stripeAccount: accountId },
    );
    const money = [...balance.available, ...balance.pending].some(
      (row) => row.amount !== 0,
    );
    if (account.transfersEnabled || money) {
      throw new ConflictException(
        errorBody(
          'wallet_managed_by_stripe',
          'Os dados desta carteira ainda não podem ser mudados na Coentros. Contacte o suporte.',
        ),
      );
    }

    this.logger.warn(
      `Loja ${storeId}: a conta Express ${accountId} nunca ficou ativa; vai ser trocada por uma conta sem painel Stripe.`,
    );
    return null;
  }

  /** Põe este IBAN como conta dos levantamentos e tira os anteriores. */
  private async replaceBankAccount(
    accountId: string,
    iban: string,
    holderName: string,
  ) {
    let bank: Stripe.BankAccount | Stripe.Card;
    try {
      bank = await this.stripe.accounts.createExternalAccount(accountId, {
        external_account: {
          object: 'bank_account',
          country: iban.slice(0, 2),
          currency: CURRENCY,
          account_number: iban,
          account_holder_name: holderName,
          account_holder_type: 'individual',
        },
        default_for_currency: true,
      });
    } catch (error) {
      // Já é este o IBAN da loja (ex.: formulário enviado outra vez)
      if (this.stripeCode(error) === 'bank_account_exists') {
        return;
      }
      throw error;
    }

    const banks = await this.stripe.accounts.listExternalAccounts(accountId, {
      object: 'bank_account',
      limit: 10,
    });
    for (const old of banks.data.filter((item) => item.id !== bank.id)) {
      await this.stripe.accounts.deleteExternalAccount(accountId, old.id);
    }
  }

  private assertValidIban(iban: string) {
    if (!isValidIban(iban)) {
      throw new BadRequestException(
        errorBody(
          'invalid_iban',
          'O IBAN não é válido. Confirme os números (ex.: PT50 0002 0123 1234 5678 9015 4).',
        ),
      );
    }
    if (!isSepaIban(iban)) {
      throw new BadRequestException(
        errorBody(
          'iban_country_unsupported',
          'O IBAN tem de ser de um banco europeu da zona SEPA (ex.: Portugal). Contas de bancos de fora da Europa não recebem os levantamentos.',
        ),
      );
    }
  }

  /**
   * Erros do Stripe nas ações do vendedor (ativar, IBAN, documento), em
   * mensagens que ele percebe. O que é configuração da plataforma vai para o
   * log com o que corrigir.
   */
  private async callStripe<T>(storeId: string, action: () => Promise<T>) {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeError)) {
        throw error;
      }

      const platformProblem = PLATFORM_SETUP[error.code ?? ''];
      if (platformProblem) {
        this.logger.error(
          `A plataforma ainda não pode ativar carteiras (loja ${storeId}, pedido ${error.requestId}): ${platformProblem}.`,
        );
        throw new ServiceUnavailableException(
          errorBody(
            'wallet_platform_not_ready',
            'A ativação de carteiras ainda não está disponível na Coentros. Contacte o suporte.',
          ),
        );
      }

      // Dados que o Stripe não aceitou (IBAN de outro país, morada…)
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        this.logger.warn(
          `Dados da carteira recusados pelo Stripe (loja ${storeId}, ${error.code ?? '-'}): ${error.message}`,
        );
        throw new BadRequestException(
          errorBody(
            'wallet_details_rejected',
            /account_number|iban|bank_account/i.test(
              `${error.param ?? ''} ${error.code ?? ''}`,
            )
              ? 'O banco não aceitou este IBAN. Confirme-o ou use outra conta.'
              : 'Alguns dados não foram aceites. Confirme-os e tente outra vez.',
          ),
        );
      }

      this.logger.error(
        `Não foi possível guardar os dados da carteira da loja ${storeId}: ${error.message}`,
      );
      throw new BadGatewayException(
        errorBody(
          'wallet_activation_failed',
          'Não foi possível guardar os dados agora. Tente novamente daqui a pouco.',
        ),
      );
    }
  }

  /**
   * Levantamentos instantâneos das lojas. O Stripe começa as plataformas com
   * um limite diário de €0 e só o suporte o aumenta: até lá, a carteira só
   * oferece (e só conta) o levantamento normal.
   */
  private instantPayoutsEnabled() {
    return this.configService.get<string>('INSTANT_PAYOUTS_ENABLED') === 'true';
  }

  private stripeCode(error: unknown) {
    return error instanceof Stripe.errors.StripeError ? error.code : undefined;
  }

  private async findOwnedStoreWithOwner(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      include: {
        owner: { select: { email: true, first_name: true, last_name: true } },
      },
    });
    // Procurada pelo dono: tem sempre dono (o null é só das lojas encerradas)
    if (!store || !store.owner) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    return { ...store, owner: store.owner };
  }

  private async findOwnedStore(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    return store;
  }

  private async requirePayoutAccount(userId: string) {
    const store = await this.findOwnedStore(userId);
    if (!store.stripe_account_id) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_required',
          'Ative a carteira para receber pagamentos e levantar o saldo.',
        ),
      );
    }

    const account = await retrieveStoreAccount(
      this.stripe,
      store.stripe_account_id,
    );
    if (!account.payoutsEnabled) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_incomplete',
          'Conclua a verificação da loja antes de levantar dinheiro.',
        ),
      );
    }

    await this.ensureManualPayouts(account.id);

    return { store, accountId: account.id };
  }

  private frontendUrl() {
    return (
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000'
    );
  }

  /** Página da loja na Coentros; o Stripe não aceita endereços locais. */
  private publicStoreUrl(storeId: string) {
    const url = new URL(`/dashboard/stores/${storeId}`, this.frontendUrl());
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    return url.protocol === 'https:' && !local ? url.toString() : undefined;
  }
}

/** Idade feita na data `on`, a partir de "AAAA-MM-DD". */
function ageOn(dateOfBirth: string, on: Date) {
  const [year, month, day] = dateOfBirth.split('-').map(Number);
  const birthdayPassed =
    on.getMonth() + 1 > month ||
    (on.getMonth() + 1 === month && on.getDate() >= day);
  return on.getFullYear() - year - (birthdayPassed ? 0 : 1);
}

const unixSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

function saleStatus(payment: PaymentStatus, order: OrderStatus): SaleStatus {
  if (payment !== PaymentStatus.SUCCEEDED || order === OrderStatus.CANCELLED) {
    return 'refunded';
  }
  return order === OrderStatus.COMPLETED ? 'available' : 'pending';
}
