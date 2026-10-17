import {
  BadGatewayException,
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
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import { acceptsOnlinePayments, retrieveStoreAccount } from './connect-account';
import { CreatePayoutDto, type PayoutMethod } from './dto/payout';
import { platformFeePercent } from './platform-fee';

const CURRENCY = 'eur';
const MOVEMENTS_LIMIT = 50;
// Mínimo do Stripe para um levantamento instantâneo em euros
const MIN_INSTANT_PAYOUT_CENTS = 40;
const PAYOUT_LOCK_TIMEOUT_MS = 30_000;

// Levantamentos que tiram dinheiro do saldo (os falhados e cancelados voltam)
const WITHDRAWN_STATUSES = new Set(['pending', 'in_transit', 'paid']);

type SaleStatus = 'pending' | 'available' | 'refunded';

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
        platform_fee_percent: feePercent,
      };
    }

    const account = await retrieveStoreAccount(
      this.stripe,
      store.stripe_account_id,
    );
    return {
      connected: true,
      transfers_enabled: account.transfersEnabled,
      payouts_enabled: account.payoutsEnabled,
      // 0 com a carteira por ativar: os dados estão em verificação no Stripe
      requirements_due: account.requirementsDue,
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

  /** Verificação da loja e da conta bancária, nas páginas seguras do Stripe. */
  async createOnboardingLink(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      include: {
        owner: { select: { email: true, first_name: true, last_name: true } },
      },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }

    try {
      const accountId =
        store.stripe_account_id ?? (await this.createStoreAccount(store));
      const base = `${this.frontendUrl()}/dashboard/store-profile/dashboard?tab=wallet`;
      // Link v1 de propósito: aceita contas v2, e o link v2 é recusado em
      // modo de teste para contas "recipient" (o Stripe junta-lhes `payouts`)
      const link = await this.stripe.accountLinks.create({
        account: accountId,
        type: 'account_onboarding',
        refresh_url: `${base}&connect=refresh`,
        return_url: `${base}&connect=return`,
        // Só o que é obrigatório agora; o resto o Stripe pede se for preciso
        collection_options: {
          fields: 'currently_due',
          future_requirements: 'omit',
        },
      });
      return { url: link.url };
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeError)) {
        throw error;
      }

      // Problemas de configuração da plataforma, não da loja: repetir não
      // adianta, por isso o log diz o que corrigir
      const platformProblem =
        error.code === 'account_create_activation_required'
          ? 'concluir a ativação do Connect no Dashboard do Stripe (Connect → Continue setup)'
          : // Em live, o Stripe só redireciona para HTTPS (e não para localhost)
            /redirected via HTTPS/i.test(error.message)
            ? `em live o FRONTEND_URL tem de ser https (agora: ${this.frontendUrl()})`
            : null;

      if (platformProblem) {
        this.logger.error(
          `A plataforma ainda não pode ativar carteiras (loja ${store.id}, pedido ${error.requestId}): ${platformProblem}.`,
        );
        throw new ServiceUnavailableException(
          errorBody(
            'wallet_platform_not_ready',
            'A ativação de carteiras ainda não está disponível na Coentros. Contacte o suporte.',
          ),
        );
      }

      this.logger.error(
        `Não foi possível ativar a carteira da loja ${store.id}: ${error.message}`,
      );
      throw new BadGatewayException(
        errorBody(
          'wallet_activation_failed',
          'Não foi possível ativar a carteira agora. Tente novamente daqui a pouco.',
        ),
      );
    }
  }

  /**
   * Painel seguro do Stripe para mudar a conta bancária dos levantamentos
   * (numa conta Express, a plataforma não pode mudá-la pela API).
   */
  async createBankAccountLink(userId: string) {
    const { accountId } = await this.requirePayoutAccount(userId);
    const link = await this.stripe.accounts.createLoginLink(accountId);
    return { url: link.url };
  }

  // ============================================
  // CARTEIRA
  // ============================================

  async getWallet(userId: string) {
    const { accountId } = await this.requirePayoutAccount(userId);
    const wallet = await this.loadWallet(accountId);

    const movements = [
      ...wallet.sales.map((sale) => ({ kind: 'sale' as const, ...sale })),
      ...wallet.payouts.map((payout) => ({
        kind: 'withdrawal' as const,
        ...this.toWithdrawal(payout),
      })),
    ]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, MOVEMENTS_LIMIT);

    return {
      // Levantamento normal (grátis)
      available_cents: wallet.available,
      // Levantamento instantâneo (inclui o que está em liquidação)
      instant_available_cents: wallet.instant,
      // Parte que fica para a taxa do instantâneo (0 sem taxa definida)
      instant_fee_rate: wallet.instantFeeRate,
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
   * Levanta parte do saldo disponível para a conta bancária da loja.
   * `request_id` torna o pedido idempotente: repetir devolve o mesmo levantamento.
   */
  async createPayout(userId: string, data: CreatePayoutDto) {
    const { store, accountId } = await this.requirePayoutAccount(userId);

    return this.prismaService.$transaction(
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
  }

  // ============================================
  // AUXILIARES
  // ============================================

  /** Vendas e levantamentos da loja, e os saldos que daí resultam. */
  private async loadWallet(accountId: string) {
    const [payments, payouts, balance, transactions, bank] = await Promise.all([
      this.prismaService.payment.findMany({
        where: {
          destination_account: accountId,
          status: {
            in: [
              PaymentStatus.SUCCEEDED,
              PaymentStatus.REFUND_PENDING,
              PaymentStatus.REFUNDED,
            ],
          },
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
      }),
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

    // Só conta o pagamento que ficou no pedido: os que chegaram depois de o
    // pedido expirar foram devolvidos ao cliente
    const sales = payments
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
        `Levantamento recusado pelo Stripe (${accountId}): ${error.message}`,
      );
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
    };
  }

  /** Conta da loja: Accounts v2, só para receber transferências e levantar. */
  private async createStoreAccount(store: {
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    updated_at: Date;
    owner: { email: string; first_name: string; last_name: string | null };
  }) {
    const account = await this.stripe.v2.core.accounts.create(
      {
        contact_email: store.owner.email,
        display_name: store.name,
        dashboard: 'express',
        // O que a Coentros já sabe vai preenchido: na ativação, a loja só
        // completa o que falta (morada, conta bancária…)
        identity: {
          country: 'PT',
          entity_type: 'individual',
          individual: {
            given_name: store.owner.first_name,
            surname: store.owner.last_name ?? undefined,
            email: store.owner.email,
          },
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
      },
      // Dois cliques seguidos dão a mesma conta; se a conta for desligada da
      // loja (muda o updated_at), volta a poder criar-se outra
      {
        idempotencyKey: `connect-account-v2-${store.id}-${store.updated_at.getTime()}`,
      },
    );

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

function saleStatus(payment: PaymentStatus, order: OrderStatus): SaleStatus {
  if (payment !== PaymentStatus.SUCCEEDED || order === OrderStatus.CANCELLED) {
    return 'refunded';
  }
  return order === OrderStatus.COMPLETED ? 'available' : 'pending';
}
