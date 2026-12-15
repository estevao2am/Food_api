import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MessageSender, OrderStatus, Prisma } from '@prisma/client';

import { errorBody } from '../common/http-error';
import { REACHED_STORE } from '../order/order-status';
import { PrismaService } from '../prisma/prisma.service';
import type { MessageSide } from './dto/messages';

const MESSAGES_PAGE = 50;
const CONVERSATIONS_LIMIT = 100;
const DAY_MS = 86_400_000;
// Depois de concluído ou cancelado, ainda se fala do pedido durante 7 dias
const AFTER_CLOSE_DAYS = 7;
const CLOSED: OrderStatus[] = [OrderStatus.COMPLETED, OrderStatus.CANCELLED];

const SENDER: Record<MessageSide, MessageSender> = {
  customer: MessageSender.CUSTOMER,
  store: MessageSender.STORE,
};
const OTHER: Record<MessageSide, MessageSender> = {
  customer: MessageSender.STORE,
  store: MessageSender.CUSTOMER,
};

/**
 * Pedidos de que ainda se pode falar: chegaram à loja (pagos, ou a pagar
 * na loja) e estão em curso, ou terminaram há menos de AFTER_CLOSE_DAYS.
 */
const openOrders = (now: Date): Prisma.OrderWhereInput => ({
  status_history: { some: { status: { in: REACHED_STORE } } },
  // Loja encerrada pelo dono (DELETE /store/me): já não há quem responda
  AND: [{ order_stores: { none: { store: { deleted_at: { not: null } } } } }],
  OR: [
    {
      status: {
        notIn: [...CLOSED, OrderStatus.CART, OrderStatus.AWAITING_PAYMENT],
      },
    },
    {
      status: { in: CLOSED },
      updated_at: { gte: new Date(now.getTime() - AFTER_CLOSE_DAYS * DAY_MS) },
    },
  ],
});

const conversationInclude = {
  store: {
    select: { id: true, name: true, profile_image: true, owner_id: true },
  },
  customer: {
    select: { id: true, first_name: true, last_name: true, avatar_url: true },
  },
} satisfies Prisma.ConversationInclude;

type ConversationWithParties = Prisma.ConversationGetPayload<{
  include: typeof conversationInclude;
}>;

/**
 * Mensagens entre clientes e lojas. Uma conversa por cliente e loja; cada
 * mensagem fala de um pedido. Só se escreve sobre pedidos que chegaram à
 * loja, enquanto estão em curso e até 7 dias depois de terminarem (como no
 * Glovo: a conversa serve o pedido, não substitui o checkout). Escrevem o
 * cliente do pedido e o dono da loja; quem não é parte vê "não encontrado".
 */
@Injectable()
export class MessagesService {
  constructor(private readonly prismaService: PrismaService) {}

  // ---------- Caixa de entrada ----------

  async listConversations(userId: string, side: MessageSide) {
    const owner = await this.sideFilter(userId, side);
    if (!owner) return [];

    const conversations = await this.prismaService.conversation.findMany({
      // As conversas abertas sem nenhuma mensagem não aparecem
      where: { ...owner, messages: { some: {} } },
      orderBy: { last_message_at: 'desc' },
      take: CONVERSATIONS_LIMIT,
      include: {
        ...conversationInclude,
        messages: {
          orderBy: { created_at: 'desc' },
          take: 1,
          select: { text: true, sender: true, created_at: true },
        },
      },
    });
    const unread = await this.unreadByConversation(conversations, side);

    return conversations.map((conversation) => ({
      ...this.summary(conversation, side),
      last_message: conversation.messages[0]
        ? {
            text: conversation.messages[0].text,
            mine: conversation.messages[0].sender === SENDER[side],
            created_at: conversation.messages[0].created_at.toISOString(),
          }
        : null,
      unread: unread.get(conversation.id) ?? 0,
    }));
  }

