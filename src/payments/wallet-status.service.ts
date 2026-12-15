import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, WalletVerification } from '@prisma/client';

import { MailService, type WalletMail } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import {
  type StoreAccount,
  type WalletRequirement,
  retrieveStoreAccount,
  walletStatus,
} from './connect-account';

// Estado da verificação das carteiras (KYC), auditoria e avisos ao vendedor.
//
// O Stripe é que verifica a identidade de quem recebe dinheiro; a Coentros
// guarda uma cópia do estado (para a administração e para saber quando
// mudou) e avisa o vendedor por email. O estado chega de três lados:
// - webhooks dos eventos v2 das contas (o Stripe pediu um documento, aprovou…);
// - o vendedor abriu a carteira ou enviou dados;
// - a administração pediu para sincronizar.
// Tudo é idempotente: o mesmo evento duas vezes não muda nada nem avisa duas vezes.

export type WalletActor = 'seller' | 'stripe' | 'admin';

export type WalletAuditAction =
  | 'wallet_activated'
  | 'bank_account_changed'
  | 'identity_document_sent'
  | 'address_document_sent'
  | 'payout_requested'
  | 'status_changed'
  | 'account_closed'
  | 'admin_viewed'
  | 'admin_synced';

export type WalletAuditEntry = {
  storeId: string;
  actor: WalletActor;
  actorId?: string | null;
  action: WalletAuditAction;
  /** Nunca dados pessoais completos (NIF, IBAN, documentos): só referências. */
  details?: Prisma.InputJsonValue;
  ip?: string | null;
};

/** O que é preciso saber da loja para guardar o estado e avisar o dono. */
type WalletStoreRow = {
  id: string;
  name: string;
  wallet_status: WalletVerification;
  wallet_missing: string[];
  wallet_checked_at: Date | null;
};

const STORE_ROW = {
  id: true,
  name: true,
  wallet_status: true,
  wallet_missing: true,
  wallet_checked_at: true,
} as const;

// Os eventos v2 que mudam o estado de uma conta (todos levam a conta em
// related_object; o estado atual vai-se buscar, nunca se confia no evento)
const ACCOUNT_EVENTS = new Set<string>([
  'v2.core.account.updated',
  'v2.core.account.closed',
  'v2.core.account[requirements].updated',
  'v2.core.account[future_requirements].updated',
  'v2.core.account[identity].updated',
  'v2.core.account[configuration.recipient].updated',
  'v2.core.account[configuration.recipient].capability_status_updated',
]);

// O que falta, como o email o diz ao vendedor ("o Stripe precisa que…")
const REQUIREMENT_TEXT: Record<WalletRequirement, string> = {
  personal_details:
    'confirme os seus dados pessoais (nome, data de nascimento, morada e NIF)',
  bank_account: 'indique a conta bancária (IBAN) onde quer receber',
  identity_document:
    'envie uma foto do documento de identificação (Cartão de Cidadão ou passaporte)',
  address_document:
    'envie um comprovativo de morada com menos de 6 meses (fatura da luz, água, gás ou telecomunicações, ou um extrato bancário)',
  terms: 'aceite os termos do serviço de pagamentos',
  other: 'complete os dados que faltam na carteira',
};

const ADMIN_PAGE_SIZE = 50;
const HISTORY_SIZE = 50;

const sameList = (a: string[], b: string[]) =>
  [...a].sort().join(',') === [...b].sort().join(',');

