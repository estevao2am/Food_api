import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import { MailService, SupportRequestMail } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { SupportService } from './support.service';

const NOW = new Date('2026-11-22T12:00:00.000Z');

const marta = {
  id: 'marta',
  first_name: 'Marta',
  last_name: 'Silva',
  email: 'marta@example.com',
  store: null,
};

const order = {
  id: '5fb4a310-f9e1-4322-a0a7-872615b470a6',
  status: 'PREPARING',
  total: 1250,
  created_at: new Date('2026-11-20T10:00:00.000Z'),
  order_stores: [{ store: { name: 'Tasca do Largo' } }],
};

describe('SupportService', () => {
  let service: SupportService;
  let supportEmail: string | undefined;

  const prisma = {
    user: { findUnique: jest.fn() },
    order: { findFirst: jest.fn() },
  };
  const mail = {
    sendSupportRequest: jest.fn(),
    sendSupportConfirmation: jest.fn(),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'SUPPORT_EMAIL' ? supportEmail : undefined,
    ),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    supportEmail = 'suporte@coentros.pt';
    prisma.user.findUnique.mockResolvedValue(marta);
    prisma.order.findFirst.mockResolvedValue(order);
    mail.sendSupportRequest.mockResolvedValue(undefined);
    mail.sendSupportConfirmation.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SupportService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mail },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    service = module.get(SupportService);
  });

  afterEach(() => jest.useRealTimers());

  const errorOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          status: error.getStatus(),
          body: error.getResponse() as { code?: string },
        };
      }
      throw error;
    }
    throw new Error('Devia ter falhado');
  };

  it('envia o pedido para o suporte, com o pedido em causa, e confirma a quem escreveu', async () => {
    const result = await service.createRequest('marta', {
      topic: 'order',
      message: 'A encomenda ainda não chegou.',
      order_id: order.id,
      side: 'customer',
    });

    expect(result.reference).toMatch(/^SUP-[0-9A-F]{6}$/);
    expect(mail.sendSupportRequest).toHaveBeenCalledTimes(1);
    const [sent] = mail.sendSupportRequest.mock.calls[0] as [
      SupportRequestMail,
    ];
    expect(sent).toMatchObject({
      to: 'suporte@coentros.pt',
      reference: result.reference,
      topic: 'Um pedido',
      side: 'cliente',
      user: { id: 'marta', name: 'Marta Silva', email: 'marta@example.com' },
      order: {
        id: order.id,
        total_cents: 1250,
        store_name: 'Tasca do Largo',
      },
    });
    expect(mail.sendSupportConfirmation).toHaveBeenCalledWith(
      'marta@example.com',
      'Marta',
      result.reference,
      'A encomenda ainda não chegou.',
    );
  });

  it('só aceita pedidos da própria pessoa: os que fez ou os que a sua loja recebeu', async () => {
    await service.createRequest('marta', {
      topic: 'order',
      message: 'Mensagem de teste.',
      order_id: order.id,
    });

    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: order.id,
          OR: [
            { user_id: 'marta' },
            { order_stores: { some: { store: { owner_id: 'marta' } } } },
          ],
        },
      }),
    );
  });

  it('pedido de outra pessoa: 404 e nada é enviado', async () => {
    prisma.order.findFirst.mockResolvedValue(null);

    const error = await errorOf(
      service.createRequest('marta', {
        topic: 'order',
        message: 'Mensagem de teste.',
        order_id: order.id,
      }),
    );

    expect(error.status).toBe(404);
    expect(error.body.code).toBe('order_not_found');
    expect(mail.sendSupportRequest).not.toHaveBeenCalled();
  });

  it('sem pedido associado não procura nenhum', async () => {
    await service.createRequest('marta', {
      topic: 'account',
      message: 'Quero mudar o meu e-mail.',
    });

    expect(prisma.order.findFirst).not.toHaveBeenCalled();
    expect(mail.sendSupportRequest).toHaveBeenCalledWith(
      expect.objectContaining({ order: null, topic: 'A minha conta' }),
    );
  });

  it('sem SUPPORT_EMAIL responde 503 e não envia nada', async () => {
    supportEmail = undefined;

    const error = await errorOf(
      service.createRequest('marta', {
        topic: 'other',
        message: 'Mensagem de teste.',
      }),
    );

    expect(error.status).toBe(503);
    expect(error.body.code).toBe('support_unavailable');
    expect(mail.sendSupportRequest).not.toHaveBeenCalled();
  });

  it('no máximo 5 pedidos por hora e por pessoa', async () => {
    for (let i = 0; i < 5; i++) {
      await service.createRequest('marta', {
        topic: 'other',
        message: `Mensagem número ${i}.`,
      });
    }

    const error = await errorOf(
      service.createRequest('marta', {
        topic: 'other',
        message: 'Mais uma mensagem.',
      }),
    );
    expect(error.status).toBe(429);
    expect(error.body.code).toBe('support_rate_limited');

    // Outra pessoa não é afetada
    await expect(
      service.createRequest('ricardo', {
        topic: 'other',
        message: 'Mensagem do Ricardo.',
      }),
    ).resolves.toHaveProperty('reference');

    // Passada a hora, volta a poder escrever
    jest.setSystemTime(new Date(NOW.getTime() + 61 * 60 * 1000));
    await expect(
      service.createRequest('marta', {
        topic: 'other',
        message: 'Uma hora depois.',
      }),
    ).resolves.toHaveProperty('reference');
  });

  it('um envio falhado não conta para o limite', async () => {
    mail.sendSupportRequest.mockRejectedValueOnce(new Error('SMTP em baixo'));
    await expect(
      service.createRequest('marta', {
        topic: 'other',
        message: 'Mensagem de teste.',
      }),
    ).rejects.toThrow('SMTP em baixo');

    for (let i = 0; i < 5; i++) {
      await service.createRequest('marta', {
        topic: 'other',
        message: `Mensagem número ${i}.`,
      });
    }
    expect(mail.sendSupportRequest).toHaveBeenCalledTimes(6);
  });

  it('se a confirmação falhar, o pedido conta como enviado', async () => {
    mail.sendSupportConfirmation.mockRejectedValue(new Error('caixa cheia'));

    await expect(
      service.createRequest('marta', {
        topic: 'payment',
        message: 'Fui cobrada duas vezes.',
      }),
    ).resolves.toHaveProperty('reference');
    expect(mail.sendSupportRequest).toHaveBeenCalledTimes(1);
  });
});
