import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  FavoriteType,
  OrderStatus,
  Prisma,
  RefundStatus,
  ReservationStatus,
} from '@prisma/client';

import { errorBody } from '../common/http-error';
import { recalculateOrderTotals } from '../order/order.helpers';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

// Encerrar a loja (DELETE /store/me), pelo dono.
//
// Antes, tem de estar tudo resolvido: nenhum pedido em curso, nenhum
// reembolso por fazer, nenhuma reserva por vir e a carteira sem dinheiro (os
// levantamentos são manuais: o que lá estivesse ficava preso). Se faltar
// alguma coisa, a API diz o quê (409, com um código para cada caso).
//
// Depois:
// - sai dos carrinhos e dos favoritos de toda a gente;
// - sem histórico (pedidos feitos ou reservas), apaga-se de vez, com os
//   produtos, as promoções, as conversas e a ementa;
// - com histórico, fica encerrada: os clientes continuam a ver o que
//   compraram, mas sai da montra, os produtos ficam inativos, não recebe
//   pedidos nem reservas e fica sem dono (que pode abrir outra loja).

/** Os pedidos que ainda não acabaram (o carrinho não conta). */
export const OPEN_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PENDING,
  OrderStatus.PREPARING,
  OrderStatus.READY,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
];

/** As reservas que ainda vão acontecer (se forem depois de agora). */
const UPCOMING_RESERVATION_STATUSES: ReservationStatus[] = [
  ReservationStatus.PENDING,
  ReservationStatus.CONFIRMED,
];

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export type CloseStoreResult = {
  /** "deleted": apagada de vez; "closed": encerrada, com o histórico. */
  outcome: 'deleted' | 'closed';
};

@Injectable()
export class StoreClosingService {
  private readonly logger = new Logger(StoreClosingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeService: StripeService,
  ) {}

  async closeStore(
    userId: string,
    confirmName: string,
    now = new Date(),
  ): Promise<CloseStoreResult> {
    const store = await this.prisma.store.findUnique({
      where: { owner_id: userId },
      select: { id: true, name: true, stripe_account_id: true },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }

    // O nome escrito pelo dono, sem contar maiúsculas nem espaços à volta
    const same = (a: string) => a.trim().toLocaleLowerCase('pt');
    if (same(confirmName) !== same(store.name)) {
      throw new BadRequestException(
        errorBody('store_name_mismatch', 'O nome não corresponde ao da loja.'),
      );
    }

    await this.ensureNothingPending(store.id, now);
    await this.ensureWalletEmpty(store.id, store.stripe_account_id);

    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.removeFromCarts(tx, store.id);
      await this.removeFromFavorites(tx, store.id);

      const [orders, reservations] = await Promise.all([
        tx.orderStore.count({
          where: {
            store_id: store.id,
            order: { status: { not: OrderStatus.CART } },
          },
        }),
        tx.reservation.count({ where: { store_id: store.id } }),
      ]);

      if (orders + reservations === 0) {
        // Produtos, promoções, conversas, ementa: vão com a loja (cascade)
        await tx.store.delete({ where: { id: store.id } });
        return 'deleted' as const;
      }

      await tx.product.updateMany({
        where: { store_id: store.id },
        data: { is_active: false },
      });
      await tx.store.update({
        where: { id: store.id },
        data: {
          deleted_at: now,
          owner_id: null,
          temporarily_closed: true,
          paused_until: null,
          accepts_reservations: false,
          promote_daily_dish: false,
        },
      });
      return 'closed' as const;
    });

