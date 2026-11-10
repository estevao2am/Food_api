import { Test, TestingModule } from '@nestjs/testing';
import { MessageSender } from '@prisma/client';

import { MessagesService } from './messages.service';
import { PrismaService } from '../prisma/prisma.service';

const NOW = new Date('2026-11-10T12:00:00.000Z');

/** Conversa entre a Marta (cliente) e a Tasca (dona: tasca_owner). */
const conversation = {
  id: 'conv_1',
  customer_id: 'marta',
  store_id: 'store_tasca',
  customer_read_at: null as Date | null,
  store_read_at: new Date('2026-11-10T11:00:00.000Z') as Date | null,
  last_message_at: NOW,
  store: {
    id: 'store_tasca',
    name: 'Tasca do Largo',
    profile_image: 'tasca.png',
    owner_id: 'tasca_owner',
  },
  customer: {
    id: 'marta',
    first_name: 'Marta',
    last_name: 'Silva',
    avatar_url: null,
  },
};

/** O pedido da Marta à Tasca, como o findUnique do openForOrder o devolve. */
const order = {
  id: 'order_1',
  user_id: 'marta',
  order_stores: [
    { store_id: 'store_tasca', store: { owner_id: 'tasca_owner' } },
  ],
};

describe('MessagesService', () => {
  let service: MessagesService;

  const prisma = {
    conversation: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    message: { findMany: jest.fn(), create: jest.fn(), groupBy: jest.fn() },
    order: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    store: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) =>
      Promise.all(ops),
    );
    prisma.message.create.mockImplementation(
      ({ data }: { data: { text: string; order_id: string } }) =>
        Promise.resolve({
          id: 'msg_new',
          text: data.text,
          order_id: data.order_id,
          created_at: NOW,
        }),
    );
    prisma.conversation.update.mockResolvedValue({});
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get<MessagesService>(MessagesService);
  });

  afterEach(() => jest.useRealTimers());

  it('o cliente abre a conversa do pedido e envia a primeira mensagem', async () => {
    prisma.order.findUnique.mockResolvedValue(order);
    prisma.order.findFirst.mockResolvedValue({ id: 'order_1' });
    prisma.conversation.upsert.mockResolvedValue({ id: 'conv_1' });

    const result = await service.openForOrder(
      'marta',
      'order_1',
      'customer',
      'Sem cebola, por favor',
    );

    // Uma conversa por cliente e loja
    expect(prisma.conversation.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          customer_id_store_id: {
            customer_id: 'marta',
            store_id: 'store_tasca',
          },
        },
        create: { customer_id: 'marta', store_id: 'store_tasca' },
      }),
    );
    expect(prisma.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          conversation_id: 'conv_1',
          sender: MessageSender.CUSTOMER,
          text: 'Sem cebola, por favor',
          order_id: 'order_1',
          created_at: NOW,
        },
      }),
    );
    // Quem escreve leu tudo até aqui
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv_1' },
      data: { last_message_at: NOW, customer_read_at: NOW },
    });
    expect(result).toEqual({
      conversation_id: 'conv_1',
      message: {
        id: 'msg_new',
        text: 'Sem cebola, por favor',
        mine: true,
        order_id: 'order_1',
        created_at: NOW.toISOString(),
      },
    });
  });

  it('só as partes do pedido falam dele, e só enquanto está aberto', async () => {
    prisma.order.findUnique.mockResolvedValue(order);

    // Outro cliente, ou o dono de outra loja: "não encontrado"
    await expect(
      service.openForOrder('intruso', 'order_1', 'customer'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.openForOrder('marta', 'order_1', 'store'),
    ).rejects.toMatchObject({ status: 404 });

    // Concluído há mais de 7 dias (ou ainda por pagar)
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(
      service.openForOrder('tasca_owner', 'order_1', 'store', 'Olá'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'order_messages_closed' },
    });
    expect(prisma.conversation.upsert).not.toHaveBeenCalled();
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('a loja responde na conversa sobre um pedido aberto desse cliente', async () => {
    prisma.conversation.findUnique.mockResolvedValue(conversation);
    prisma.order.findFirst.mockResolvedValue({ id: 'order_1' });

    const message = await service.send('tasca_owner', 'conv_1', 'store', {
      text: 'Já está a sair!',
      order_id: 'order_1',
    });

    const [query] = prisma.order.findFirst.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    // O pedido tem de ser deste cliente e desta loja
    expect(query.where).toMatchObject({
      id: 'order_1',
      user_id: 'marta',
      order_stores: { some: { store_id: 'store_tasca' } },
    });
    expect(prisma.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sender: MessageSender.STORE,
        }) as object,
      }),
    );
    expect(message).toMatchObject({ text: 'Já está a sair!', mine: true });

    // Um pedido de outra loja, ou já fechado
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(
      service.send('tasca_owner', 'conv_1', 'store', {
        text: 'Olá',
        order_id: 'order_outro',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('não deixa ver nem escrever em conversas de outros', async () => {
    prisma.conversation.findUnique.mockResolvedValue(conversation);

    await expect(
      service.getConversation('intruso', 'conv_1', 'customer'),
    ).rejects.toMatchObject({ status: 404 });
    // A Marta é cliente, não dona da Tasca
    await expect(
      service.send('marta', 'conv_1', 'store', {
        text: 'Olá',
        order_id: 'order_1',
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('abrir a conversa mostra as mensagens por ordem e marca-as como lidas', async () => {
    prisma.conversation.findUnique.mockResolvedValue(conversation);
    prisma.message.findMany.mockResolvedValue([
      {
        id: 'm2',
        text: 'Já está a sair!',
        sender: MessageSender.STORE,
        order_id: 'order_1',
        created_at: new Date('2026-11-10T11:30:00.000Z'),
      },
      {
        id: 'm1',
        text: 'Sem cebola',
        sender: MessageSender.CUSTOMER,
        order_id: 'order_1',
        created_at: new Date('2026-11-10T11:00:00.000Z'),
      },
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: 'order_1',
        status: 'PREPARING',
        created_at: new Date('2026-11-10T10:00:00.000Z'),
        total: 2600,
      },
    ]);

    const result = await service.getConversation('marta', 'conv_1', 'customer');

    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv_1' },
      data: { customer_read_at: NOW },
    });
    expect(result.messages.map((m) => [m.id, m.mine])).toEqual([
      ['m1', true],
      ['m2', false],
    ]);
    expect(result.conversation.other).toEqual({
      id: 'store_tasca',
      name: 'Tasca do Largo',
      image: 'tasca.png',
    });
    expect(result.orders).toEqual([
      {
        id: 'order_1',
        status: 'PREPARING',
        created_at: '2026-11-10T10:00:00.000Z',
        total_cents: 2600,
      },
    ]);
    expect(result.has_more).toBe(false);
  });

  it('a caixa da loja conta as mensagens do cliente depois da última leitura', async () => {
    prisma.store.findUnique.mockResolvedValue({ id: 'store_tasca' });
    prisma.conversation.findMany.mockResolvedValue([
      {
        ...conversation,
        messages: [
          {
            text: 'Sem cebola',
            sender: MessageSender.CUSTOMER,
            created_at: new Date('2026-11-10T11:45:00.000Z'),
          },
        ],
      },
    ]);
    prisma.message.groupBy.mockResolvedValue([
      { conversation_id: 'conv_1', _count: { _all: 2 } },
    ]);

    const list = await service.listConversations('tasca_owner', 'store');

    const [groupQuery] = prisma.message.groupBy.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(groupQuery.where).toEqual({
      sender: MessageSender.CUSTOMER,
      OR: [
        {
          conversation_id: 'conv_1',
          created_at: { gt: conversation.store_read_at },
        },
      ],
    });
    expect(list).toEqual([
      {
        id: 'conv_1',
        side: 'store',
        store_id: 'store_tasca',
        other: { id: 'marta', name: 'Marta Silva', image: null },
        last_message: {
          text: 'Sem cebola',
          mine: false,
          created_at: '2026-11-10T11:45:00.000Z',
        },
        unread: 2,
      },
    ]);
  });

  it('sem loja, a caixa da loja está vazia', async () => {
    prisma.store.findUnique.mockResolvedValue(null);
    // Como cliente, ainda sem conversas
    prisma.conversation.findMany.mockResolvedValue([]);

    await expect(service.listConversations('marta', 'store')).resolves.toEqual(
      [],
    );
    await expect(service.unreadCounts('marta')).resolves.toEqual({
      customer: 0,
      store: 0,
    });
  });
});
