import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Stripe from 'stripe';

import { errorBody } from '../common/http-error';
import { WalletService } from '../payments/wallet.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import { ReportQueryDto } from './dto/report-query';
import { renderSalesReportPdf, salesReportFilename } from './sales-report-pdf';

const CURRENCY = 'eur';
// Período máximo de um relatório (um ano)
const MAX_REPORT_DAYS = 366;
const DAY_MS = 86_400_000;

// Os dias do relatório são os de Portugal, seja qual for o fuso do servidor
const lisbonDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Levantamentos que tiraram dinheiro da carteira (os falhados e cancelados voltaram)
const WITHDRAWN_STATUSES = new Set(['pending', 'in_transit', 'paid']);

const unixSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

const sum = <T>(rows: T[], amount: (row: T) => number) =>
  rows.reduce((total, row) => total + amount(row), 0);

/** Número de pagamentos e valor pago pelos clientes. */
const group = (payments: { amount_cents: number }[]) => ({
  count: payments.length,
  total_cents: sum(payments, (payment) => payment.amount_cents),
});

/** "MB WAY", "Cartão Visa •••• 4242"… e o grupo para os totais por método. */
function paymentMethod(details: Stripe.Charge.PaymentMethodDetails | null) {
  if (!details) {
    return { method: 'Online', label: 'Online' };
  }
  switch (details.type) {
    case 'mb_way':
      return { method: 'MB WAY', label: 'MB WAY' };
    case 'card': {
      const card = details.card;
      const brand = card?.brand
        ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1)
        : '';
      return {
        method: 'Cartão',
        label: card ? `Cartão ${brand} •••• ${card.last4}`.trim() : 'Cartão',
      };
    }
    case 'multibanco':
      return { method: 'Multibanco', label: 'Multibanco' };
    default: {
      const name = details.type.replace(/_/g, ' ');
      const label = name.charAt(0).toUpperCase() + name.slice(1);
      return { method: label, label };
    }
  }
}

/**
 * Relatório de vendas da loja num período (ex.: um mês), só com o que está
 * na Stripe: os pagamentos online da loja (o que o cliente pagou, o que a
 * Coentros reteve, o que foi transferido para a loja e os reembolsos), os
 * levantamentos e o saldo da conta. Os pedidos pagos na loja não passam pela
 * Stripe e não entram. Valores em cêntimos.
 */