  /** Mensagens por ler, como cliente e como loja (para os contadores). */
  async unreadCounts(userId: string) {
    const total = async (side: MessageSide) => {
      const owner = await this.sideFilter(userId, side);
      if (!owner) return 0;
      const conversations = await this.prismaService.conversation.findMany({
        where: owner,
        select: { id: true, customer_read_at: true, store_read_at: true },
      });
      const unread = await this.unreadByConversation(conversations, side);
      return [...unread.values()].reduce((sum, count) => sum + count, 0);
    };
    return { customer: await total('customer'), store: await total('store') };
  }

  // ---------- Conversa ----------

  /** As mensagens (as mais recentes, ou as anteriores a `before`); marca como lidas. */
  async getConversation(
    userId: string,
    id: string,
    side: MessageSide,
    before?: string,
  ) {
    const conversation = await this.findConversation(userId, id, side);
    const rows = await this.prismaService.message.findMany({
      where: {
        conversation_id: id,
        ...(before && { created_at: { lt: new Date(before) } }),
      },
      orderBy: { created_at: 'desc' },
      take: MESSAGES_PAGE + 1,
      select: {
        id: true,
        text: true,
        sender: true,
        order_id: true,
        created_at: true,
      },
    });

    // Ver as mais recentes é ler a conversa
    if (!before) {
      await this.prismaService.conversation.update({
        where: { id },
        data: this.readNow(side),
      });
    }

    const orders = await this.prismaService.order.findMany({
      where: {
        user_id: conversation.customer_id,
        order_stores: { some: { store_id: conversation.store_id } },
        ...openOrders(new Date()),
      },
      select: { id: true, status: true, created_at: true, total: true },
      orderBy: { created_at: 'desc' },
      take: 20,
    });

    return {
      conversation: this.summary(conversation, side),
      messages: rows
        .slice(0, MESSAGES_PAGE)
        .reverse()
        .map((message) => ({
          id: message.id,
          text: message.text,
          mine: message.sender === SENDER[side],
          order_id: message.order_id,
          created_at: message.created_at.toISOString(),
        })),
      has_more: rows.length > MESSAGES_PAGE,
      // Os pedidos de que ainda se pode falar (vazio: só se lê)
      orders: orders.map((order) => ({
        id: order.id,
        status: order.status,
        created_at: order.created_at.toISOString(),
        total_cents: order.total,
      })),
    };
  }

  async send(
    userId: string,
    id: string,
    side: MessageSide,
    { text, order_id }: { text: string; order_id: string },
  ) {
    const conversation = await this.findConversation(userId, id, side);
    const order = await this.prismaService.order.findFirst({
      where: {
        id: order_id,
        user_id: conversation.customer_id,
        order_stores: { some: { store_id: conversation.store_id } },
        ...openOrders(new Date()),
      },
      select: { id: true },
    });
    if (!order) throw this.closed();
    return this.createMessage(conversation.id, side, text, order.id);
  }

