import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { MailService } from '../config/mail/MailService';
import type { PrismaService } from '../prisma/prisma.service';
import {
  DRAFT_REMINDER_DELAY_MS,
  StoreDraftService,
} from './store-draft.service';

const now = new Date('2026-12-07T10:00:00Z');

const draft = (overrides: Record<string, unknown> = {}) => ({
  user_id: 'user_1',
  email: 'ana@example.com',
  kind: 'store',
  name: 'Sabores da Terra',
  user: { first_name: 'Ana', store: null },
  ...overrides,
});

describe('StoreDraftService', () => {
  const prisma = {
    store: { findUnique: jest.fn() },
    storeDraft: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const sendStoreDraftReminder = jest.fn();
  const service = new StoreDraftService(
    prisma as unknown as PrismaService,
    { sendStoreDraftReminder } as unknown as MailService,
    { get: () => 'https://coentros.pt' } as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.storeDraft.updateMany.mockResolvedValue({ count: 1 });
  });

  describe('save', () => {
    it('guarda o email (em minúsculas), o tipo e o nome', async () => {
      prisma.store.findUnique.mockResolvedValue(null);
      await service.save('user_1', {
        email: 'Ana@Example.com',
        kind: 'restaurant',
        name: '',
      });
      const values = {
        email: 'ana@example.com',
        kind: 'restaurant',
        name: null,
      };
      expect(prisma.storeDraft.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id: 'user_1' },
          create: { user_id: 'user_1', ...values },
          update: values,
        }) as object,
      );
    });

    it('recusa quem já tem loja', async () => {
      prisma.store.findUnique.mockResolvedValue({ id: 'store_1' });
      await expect(
        service.save('user_1', { email: 'ana@example.com', kind: 'store' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.storeDraft.upsert).not.toHaveBeenCalled();
    });
  });

  describe('sendReminders', () => {
    it('procura os rascunhos sem lembrete parados há um dia', async () => {
      prisma.storeDraft.findMany.mockResolvedValue([]);
      await service.sendReminders(now);
      expect(prisma.storeDraft.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            reminder_sent_at: null,
            updated_at: {
              lte: new Date(now.getTime() - DRAFT_REMINDER_DELAY_MS),
            },
          },
        }) as object,
      );
    });

    it('envia o lembrete com a ligação para continuar e marca-o', async () => {
      prisma.storeDraft.findMany.mockResolvedValue([
        draft({ kind: 'restaurant', name: 'Cantinho' }),
      ]);
      await expect(service.sendReminders(now)).resolves.toBe(1);
      expect(prisma.storeDraft.updateMany).toHaveBeenCalledWith({
        where: { user_id: 'user_1', reminder_sent_at: null },
        data: { reminder_sent_at: now },
      });
      expect(sendStoreDraftReminder).toHaveBeenCalledWith({
        to: 'ana@example.com',
        recipientName: 'Ana',
        kind: 'restaurant',
        storeName: 'Cantinho',
        link: 'https://coentros.pt/dashboard/create-store?tipo=restaurante',
      });
    });

    it('não envia se outra instância já o marcou', async () => {
      prisma.storeDraft.findMany.mockResolvedValue([draft()]);
      prisma.storeDraft.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.sendReminders(now)).resolves.toBe(0);
      expect(sendStoreDraftReminder).not.toHaveBeenCalled();
    });

    it('apaga o rascunho de quem já criou a loja por outro lado', async () => {
      prisma.storeDraft.findMany.mockResolvedValue([
        draft({ user: { first_name: 'Ana', store: { id: 'store_1' } } }),
      ]);
      await expect(service.sendReminders(now)).resolves.toBe(0);
      expect(prisma.storeDraft.deleteMany).toHaveBeenCalledWith({
        where: { user_id: 'user_1' },
      });
      expect(sendStoreDraftReminder).not.toHaveBeenCalled();
    });

    it('um email que falha não trava os outros', async () => {
      prisma.storeDraft.findMany.mockResolvedValue([
        draft(),
        draft({ user_id: 'user_2', email: 'rui@example.com' }),
      ]);
      sendStoreDraftReminder
        .mockRejectedValueOnce(new Error('SMTP em baixo'))
        .mockResolvedValueOnce(undefined);
      await expect(service.sendReminders(now)).resolves.toBe(1);
      expect(sendStoreDraftReminder).toHaveBeenCalledTimes(2);
    });
  });
});