@Injectable()
export class WalletStatusService {
  private readonly logger = new Logger(WalletStatusService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly stripeService: StripeService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  // ============================================
  // AUDITORIA
  // ============================================

  /**
   * Regista uma ação na carteira. Um registo que falha fica no log mas não
   * impede a ação (o vendedor não perde o que fez por causa disso).
   */
  async record(entry: WalletAuditEntry): Promise<void> {
    try {
      await this.prismaService.walletAuditLog.create({
        data: {
          store_id: entry.storeId,
          actor: entry.actor,
          actor_id: entry.actorId ?? null,
          action: entry.action,
          details: entry.details,
          ip: entry.ip ?? null,
        },
      });
    } catch (error) {
      this.logger.error(
        `Auditoria da carteira por registar (loja ${entry.storeId}, ${entry.action}): ${(error as Error).message}`,
      );
    }
  }

  /** Se a loja já enviou o documento de identificação e o comprovativo de morada. */
  async documentsSent(storeId: string) {
    const sent = await this.prismaService.walletAuditLog.findMany({
      where: {
        store_id: storeId,
        action: { in: ['identity_document_sent', 'address_document_sent'] },
      },
      distinct: ['action'],
      select: { action: true },
    });
    const actions = new Set(sent.map((entry) => entry.action));
    return {
      identity: actions.has('identity_document_sent'),
      address: actions.has('address_document_sent'),
    };
  }

  /** As últimas ações na carteira de uma loja (da mais recente para a mais antiga). */
  history(storeId: string) {
    return this.prismaService.walletAuditLog.findMany({
      where: { store_id: storeId },
      orderBy: { created_at: 'desc' },
      take: HISTORY_SIZE,
      select: {
        id: true,
        actor: true,
        actor_id: true,
        action: true,
        details: true,
        created_at: true,
      },
    });
  }

  // ============================================
  // ESTADO DA VERIFICAÇÃO
  // ============================================

  /** Vai buscar o estado da conta ao Stripe e guarda-o (avisa se mudou). */
  async sync(accountId: string, actor: WalletActor, actorId?: string | null) {
    const store = await this.prismaService.store.findUnique({
      where: { stripe_account_id: accountId },
      select: STORE_ROW,
    });
    // Uma conta que já não é de nenhuma loja (ex.: trocada por outra)
    if (!store) {
      return null;
    }
    const account = await retrieveStoreAccount(
      this.stripeService.getClient(),
      accountId,
    );
    return this.apply(store, account, actor, actorId);
  }

  /**
   * Guarda o estado de uma conta que já se foi buscar ao Stripe. Só escreve
   * (e só avisa) quando o estado ou o que falta mudou.
   */
  async apply(
    store: WalletStoreRow,
    account: StoreAccount,
    actor: WalletActor,
    actorId?: string | null,
  ) {
    const status = walletStatus(account);
    const missing = [...account.missing].sort();

    if (
      status === store.wallet_status &&
      sameList(missing, store.wallet_missing)
    ) {
      return { status, missing, changed: false };
    }

    // Só quem muda o estado avisa: dois webhooks ao mesmo tempo (ou um webhook
    // e o vendedor a abrir a carteira) não mandam dois emails
    const { count } = await this.prismaService.store.updateMany({
      where: {
        id: store.id,
        wallet_status: store.wallet_status,
        wallet_missing: { equals: store.wallet_missing },
      },
      data: {
        wallet_status: status,
        wallet_missing: missing,
        wallet_checked_at: new Date(),
      },
    });
    if (count === 0) {
      return { status, missing, changed: false };
    }

    await this.record({
      storeId: store.id,
      actor,
      actorId,
      action: status === 'CLOSED' ? 'account_closed' : 'status_changed',
      details: { from: store.wallet_status, to: status, missing },
    });
    await this.notify(store, status, missing);
    return { status, missing, changed: true };
  }

  /** Webhook dos eventos v2 das contas (destino próprio no Stripe, eventos "thin"). */
  async handleEventNotification(payload?: Buffer, signature?: string) {
    if (!payload || !signature) {
      throw new BadRequestException('Assinatura do webhook inválida');
    }

    let notification: { type: string; related_object?: unknown };
    try {
      notification = this.stripeService.parseEventNotification(
        payload,
        signature,
      );
    } catch (error) {
      this.logger.warn(
        `Webhook das contas rejeitado: ${(error as Error).message}`,
      );
      throw new BadRequestException('Assinatura do webhook inválida');
    }

    const related = notification.related_object as
      { id?: string; type?: string } | null | undefined;
    // Se algo falhar, responde 500 e o Stripe volta a tentar
    if (ACCOUNT_EVENTS.has(notification.type) && related?.id) {
      await this.sync(related.id, 'stripe');
    }
    return { received: true };
  }

  /**
   * Avisa o vendedor por email quando a carteira passa a precisar dele, fica
   * ativa ou é suspensa. Um email que falha fica no log (o estado já mudou e
   * a carteira mostra o mesmo aviso).
   */
  private async notify(
    store: WalletStoreRow,
    status: WalletVerification,
    missing: string[],
  ) {
    const before = store.wallet_status;
    const newItems = missing.filter((m) => !store.wallet_missing.includes(m));
    // Lojas que já funcionavam antes da Coentros guardar o estado: a primeira
    // leitura não é uma novidade para o vendedor
    const known = store.wallet_checked_at !== null;

    const kind: WalletMail['kind'] | null =
      status === 'ACTION_REQUIRED' &&
      (before !== 'ACTION_REQUIRED' || newItems.length > 0)
        ? 'action_required'
        : status === 'VERIFIED' && before !== 'VERIFIED' && known
          ? 'verified'
          : status === 'RESTRICTED' && before !== 'RESTRICTED'
            ? 'restricted'
            : null;
    if (!kind) {
      return;
    }

    try {
      const owner = await this.prismaService.store
        .findUnique({ where: { id: store.id } })
        .owner({ select: { email: true, first_name: true } });
      if (!owner) {
        return;
      }
      await this.mailService.sendWalletUpdate({
        to: owner.email,
        recipientName: owner.first_name,
        storeName: store.name,
        kind,
        items:
          kind === 'action_required'
            ? missing.map(
                (m) =>
                  REQUIREMENT_TEXT[m as WalletRequirement] ??
                  REQUIREMENT_TEXT.other,
              )
            : [],
        link: this.walletLink(),
      });
    } catch (error) {
      this.logger.error(
        `Aviso da carteira por enviar (loja ${store.id}, ${kind}): ${(error as Error).message}`,
      );
    }
  }

  /**
   * Avisa o dono da loja de que a conta bancária mudou (com os últimos 4
   * dígitos). Um email que falha fica no log: o IBAN já mudou no Stripe.
   */
  async notifyBankAccountChanged(mail: {
    to: string;
    recipientName: string | null;
    storeId: string;
    storeName: string;
    last4: string;
  }) {
    try {
      await this.mailService.sendBankAccountChanged({
        to: mail.to,
        recipientName: mail.recipientName,
        storeName: mail.storeName,
        last4: mail.last4,
        changedAt: new Date(),
        link: this.walletLink(),
      });
    } catch (error) {
      this.logger.error(
        `Aviso de troca de IBAN por enviar (loja ${mail.storeId}): ${(error as Error).message}`,
      );
    }
  }

  /** A carteira da loja na web. */
  private walletLink() {
    return new URL(
      '/dashboard/store-profile/dashboard',
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000',
    ).toString();
  }

  // ============================================
  // ADMINISTRAÇÃO
  // ============================================

  /** As carteiras das lojas, com quantas há em cada estado. */
  async adminList(status?: WalletVerification, page = 1) {
    const where = status ? { wallet_status: status } : {};
    const [stores, groups] = await Promise.all([
      this.prismaService.store.findMany({
        where,
        orderBy: [
          { wallet_checked_at: { sort: 'desc', nulls: 'last' } },
          { created_at: 'desc' },
        ],
        take: ADMIN_PAGE_SIZE,
        skip: (Math.max(1, page) - 1) * ADMIN_PAGE_SIZE,
        select: {
          id: true,
          name: true,
          stripe_account_id: true,
          wallet_status: true,
          wallet_missing: true,
          wallet_checked_at: true,
          owner: { select: { email: true } },
        },
      }),
      this.prismaService.store.groupBy({
        by: ['wallet_status'],
        _count: { _all: true },
      }),
    ]);

    return {
      counts: Object.fromEntries(
        Object.values(WalletVerification).map((value) => [
          value,
          groups.find((g) => g.wallet_status === value)?._count._all ?? 0,
        ]),
      ) as Record<WalletVerification, number>,
      page: Math.max(1, page),
      page_size: ADMIN_PAGE_SIZE,
      accounts: stores.map((store) => ({
        store_id: store.id,
        store_name: store.name,
        // Sem dono: loja encerrada (DELETE /store/me)
        owner_email: store.owner?.email ?? null,
        stripe_account_id: store.stripe_account_id,
        status: store.wallet_status,
        missing: store.wallet_missing,
        checked_at: store.wallet_checked_at,
      })),
    };
  }

  /**
   * Uma carteira em detalhe: o que está guardado, o estado atual no Stripe e
   * o histórico. Ver uma carteira fica registado (quem viu e quando).
   */
  async adminDetail(storeId: string, adminId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId },
      select: {
        ...STORE_ROW,
        stripe_account_id: true,
        owner: { select: { email: true } },
      },
    });
    if (!store) {
      throw new NotFoundException('Loja não encontrada');
    }

    let live: ReturnType<typeof liveSummary> | null = null;
    if (store.stripe_account_id) {
      const account = await retrieveStoreAccount(
        this.stripeService.getClient(),
        store.stripe_account_id,
      );
      await this.apply(store, account, 'admin', adminId);
      live = liveSummary(account);
    }

    await this.record({
      storeId,
      actor: 'admin',
      actorId: adminId,
      action: 'admin_viewed',
    });

    return {
      store_id: store.id,
      store_name: store.name,
      // Sem dono: loja encerrada (DELETE /store/me)
      owner_email: store.owner?.email ?? null,
      stripe_account_id: store.stripe_account_id,
      live,
      history: await this.history(storeId),
    };
  }

  /** Volta a ir buscar o estado ao Stripe (ex.: um webhook que se perdeu). */
  async adminSync(storeId: string, adminId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId },
      select: { stripe_account_id: true },
    });
    if (!store) {
      throw new NotFoundException('Loja não encontrada');
    }
    await this.record({
      storeId,
      actor: 'admin',
      actorId: adminId,
      action: 'admin_synced',
    });
    if (!store.stripe_account_id) {
      return { status: 'NOT_STARTED' as const, missing: [], changed: false };
    }
    return this.sync(store.stripe_account_id, 'admin', adminId);
  }
}

/** O estado atual da conta no Stripe, como a administração o mostra. */
function liveSummary(account: StoreAccount) {
  return {
    status: walletStatus(account),
    transfers_enabled: account.transfersEnabled,
    payouts_enabled: account.payoutsEnabled,
    missing: account.missing,
    urgent: account.urgent,
    problem: account.problem,
    blocked: account.blocked,
    closed: account.closed,
    managed_by_stripe: account.managedByStripe,
  };
}