  /**
   * Abre a conversa com a outra parte de um pedido (cria-a se ainda não
   * existir) e, com texto, envia a primeira mensagem.
   */
  async openForOrder(
    userId: string,
    orderId: string,
    side: MessageSide,
    text?: string,
  ) {
    const order = await this.prismaService.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        user_id: true,
        order_stores: {
          select: { store_id: true, store: { select: { owner_id: true } } },
        },
      },
    });
    const storeLink = order?.order_stores[0];
    const party =
      side === 'customer'
        ? order?.user_id === userId
        : storeLink?.store.owner_id === userId;
    if (!order || !storeLink || !party) {
      throw new NotFoundException(
        errorBody('order_not_found', 'Pedido não encontrado.'),
      );
    }

    const open = await this.prismaService.order.findFirst({
      where: { id: order.id, ...openOrders(new Date()) },
      select: { id: true },
    });
    if (!open) throw this.closed();

    const conversation = await this.prismaService.conversation.upsert({
      where: {
        customer_id_store_id: {
          customer_id: order.user_id,
          store_id: storeLink.store_id,
        },
      },
      update: {},
      create: { customer_id: order.user_id, store_id: storeLink.store_id },
      select: { id: true },
    });

    const message = text
      ? await this.createMessage(conversation.id, side, text, order.id)
      : null;
    return { conversation_id: conversation.id, message };
  }

  // ---------- Auxiliares ----------

  private async createMessage(
    conversationId: string,
    side: MessageSide,
    text: string,
    orderId: string,
  ) {
    const now = new Date();
    const [message] = await this.prismaService.$transaction([
      this.prismaService.message.create({
        data: {
          conversation_id: conversationId,
          sender: SENDER[side],
          text,
          order_id: orderId,
          created_at: now,
        },
        select: { id: true, text: true, order_id: true, created_at: true },
      }),
      // Quem escreve leu tudo até aqui
      this.prismaService.conversation.update({
        where: { id: conversationId },
        data: { last_message_at: now, ...this.readNow(side, now) },
      }),
    ]);
    return {
      id: message.id,
      text: message.text,
      mine: true,
      order_id: message.order_id,
      created_at: message.created_at.toISOString(),
    };
  }

  /** A conversa, se quem pede for parte dela desse lado. */
  private async findConversation(
    userId: string,
    id: string,
    side: MessageSide,
  ): Promise<ConversationWithParties> {
    const conversation = await this.prismaService.conversation.findUnique({
      where: { id },
      include: conversationInclude,
    });
    const party =
      side === 'customer'
        ? conversation?.customer_id === userId
        : conversation?.store.owner_id === userId;
    if (!conversation || !party) {
      throw new NotFoundException(
        errorBody('conversation_not_found', 'Conversa não encontrada.'),
      );
    }
    return conversation;
  }

  /** As conversas de quem pede, desse lado (null: não tem loja). */
  private async sideFilter(
    userId: string,
    side: MessageSide,
  ): Promise<Prisma.ConversationWhereInput | null> {
    if (side === 'customer') return { customer_id: userId };
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });
    return store ? { store_id: store.id } : null;
  }

  /** Mensagens do outro lado escritas depois da última leitura, por conversa. */
  private async unreadByConversation(
    conversations: {
      id: string;
      customer_read_at: Date | null;
      store_read_at: Date | null;
    }[],
    side: MessageSide,
  ) {
    if (conversations.length === 0) return new Map<string, number>();
    const groups = await this.prismaService.message.groupBy({
      by: ['conversation_id'],
      where: {
        sender: OTHER[side],
        OR: conversations.map((conversation) => ({
          conversation_id: conversation.id,
          created_at: {
            gt:
              (side === 'customer'
                ? conversation.customer_read_at
                : conversation.store_read_at) ?? new Date(0),
          },
        })),
      },
      _count: { _all: true },
    });
    return new Map(
      groups.map((group) => [group.conversation_id, group._count._all]),
    );
  }

  private readNow(side: MessageSide, now = new Date()) {
    return side === 'customer'
      ? { customer_read_at: now }
      : { store_read_at: now };
  }

  /** O outro lado da conversa (a loja para o cliente, o cliente para a loja). */
  private summary(conversation: ConversationWithParties, side: MessageSide) {
    const other =
      side === 'customer'
        ? {
            id: conversation.store.id,
            name: conversation.store.name,
            image: conversation.store.profile_image,
          }
        : {
            id: conversation.customer.id,
            name: [
              conversation.customer.first_name,
              conversation.customer.last_name,
            ]
              .filter(Boolean)
              .join(' '),
            image: conversation.customer.avatar_url,
          };
    return {
      id: conversation.id,
      side,
      store_id: conversation.store_id,
      other,
    };
  }

  private closed() {
    return new ConflictException(
      errorBody(
        'order_messages_closed',
        'Só pode escrever sobre pedidos em curso ou terminados há menos de 7 dias.',
      ),
    );
  }
}
