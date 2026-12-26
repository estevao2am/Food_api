import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CancelledBy,
  DeliveryMode,
  Order,
  OrderStatus,
  PaymentMethod,
  Prisma,
  RefundStatus,
} from '@prisma/client';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import {
  ListOrdersQueryDto,
  ReviewOrderDto,
  UpdateOrderStatusDto,
} from './dto/order';
import { buyerSelect, orderInclude, releaseStock } from './order.helpers';
import {
  CUSTOMER_CANCELLABLE,
  REACHED_STORE,
  canStoreMove,
} from './order-status';
import { checkPickupCode } from './pickup-code';

const PAGE_SIZE = 10;
/** O que a loja não vê de um pedido: o código de levantamento é do cliente. */
const HIDDEN_FROM_STORE = { pickup_code: true } satisfies Prisma.OrderOmit;
const SWEEP_INTERVAL_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
// Igual ao AUTO_CONFIRM_DAYS das apps
const DEFAULT_AUTO_COMPLETE_DAYS = 2;

/**
 * Pedidos depois do checkout: o que o cliente vê e faz, as vendas da loja e os
 * pontos onde o módulo de pagamentos entra (markAsPaid, cancelUnpaid, markRefunded).
 */
@Injectable()
export class OrderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  // De minuto a minuto: cancela pagamentos expirados e conclui entregas
  // que o cliente não confirmou.
  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  // ============================================
  // CLIENTE
  // ============================================

  async listMyOrders(userId: string, query: ListOrdersQueryDto) {
    return this.paginate(
      {
        user_id: userId,
        status: query.status ?? { not: OrderStatus.CART },
      },
      orderInclude(),
      query.page,
    );
  }

  /** O comprador vê sempre; a loja vê depois de o pedido lhe chegar. */
  async findOrder(userId: string, orderId: string) {
    const order = await this.prismaService.order.findFirst({
      where: {
        id: orderId,
        OR: [
          { user_id: userId },
          {
            order_stores: { some: { store: { owner_id: userId } } },
            status_history: { some: { status: { in: REACHED_STORE } } },
          },
        ],
      },
      include: { ...orderInclude(), user: buyerSelect },
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    // A loja não vê o código de levantamento (é o cliente que o mostra)
    return order.user_id === userId ? order : { ...order, pickup_code: null };
  }

  async cancelByCustomer(userId: string, orderId: string, reason?: string) {
    return this.prismaService.$transaction(async (tx) => {
      const order = await this.findOwnOrder(tx, userId, orderId);

      if (!CUSTOMER_CANCELLABLE.includes(order.status)) {
        throw new BadRequestException(
          errorBody(
            'order_not_cancellable',
            'A loja já aceitou este pedido. Fale com a loja para o cancelar.',
          ),
        );
      }

      await this.cancel(tx, order, CancelledBy.CUSTOMER, reason);

      return this.reload(tx, order.id);
    });
  }

  /** "Está tudo bem": o cliente confirma que recebeu o envio. */
  async confirmReceived(userId: string, orderId: string) {
    return this.prismaService.$transaction(async (tx) => {
      const order = await this.findOwnOrder(tx, userId, orderId);

      if (order.status !== OrderStatus.DELIVERED) {
        throw new BadRequestException(
          errorBody(
            'invalid_status_transition',
            'Só pode confirmar um pedido que já foi entregue.',
          ),
        );
      }

      await this.transition(tx, order, OrderStatus.COMPLETED);

      return this.reload(tx, order.id);
    });
  }

  async reviewCompletedOrder(
    userId: string,
    orderId: string,
    data: ReviewOrderDto,
  ) {
    const order = await this.prismaService.order.findFirst({
      where: { id: orderId, user_id: userId },
      select: { id: true, status: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    if (order.status !== OrderStatus.COMPLETED) {
      throw new BadRequestException(
        errorBody(
          'order_not_completed',
          'Só pode avaliar um pedido concluído.',
        ),
      );
    }

    return this.prismaService.order.update({
      where: { id: order.id },
      data: {
        rating: data.rating,
        review: data.review?.trim() || null,
        // A lista de avaliações da loja ordena-se por isto
        reviewed_at: new Date(),
      },
      include: orderInclude(),
    });
  }

  // ============================================
  // LOJA (VENDAS)
  // ============================================

  async listStoreOrders(userId: string, query: ListOrdersQueryDto) {
    const store = await this.findOwnStore(userId);

    return this.paginate(
      {
        order_stores: { some: { store_id: store.id } },
        status: query.status,
        status_history: { some: { status: { in: REACHED_STORE } } },
      },
      { ...orderInclude(store.id), user: buyerSelect },
      query.page,
      HIDDEN_FROM_STORE,
    );
  }

  async updateStatusByStore(
    userId: string,
    orderId: string,
    data: UpdateOrderStatusDto,
  ) {
    const store = await this.findOwnStore(userId);

    // Levantado: só com o código do cliente (fora da transação, para as
    // tentativas erradas ficarem gravadas)
    if (data.status === OrderStatus.COMPLETED) {
      await this.verifyPickupCode(store.id, orderId, data.pickup_code);
    }

    return this.prismaService.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          order_stores: { some: { store_id: store.id } },
          status_history: { some: { status: { in: REACHED_STORE } } },
        },
      });

      if (!order) {
        throw new NotFoundException('Pedido não encontrado');
      }

      const mode = order.delivery_mode ?? DeliveryMode.SHIPPING;

      if (!canStoreMove(mode, order.status, data.status)) {
        throw new BadRequestException(
          errorBody(
            'invalid_status_transition',
            `Não é possível passar o pedido de ${order.status} para ${data.status}.`,
          ),
        );
      }

      if (data.status === OrderStatus.CANCELLED) {
        await this.cancel(tx, order, CancelledBy.STORE, data.reason);
      } else {
        // "Pagar na loja": o dinheiro entra quando o cliente levanta
        const paidAtCounter =
          data.status === OrderStatus.COMPLETED &&
          order.payment_method === PaymentMethod.AT_STORE &&
          !order.paid_at;
        // Enviado: o nº de seguimento do comprovativo, para o cliente acompanhar
        const tracking =
          data.status === OrderStatus.SHIPPED && data.tracking_number;

        await this.transition(tx, order, data.status, {
          ...(paidAtCounter ? { paid_at: new Date() } : {}),
          ...(tracking ? { tracking_number: tracking } : {}),
        });
      }

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: { ...orderInclude(store.id), user: buyerSelect },
        omit: HIDDEN_FROM_STORE,
      });
    });
  }

  /**
   * O código que o cliente mostrou na loja (levantamento). Errado, conta a
   * tentativa; muitas seguidas bloqueiam por uns minutos (pickup-code.ts).
   */
  private async verifyPickupCode(
    storeId: string,
    orderId: string,
    code: string | undefined,
  ) {
    const order = await this.prismaService.order.findFirst({
      where: {
        id: orderId,
        delivery_mode: DeliveryMode.PICKUP,
        order_stores: { some: { store_id: storeId } },
      },
      select: {
        id: true,
        pickup_code: true,
        pickup_code_attempts: true,
        pickup_code_locked_until: true,
      },
    });
    // Não é um levantamento desta loja: o resto da validação trata disso
    if (!order) return;

    const check = checkPickupCode(order, code);
    switch (check.result) {
      case 'ok':
        return;
      case 'missing':
        throw new BadRequestException(
          errorBody(
            'pickup_code_required',
            'Peça ao cliente o código de levantamento (está no pedido, na app).',
          ),
        );
      case 'locked':
        throw new HttpException(
          errorBody(
            'pickup_code_locked',
            `Código errado demasiadas vezes. Tente outra vez daqui a ${check.minutesLeft} min.`,
          ),
          HttpStatus.TOO_MANY_REQUESTS,
        );
      case 'wrong':
        await this.prismaService.order.update({
          where: { id: order.id },
          data: {
            pickup_code_attempts: check.attempts,
            pickup_code_locked_until: check.lockUntil,
          },
        });
        if (check.lockUntil) {
          throw new HttpException(
            errorBody(
              'pickup_code_locked',
              'Código errado demasiadas vezes. Tente outra vez daqui a 15 min.',
            ),
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        throw new BadRequestException(
          errorBody(
            'pickup_code_invalid',
            `Código errado. Confirme com o cliente (${check.attemptsLeft === 1 ? 'resta 1 tentativa' : `restam ${check.attemptsLeft} tentativas`}).`,
          ),
        );
    }
  }

  // ============================================
  // PAGAMENTOS (chamado pelo módulo de pagamentos)
  // ============================================

  /**
   * Pedido que o cliente pode pagar agora: é dele, é ONLINE, está à espera
   * do pagamento e o prazo ainda não passou. O valor a cobrar é `total`
   * (cêntimos) e o prazo é `payment_expires_at`.
   */
  async getPayableOrder(userId: string, orderId: string) {
    const order = await this.prismaService.order.findFirst({
      where: { id: orderId, user_id: userId },
      include: orderInclude(),
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    if (
      order.status !== OrderStatus.AWAITING_PAYMENT ||
      order.payment_method !== PaymentMethod.ONLINE ||
      !order.payment_expires_at ||
      order.payment_expires_at <= new Date()
    ) {
      throw new ConflictException(
        errorBody('order_not_payable', 'Este pedido já não está por pagar.'),
      );
    }

    return order;
  }

  /**
   * Pagamento confirmado pelo fornecedor (ex.: webhook do Stripe). Pode ser
   * chamado mais de uma vez com a mesma referência.
   *
   * `accepted: false` quer dizer que o pedido já não esperava este pagamento
   * (expirou ou foi cancelado entretanto, ou já estava pago): o módulo de
   * pagamentos tem de o reembolsar.
   */
  async markAsPaid(
    orderId: string,
    paymentReference: string,
  ): Promise<{ order: Order; accepted: boolean }> {
    return this.prismaService.$transaction(async (tx) => {
      const order = await this.lockOrder(tx, orderId);

      if (order.payment_reference === paymentReference) {
        return { order, accepted: order.refund_status === null };
      }

      if (order.status === OrderStatus.AWAITING_PAYMENT) {
        await this.transition(tx, order, OrderStatus.PENDING, {
          paid_at: new Date(),
          payment_reference: paymentReference,
        });

        return { order: await this.reload(tx, order.id), accepted: true };
      }

      this.logger.warn(
        `Pagamento ${paymentReference} chegou com o pedido ${order.id} em ${order.status}: tem de ser reembolsado.`,
      );

      // Cancelado antes de o pagamento chegar: fica registado para o reembolso
      if (order.status === OrderStatus.CANCELLED && !order.paid_at) {
        const updated = await tx.order.update({
          where: { id: order.id },
          data: {
            paid_at: new Date(),
            payment_reference: paymentReference,
            refund_status: RefundStatus.PENDING,
          },
        });

        return { order: updated, accepted: false };
      }

      return { order, accepted: false };
    });
  }

  /** O pagamento falhou ou a sessão expirou: cancela e devolve o stock. */
  async cancelUnpaid(
    orderId: string,
    reason = 'O pagamento não foi concluído.',
  ) {
    return this.prismaService.$transaction(async (tx) => {
      const order = await this.lockOrder(tx, orderId);

      if (order.status === OrderStatus.AWAITING_PAYMENT) {
        await this.cancel(tx, order, CancelledBy.SYSTEM, reason);
      }

      return this.reload(tx, order.id);
    });
  }

  /** O dinheiro de um pedido com `refund_status: PENDING` já voltou ao cliente. */
  async markRefunded(orderId: string) {
    await this.prismaService.order.updateMany({
      where: { id: orderId, refund_status: RefundStatus.PENDING },
      data: { refund_status: RefundStatus.COMPLETED },
    });

    return this.prismaService.order.findUniqueOrThrow({
      where: { id: orderId },
      include: orderInclude(),
    });
  }

  // ============================================
  // TAREFAS PERIÓDICAS
  // ============================================

  private async sweep() {
    try {
      await this.expireUnpaidOrders();
      await this.autoCompleteDeliveredOrders();
    } catch (error) {
      this.logger.error('Falha nas tarefas periódicas dos pedidos', error);
    }
  }

  async expireUnpaidOrders() {
    const expired = await this.prismaService.order.findMany({
      where: {
        status: OrderStatus.AWAITING_PAYMENT,
        payment_expires_at: { lt: new Date() },
      },
      select: { id: true },
      take: 100,
    });

    for (const { id } of expired) {
      await this.cancelUnpaid(id, 'O prazo para pagar terminou.');
    }

    return expired.length;
  }

  /** Envios entregues que o cliente não confirmou ao fim de N dias. */
  async autoCompleteDeliveredOrders() {
    const days =
      Number(this.configService.get('ORDER_AUTO_COMPLETE_DAYS')) ||
      DEFAULT_AUTO_COMPLETE_DAYS;

    // Um pedido DELIVERED já não muda: updated_at é a hora da entrega
    const delivered = await this.prismaService.order.findMany({
      where: {
        status: OrderStatus.DELIVERED,
        updated_at: { lt: new Date(Date.now() - days * DAY_MS) },
      },
      take: 100,
    });

    for (const order of delivered) {
      await this.prismaService.$transaction((tx) =>
        this.transition(tx, order, OrderStatus.COMPLETED),
      );
    }

    return delivered.length;
  }

  // ============================================
  // AUXILIARES
  // ============================================

  /**
   * Muda o estado só se ninguém o mudou entretanto (ex.: a loja a aceitar
   * enquanto o cliente cancela) e regista-o na linha temporal.
   */
  private async transition(
    tx: Prisma.TransactionClient,
    order: Order,
    status: OrderStatus,
    data: Prisma.OrderUpdateManyMutationInput = {},
  ) {
    const { count } = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { ...data, status },
    });

    if (count === 0) {
      throw new ConflictException(
        errorBody(
          'order_changed',
          'O pedido mudou entretanto. Atualize e tente outra vez.',
        ),
      );
    }

    await tx.orderStatusHistory.create({
      data: { order_id: order.id, status },
    });
  }

  /**
   * Lê o pedido bloqueando a linha até ao fim da transação. O webhook e a rota
   * de confirmação podem chegar ao mesmo tempo: o segundo espera e já vê o
   * pedido pago, em vez de falhar.
   */
  private async lockOrder(tx: Prisma.TransactionClient, orderId: string) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;

    const order = await tx.order.findUnique({ where: { id: orderId } });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    return order;
  }

  /** Cancela, devolve o stock e, se já estava pago online, pede o reembolso. */
  private async cancel(
    tx: Prisma.TransactionClient,
    order: Order,
    cancelledBy: CancelledBy,
    reason?: string,
  ) {
    const refund =
      order.payment_method === PaymentMethod.ONLINE && order.paid_at !== null;

    await this.transition(tx, order, OrderStatus.CANCELLED, {
      cancelled_by: cancelledBy,
      cancel_reason: reason?.trim() || null,
      refund_status: refund ? RefundStatus.PENDING : undefined,
    });

    const items = await tx.orderItem.findMany({
      where: { order_store: { order_id: order.id } },
      select: { product_id: true, quantity: true },
    });

    await releaseStock(tx, items);
  }

  private async findOwnOrder(
    tx: Prisma.TransactionClient,
    userId: string,
    orderId: string,
  ) {
    const order = await tx.order.findFirst({
      where: {
        id: orderId,
        user_id: userId,
        status: { not: OrderStatus.CART },
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    return order;
  }

  private async findOwnStore(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });

    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }

    return store;
  }

  private reload(tx: Prisma.TransactionClient, orderId: string) {
    return tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: orderInclude(),
    });
  }

  private async paginate<T extends Prisma.OrderInclude>(
    where: Prisma.OrderWhereInput,
    include: T,
    page: number,
    omit?: Prisma.OrderOmit,
  ) {
    const [orders, total] = await Promise.all([
      this.prismaService.order.findMany({
        where,
        include,
        omit,
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        orderBy: { created_at: 'desc' },
      }),
      this.prismaService.order.count({ where }),
    ]);

    const totalPages = Math.ceil(total / PAGE_SIZE);

    return {
      data: orders,
      pagination: {
        page,
        limit: PAGE_SIZE,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }
}

// TODO: Implementar a função de aplicar cupom de desconto ao pedido
// TODO: Implementar a função de calcular o frete do pedido (entra no total a cobrar)