    this.logger.log(
      `Loja ${store.id} ${outcome === 'deleted' ? 'apagada' : 'encerrada'} pelo dono ${userId}.`,
    );
    return { outcome };
  }

  /** Pedidos em curso, reembolsos por fazer e reservas por vir: 409 com o que falta. */
  private async ensureNothingPending(storeId: string, now: Date) {
    const [openOrders, pendingRefunds, upcomingReservations] =
      await Promise.all([
        this.prisma.orderStore.count({
          where: {
            store_id: storeId,
            order: { status: { in: OPEN_ORDER_STATUSES } },
          },
        }),
        this.prisma.orderStore.count({
          where: {
            store_id: storeId,
            order: { refund_status: RefundStatus.PENDING },
          },
        }),
        this.prisma.reservation.count({
          where: {
            store_id: storeId,
            status: { in: UPCOMING_RESERVATION_STATUSES },
            starts_at: { gte: now },
          },
        }),
      ]);

    if (openOrders > 0) {
      throw new ConflictException(
        errorBody(
          'store_has_open_orders',
          `Tem ${plural(openOrders, 'pedido', 'pedidos')} por concluir. Conclua-os ou cancele-os antes de apagar a loja.`,
        ),
      );
    }
    if (pendingRefunds > 0) {
      throw new ConflictException(
        errorBody(
          'store_has_pending_refunds',
          `Há ${plural(pendingRefunds, 'reembolso', 'reembolsos')} por fazer a clientes. Espere que fiquem concluídos.`,
        ),
      );
    }
    if (upcomingReservations > 0) {
      throw new ConflictException(
        errorBody(
          'store_has_upcoming_reservations',
          `Tem ${plural(upcomingReservations, 'reserva', 'reservas')} por vir. Cancele-as (os clientes são avisados) antes de apagar a loja.`,
        ),
      );
    }
  }

  /**
   * A carteira tem de estar vazia (disponível e a caminho): os levantamentos
   * são manuais, e sem loja o vendedor já não chegava lá. Se o Stripe não
   * responde, não se arrisca.
   */
  private async ensureWalletEmpty(storeId: string, accountId: string | null) {
    if (!accountId) return;

    let hasMoney: boolean;
    try {
      const balance = await this.stripeService
        .getClient()
        .balance.retrieve({}, { stripeAccount: accountId });
      hasMoney = [...balance.available, ...balance.pending].some(
        (row) => row.amount !== 0,
      );
    } catch (error) {
      this.logger.warn(
        `Loja ${storeId}: não foi possível ver o saldo da carteira (${(error as Error).message}).`,
      );
      throw new ServiceUnavailableException(
        errorBody(
          'wallet_unavailable',
          'Não foi possível confirmar o saldo da carteira. Tente outra vez daqui a pouco.',
        ),
      );
    }

    if (hasMoney) {
      throw new ConflictException(
        errorBody(
          'store_wallet_has_balance',
          'A carteira ainda tem dinheiro. Levante o saldo (e espere pelo que está a caminho) antes de apagar a loja.',
        ),
      );
    }
  }

  /** Tira a loja dos carrinhos de toda a gente (e acerta os totais). */
  private async removeFromCarts(tx: Prisma.TransactionClient, storeId: string) {
    const inCarts = await tx.orderStore.findMany({
      where: { store_id: storeId, order: { status: OrderStatus.CART } },
      select: { id: true, order_id: true },
    });
    if (inCarts.length === 0) return;

    // Os itens vão com cada OrderStore (cascade)
    await tx.orderStore.deleteMany({
      where: { id: { in: inCarts.map((os) => os.id) } },
    });
    for (const orderId of new Set(inCarts.map((os) => os.order_id))) {
      await recalculateOrderTotals(tx, orderId);
    }
  }

  /** A loja e os produtos dela saem dos favoritos (não têm chave estrangeira). */
  private async removeFromFavorites(
    tx: Prisma.TransactionClient,
    storeId: string,
  ) {
    const products = await tx.product.findMany({
      where: { store_id: storeId },
      select: { id: true },
    });
    await tx.userFavorite.deleteMany({
      where: {
        OR: [
          { target_type: FavoriteType.STORE, target_id: storeId },
          {
            target_type: FavoriteType.PRODUCT,
            target_id: { in: products.map((p) => p.id) },
          },
        ],
      },
    });
  }
}
