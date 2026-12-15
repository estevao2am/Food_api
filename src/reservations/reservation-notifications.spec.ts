import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MailService } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import {
  ReservationNotifications,
  reservationWhen,
} from './reservation-notifications';

// Novembro: Lisboa em UTC+0. 2026-11-24 é terça-feira.
const reservation = {
  starts_at: new Date('2026-11-24T20:00:00Z'),
  party_size: 4,
  notes: 'Cadeira de bebé',
  status_note: 'Sem mesas a essa hora',
  guest_name: null as string | null,
  contact_phone: '912345678' as string | null,
  store: {
    name: 'Muamba da Avó',
    address: 'Rua do Benformoso 12, Lisboa',
    phone: '213456789',
    owner: { email: 'dono@exemplo.pt', first_name: 'Ana' },
  },
  user: {
    email: 'cliente@exemplo.pt',
    first_name: 'Rui',
    last_name: 'Costa',
  } as { email: string; first_name: string; last_name: string } | null,
};

describe('ReservationNotifications', () => {
  const prisma = { reservation: { findUnique: jest.fn() } };
  const mail = {
    sendReservationRequest: jest.fn(),
    sendReservationBooked: jest.fn(),
    sendReservationChanged: jest.fn(),
    sendReservationCancelledByCustomer: jest.fn(),
    sendReservationDecision: jest.fn(),
    sendReservationExpired: jest.fn(),
    sendReservationReminder: jest.fn(),
  };
  const config = { get: jest.fn() };
  const notifications = new ReservationNotifications(
    prisma as unknown as PrismaService,
    mail as unknown as MailService,
    config as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.reservation.findUnique.mockResolvedValue(reservation);
    config.get.mockReturnValue('https://coentros.pt/');
  });

  it('escreve a hora em Lisboa', () => {
    expect(reservationWhen(new Date('2026-11-24T20:00:00Z'))).toBe(
      'terça-feira, 24 de novembro, às 20:00',
    );
    // Verão: UTC+1
    expect(reservationWhen(new Date('2026-07-03T19:30:00Z'))).toBe(
      'sexta-feira, 3 de julho, às 20:30',
    );
  });

  it('avisa o dono do restaurante de um pedido de mesa', async () => {
    await notifications.send('r1', 'requested');
    expect(mail.sendReservationRequest).toHaveBeenCalledWith({
      to: 'dono@exemplo.pt',
      recipientName: 'Ana',
      storeName: 'Muamba da Avó',
      storeAddress: 'Rua do Benformoso 12, Lisboa',
      storePhone: '213456789',
      customerName: 'Rui Costa',
      // O telefone de quem reservou vai para o restaurante
      contactPhone: '912345678',
      when: 'terça-feira, 24 de novembro, às 20:00',
      time: '20:00',
      partySize: 4,
      notes: 'Cadeira de bebé',
      link: 'https://coentros.pt/dashboard/store-profile/reservations',
    });
  });

  it.each([
    ['booked', 'sendReservationBooked'],
    ['changed', 'sendReservationChanged'],
  ] as const)('avisa o restaurante (%s)', async (event, method) => {
    await notifications.send('r1', event);
    expect(mail[method]).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'dono@exemplo.pt',
        contactPhone: '912345678',
      }),
    );
  });

  it.each([
    ['expired', 'sendReservationExpired'],
    ['reminder', 'sendReservationReminder'],
  ] as const)(
    'avisa o cliente (%s), sem o seu telefone',
    async (event, method) => {
      await notifications.send('r1', event);
      expect(mail[method]).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'cliente@exemplo.pt',
          recipientName: 'Rui',
          storePhone: '213456789',
          contactPhone: null,
          link: 'https://coentros.pt/dashboard/reservations',
        }),
      );
    },
  );

  it('numa reserva registada pelo restaurante, não há email ao cliente', async () => {
    prisma.reservation.findUnique.mockResolvedValue({
      ...reservation,
      user: null,
      guest_name: 'Sr. Mário',
    });
    await notifications.send('r1', 'confirmed');
    await notifications.send('r1', 'reminder');
    expect(mail.sendReservationDecision).not.toHaveBeenCalled();
    expect(mail.sendReservationReminder).not.toHaveBeenCalled();
    // Ao restaurante, com o nome registado
    await notifications.send('r1', 'changed');
    expect(mail.sendReservationChanged).toHaveBeenCalledWith(
      expect.objectContaining({ customerName: 'Sr. Mário' }),
    );
  });

  it('avisa o restaurante quando o cliente desiste', async () => {
    await notifications.send('r1', 'cancelled_by_customer');
    expect(mail.sendReservationCancelledByCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'dono@exemplo.pt', recipientName: 'Ana' }),
    );
  });

  it.each([
    ['confirmed', 'CONFIRMED'],
    ['declined', 'DECLINED'],
    ['cancelled_by_store', 'CANCELLED'],
  ] as const)('avisa o cliente (%s)', async (event, decision) => {
    await notifications.send('r1', event);
    expect(mail.sendReservationDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'cliente@exemplo.pt',
        recipientName: 'Rui',
        decision,
        reason: 'Sem mesas a essa hora',
        link: 'https://coentros.pt/dashboard/reservations',
      }),
    );
  });

  it('sem FRONTEND_URL usa o endereço local', async () => {
    config.get.mockReturnValue(undefined);
    await notifications.send('r1', 'confirmed');
    expect(mail.sendReservationDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        link: 'http://localhost:3000/dashboard/reservations',
      }),
    );
  });

  it('não envia nada se a reserva já não existir', async () => {
    prisma.reservation.findUnique.mockResolvedValue(null);
    await notifications.send('r1', 'requested');
    expect(mail.sendReservationRequest).not.toHaveBeenCalled();
  });

  it('um email que falha fica no registo (sem o endereço) e não rebenta', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    mail.sendReservationRequest.mockRejectedValueOnce(
      new Error('SMTP em baixo'),
    );

    expect(() => notifications.notify('r1', 'requested')).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(warn).toHaveBeenCalledWith(
      'Aviso da reserva r1 (requested) não enviado: SMTP em baixo',
    );
    warn.mockRestore();
  });
});