@Injectable()
export class ReportService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly stripeService: StripeService,
    private readonly walletService: WalletService,
  ) {}

  private get stripe() {
    return this.stripeService.getClient();
  }

  async getSalesReport(userId: string, query: ReportQueryDto) {
    const { report } = await this.loadSalesReport(userId, query);
    return report;
  }

  /** O mesmo relatório em PDF, para guardar ou enviar à contabilidade. */
  async getSalesReportPdf(userId: string, query: ReportQueryDto) {
    const { store, report } = await this.loadSalesReport(userId, query);
    return {
      filename: salesReportFilename(new Date(report.from)),
      content: await renderSalesReportPdf(report, store),
    };
  }

  private async loadSalesReport(userId: string, query: ReportQueryDto) {
    const from = new Date(query.from);
    const to = new Date(query.to);
    const days = (to.getTime() - from.getTime()) / DAY_MS;
    if (!(days > 0 && days <= MAX_REPORT_DAYS)) {
      throw new BadRequestException(
        errorBody(
          'invalid_report_period',
          'Escolha um período de até um ano, com o fim depois do início.',
        ),
      );
    }

    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true, name: true, address: true, stripe_account_id: true },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    // Sem conta na Stripe não há pagamentos online nem levantamentos
    const accountId = store.stripe_account_id;
    if (!accountId) {
      throw new ConflictException(
        errorBody(
          'seller_payout_setup_required',
          'Ative a carteira para receber pagamentos online. O relatório mostra o que passa pela Stripe.',
        ),
      );
    }

    const [intents, withdrawals, balance, account] = await Promise.all([
      // Os pagamentos da loja (cada um leva o store_id nos metadados).
      // Um reembolso não muda o estado: continua "succeeded"
      this.stripe.paymentIntents
        .search({
          query: `metadata['store_id']:'${store.id}' AND status:'succeeded' AND created>=${unixSeconds(from)} AND created<${unixSeconds(to)}`,
          limit: 100,
          expand: ['data.latest_charge'],
        })
        .autoPagingToArray({ limit: 10_000 }),
      this.walletService.listWithdrawals(accountId, from, to),
      this.stripe.balance.retrieve({}, { stripeAccount: accountId }),
      // Para o web não deixar recuar para antes de a conta existir
      this.stripe.v2.core.accounts.retrieve(accountId),
    ]);

    const payments = intents
      .map((intent) => {
        const charge =
          intent.latest_charge && typeof intent.latest_charge === 'object'
            ? intent.latest_charge
            : null;
        const amount = intent.amount_received || intent.amount;
        // A Coentros retém a comissão e os portes; o resto vai para a loja
        const retained = intent.application_fee_amount ?? 0;
        const toStore = amount - retained;
        const refunded = charge?.amount_refunded ?? 0;
        // No reembolso, a transferência para a loja é revertida na mesma proporção
        const storeRefunded =
          amount > 0 ? Math.round((toStore * refunded) / amount) : 0;
        const { method, label } = paymentMethod(
          charge?.payment_method_details ?? null,
        );
        return {
          id: intent.id,
          order_id: intent.metadata.order_id || null,
          paid_at: new Date(
            (charge?.created ?? intent.created) * 1000,
          ).toISOString(),
          method,
          method_label: label,
          status:
            refunded === 0
              ? ('paid' as const)
              : refunded >= amount
                ? ('refunded' as const)
                : ('partially_refunded' as const),
          amount_cents: amount,
          retained_cents: retained,
          store_cents: toStore,
          refunded_cents: refunded,
          store_refunded_cents: storeRefunded,
          net_cents: toStore - storeRefunded,
        };
      })
      .sort((a, b) => b.paid_at.localeCompare(a.paid_at));

    const refunded = payments.filter((payment) => payment.refunded_cents > 0);
    const storeCents = sum(payments, (payment) => payment.store_cents);

    const byMethod = new Map<
      string,
      { method: string; count: number; total_cents: number }
    >();
    const byDay = new Map<
      string,
      { date: string; count: number; total_cents: number; net_cents: number }
    >();
    for (const payment of payments) {
      const method = byMethod.get(payment.method) ?? {
        method: payment.method,
        count: 0,
        total_cents: 0,
      };
      method.count += 1;
      method.total_cents += payment.amount_cents;
      byMethod.set(payment.method, method);

      const date = lisbonDay.format(new Date(payment.paid_at));
      const day = byDay.get(date) ?? {
        date,
        count: 0,
        total_cents: 0,
        net_cents: 0,
      };
      day.count += 1;
      day.total_cents += payment.amount_cents;
      day.net_cents += payment.net_cents;
      byDay.set(date, day);
    }

    const withdrawn = withdrawals.filter((withdrawal) =>
      WITHDRAWN_STATUSES.has(withdrawal.status),
    );
    const inEuros = (rows: { amount: number; currency: string }[]) =>
      sum(
        rows.filter((row) => row.currency === CURRENCY),
        (row) => row.amount,
      );

    const report = {
      from: from.toISOString(),
      to: to.toISOString(),
      account_created_at: account.created,
      summary: {
        // O que os clientes pagaram (produtos e portes)
        payments: group(payments),
        retained_cents: sum(payments, (payment) => payment.retained_cents),
        store_cents: storeCents,
        refunds: {
          count: refunded.length,
          total_cents: sum(refunded, (payment) => payment.refunded_cents),
          store_cents: sum(refunded, (payment) => payment.store_refunded_cents),
        },
        net_cents: sum(payments, (payment) => payment.net_cents),
        average_cents: payments.length
          ? Math.round(
              sum(payments, (payment) => payment.amount_cents) /
                payments.length,
            )
          : 0,
      },
      by_method: [...byMethod.values()].sort(
        (a, b) => b.total_cents - a.total_cents,
      ),
      days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
      payments,
      wallet: {
        // Saldo da conta na Stripe no momento do relatório
        available_cents: inEuros(balance.available),
        pending_cents: inEuros(balance.pending),
        count: withdrawn.length,
        paid_cents: sum(
          withdrawn.filter((withdrawal) => withdrawal.status === 'paid'),
          (withdrawal) => withdrawal.amount_cents,
        ),
        in_progress_cents: sum(
          withdrawn.filter((withdrawal) => withdrawal.status !== 'paid'),
          (withdrawal) => withdrawal.amount_cents,
        ),
        failed_count: withdrawals.length - withdrawn.length,
        withdrawals,
      },
    };
    return { store, report };
  }
}
