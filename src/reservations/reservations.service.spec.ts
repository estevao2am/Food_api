import { ReservationStatus } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { ReservationNotifications } from './reservation-notifications';
import { ReservationsService } from './reservations.service';

// Novembro: Lisboa em UTC+0. 2026-11-24 é terça-feira.
const now = new Date('2026-11-24T10:00:00Z');
const dinner = [{ open: '19:00', close: '23:00' }];
const restaurant = {
  owner_id: 'owner',
  category: 'Restaurantes',
  accepts_reservations: true,
  max_party_size: 6,
  reservations_auto_confirm: false,
  reservation_slot_capacity: null as number | null,
  reservation_notice_minutes: 60,
  reservation_days_ahead: 30,
  opening_hours: {
    mon: dinner,
    tue: dinner,
    wed: dinner,
    thu: dinner,
    fri: dinner,
    sat: dinner,
    sun: dinner,
  },
  closures: null,
  paused_until: null,
  temporarily_closed: false,
};
const request = {
  store_id: 'store_1',
  starts_at: '2026-11-24T20:00:00.000Z',
  party_size: 4,
  notes: '  Cadeira de bebé  ',
};
const { PENDING, CONFIRMED, DECLINED, CANCELLED, COMPLETED, EXPIRED } =
  ReservationStatus;

describe('ReservationsService', () => {
  const prisma = {
    store: { findUnique: jest.fn() },
    reservation: {
      count: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      aggregate: jest.fn(),
    },
    $executeRaw: jest.fn(),
    // A transação corre com o mesmo "cliente"
    $transaction: jest.fn(
      (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
    ),
  };
  const notifications = { notify: jest.fn() };
  const service = new ReservationsService(
    prisma as unknown as PrismaService,
    notifications as unknown as ReservationNotifications,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.store.findUnique.mockResolvedValue(restaurant);
    prisma.reservation.count.mockResolvedValue(0);
    prisma.reservation.aggregate.mockResolvedValue({
      _sum: { party_size: null },
    });
    prisma.reservation.create.mockImplementation(
      ({ data }: { data: object }) => ({ id: 'r1', ...data }),
    );
    prisma.reservation.update.mockImplementation(
      ({ data }: { data: object }) => data,
    );
    prisma.reservation.updateMany.mockResolvedValue({ count: 1 });
  });

  describe('create', () => {
    it('guarda o pedido, à espera da resposta do restaurante', async () => {
      await expect(
        service.create(
          'client',
          { ...request, contact_phone: '912345678' },
          now,
        ),
      ).resolves.toEqual({
        id: 'r1',
        store_id: 'store_1',
        user_id: 'client',
        starts_at: new Date(request.starts_at),
        party_size: 4,
        notes: 'Cadeira de bebé',
        contact_phone: '912345678',
        status: PENDING,
      });
      expect(notifications.notify).toHaveBeenCalledWith('r1', 'requested');
      // Uma reserva de cada vez por restaurante
      expect(prisma.$executeRaw).toHaveBeenCalled();
    });

    it('fica pendente mesmo quando o restaurante tinha confirmação automática', async () => {
      prisma.store.findUnique.mockResolvedValue({
        ...restaurant,
        reservations_auto_confirm: true,
      });
      await expect(
        service.create('client', request, now),
      ).resolves.toMatchObject({ status: PENDING });
      expect(notifications.notify).toHaveBeenCalledWith('r1', 'requested');
    });

    it.each([
      [{ category: 'Mercearia' }, 'reservations_unavailable'],
      [{ accepts_reservations: false }, 'reservations_unavailable'],
      [{ owner_id: 'client' }, 'own_store'],
      [{ max_party_size: 2 }, 'party_too_large'],
      [{ temporarily_closed: true }, 'reservation_time_unavailable'],
      // Pede 1 dia de antecedência: hoje à noite já não dá
      [{ reservation_notice_minutes: 1440 }, 'reservation_time_unavailable'],
    ])('recusa quando %o (%s)', async (store, code) => {
      prisma.store.findUnique.mockResolvedValue({ ...restaurant, ...store });
      await expect(
        service.create('client', request, now),
      ).rejects.toMatchObject({ response: { code } });
      expect(prisma.reservation.create).not.toHaveBeenCalled();
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('não passa da lotação da meia hora', async () => {
      prisma.store.findUnique.mockResolvedValue({
        ...restaurant,
        reservation_slot_capacity: 8,
      });
      prisma.reservation.aggregate.mockResolvedValue({
        _sum: { party_size: 6 },
      });
      await expect(
        service.create('client', request, now),
      ).rejects.toMatchObject({
        response: {
          code: 'slot_full',
          message: expect.stringMatching(/2 pessoas/) as string,
        },
      });
      // Conta as reservas ativas que começam nessa meia hora
      expect(prisma.reservation.aggregate).toHaveBeenCalledWith({
        where: {
          store_id: 'store_1',
          status: { in: [PENDING, CONFIRMED] },
          starts_at: {
            gte: new Date('2026-11-24T20:00:00Z'),
            lt: new Date('2026-11-24T20:30:00Z'),
          },
        },
        _sum: { party_size: true },
      });
    });

    it('sem lotação definida, nem conta', async () => {
      await service.create('client', request, now);
      expect(prisma.reservation.aggregate).not.toHaveBeenCalled();
    });

    it('limita as reservas por vir no mesmo restaurante', async () => {
      prisma.reservation.count.mockResolvedValue(3);
      await expect(
        service.create('client', request, now),
      ).rejects.toMatchObject({ response: { code: 'too_many_reservations' } });
    });
  });

  describe('availability', () => {
    it('dá as regras e as pessoas por meia hora, sem dizer quem', async () => {
      prisma.store.findUnique.mockResolvedValue({
        ...restaurant,
        reservation_slot_capacity: 20,
        reservations_auto_confirm: true,
      });
      prisma.reservation.findMany.mockResolvedValue([
        { starts_at: new Date('2026-11-24T20:00:00Z'), party_size: 4 },
        { starts_at: new Date('2026-11-24T20:15:00Z'), party_size: 2 },
        { starts_at: new Date('2026-11-24T19:00:00Z'), party_size: 3 },
      ]);
      await expect(service.availability('store_1', now)).resolves.toEqual({
        accepts_reservations: true,
        max_party_size: 6,
        notice_minutes: 60,
        days_ahead: 30,
        slot_capacity: 20,
        booked: [
          { slot: '2026-11-24T19:00:00.000Z', people: 3 },
          { slot: '2026-11-24T20:00:00.000Z', people: 6 },
        ],
      });
    });
  });

  describe('changeMine', () => {
    const confirmed = {
      id: 'r1',
      store_id: 'store_1',
      status: CONFIRMED,
      starts_at: new Date('2026-11-24T20:00:00Z'),
      party_size: 4,
    };

    beforeEach(() => {
      prisma.reservation.findFirst.mockResolvedValue(confirmed);
    });

    it('com hora nova, volta a pedir a confirmação do restaurante', async () => {
      prisma.store.findUnique.mockResolvedValue({
        ...restaurant,
        reservations_auto_confirm: true,
      });
      await expect(
        service.changeMine(
          'client',
          'r1',
          { starts_at: '2026-11-24T21:00:00.000Z' },
          now,
        ),
      ).resolves.toMatchObject({
        starts_at: new Date('2026-11-24T21:00:00Z'),
        status: PENDING,
        reminder_sent_at: null,
      });
      expect(notifications.notify).toHaveBeenCalledWith('r1', 'changed');
    });

    it('a lotação não conta com a própria reserva', async () => {
      prisma.store.findUnique.mockResolvedValue({
        ...restaurant,
        reservation_slot_capacity: 8,
      });
      await service.changeMine('client', 'r1', { party_size: 6 }, now);
      expect(prisma.reservation.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { not: 'r1' } }) as object,
        }),
      );
    });

    it('só o pedido ou o telefone: fica como estava', async () => {
      const result = (await service.changeMine(
        'client',
        'r1',
        { notes: ' Aniversário ', contact_phone: null },
        now,
      )) as Record<string, unknown>;
      expect(result.status).toBeUndefined();
      expect(result.notes).toBe('Aniversário');
      expect(result.contact_phone).toBeNull();
      expect(prisma.reservation.aggregate).not.toHaveBeenCalled();
    });

    it('não altera uma que já passou nem respeita menos que as regras', async () => {
      prisma.reservation.findFirst.mockResolvedValue({
        ...confirmed,
        starts_at: new Date('2026-11-23T20:00:00Z'),
      });
      await expect(
        service.changeMine('client', 'r1', { party_size: 2 }, now),
      ).rejects.toMatchObject({
        response: { code: 'reservation_not_changeable' },
      });

      prisma.reservation.findFirst.mockResolvedValue(confirmed);
      await expect(
        service.changeMine(
          'client',
          'r1',
          { starts_at: '2026-11-24T16:00:00.000Z' },
          now,
        ),
      ).rejects.toMatchObject({
        response: { code: 'reservation_time_unavailable' },
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('addForStore', () => {
    beforeEach(() => {
      prisma.store.findUnique.mockResolvedValue({ id: 'store_1' });
    });

    it('regista uma reserva por telefone, já confirmada e sem email', async () => {
      await expect(
        service.addForStore(
          'owner',
          {
            starts_at: '2026-11-24T20:00:00.000Z',
            party_size: 10,
            guest_name: '  Sr. Mário ',
            contact_phone: '912345678',
          },
          now,
        ),
      ).resolves.toMatchObject({
        store_id: 'store_1',
        user_id: null,
        added_by_store: true,
        guest_name: 'Sr. Mário',
        contact_phone: '912345678',
        party_size: 10,
        status: CONFIRMED,
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('aceita quem acabou de chegar, mas não horas que já passaram', async () => {
      await expect(
        service.addForStore(
          'owner',
          {
            starts_at: '2026-11-24T09:45:00.000Z',
            party_size: 2,
            guest_name: 'Ana',
          },
          now,
        ),
      ).resolves.toBeTruthy();
      await expect(
        service.addForStore(
          'owner',
          {
            starts_at: '2026-11-24T09:00:00.000Z',
            party_size: 2,
            guest_name: 'Ana',
          },
          now,
        ),
      ).rejects.toMatchObject({
        response: { code: 'reservation_time_unavailable' },
      });
    });
  });

  describe('decide', () => {
    const pending = {
      id: 'r1',
      user_id: 'client',
      status: PENDING,
      status_note: null,
      starts_at: new Date('2026-11-24T20:00:00Z'),
    };

    beforeEach(() => {
      prisma.store.findUnique.mockResolvedValue({ id: 'store_1' });
      prisma.reservation.findFirst.mockResolvedValue(pending);
    });

    it('confirma sem motivo e recusa com motivo', async () => {
      await expect(
        service.decide('owner', 'r1', { status: CONFIRMED, note: 'x' }, now),
      ).resolves.toEqual({ status: CONFIRMED, status_note: null });
      await expect(
        service.decide(
          'owner',
          'r1',
          { status: DECLINED, note: ' Lotado ' },
          now,
        ),
      ).resolves.toEqual({ status: DECLINED, status_note: 'Lotado' });
    });

    it('avisa o cliente da resposta', async () => {
      await service.decide('owner', 'r1', { status: CONFIRMED }, now);
      await service.decide('owner', 'r1', { status: DECLINED }, now);
      prisma.reservation.findFirst.mockResolvedValue({
        ...pending,
        status: CONFIRMED,
      });
      await service.decide('owner', 'r1', { status: CANCELLED }, now);
      expect(notifications.notify.mock.calls).toEqual([
        ['r1', 'confirmed'],
        ['r1', 'declined'],
        ['r1', 'cancelled_by_store'],
      ]);
    });

    it('marca que o cliente veio, perto da hora, sem email', async () => {
      prisma.reservation.findFirst.mockResolvedValue({
        ...pending,
        status: CONFIRMED,
      });
      await expect(
        service.decide(
          'owner',
          'r1',
          { status: COMPLETED },
          new Date('2026-11-24T20:05:00Z'),
        ),
      ).resolves.toEqual({ status: COMPLETED, status_note: null });
      await expect(
        service.decide('owner', 'r1', { status: COMPLETED }, now),
      ).rejects.toMatchObject({ response: { code: 'arrival_too_early' } });
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('uma registada pelo restaurante não leva email', async () => {
      prisma.reservation.findFirst.mockResolvedValue({
        ...pending,
        user_id: null,
        status: CONFIRMED,
      });
      await service.decide('owner', 'r1', { status: CANCELLED }, now);
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('só procura nas reservas do próprio restaurante', async () => {
      await service.decide('owner', 'r1', { status: CONFIRMED }, now);
      expect(prisma.reservation.findFirst).toHaveBeenCalledWith({
        where: { id: 'r1', store_id: 'store_1' },
      });
    });

    it('não muda reservas que já passaram nem passos inválidos', async () => {
      prisma.reservation.findFirst.mockResolvedValue({
        ...pending,
        starts_at: new Date('2026-11-23T20:00:00Z'),
      });
      await expect(
        service.decide('owner', 'r1', { status: CONFIRMED }, now),
      ).rejects.toMatchObject({ response: { code: 'reservation_past' } });

      prisma.reservation.findFirst.mockResolvedValue(pending);
      await expect(
        service.decide('owner', 'r1', { status: CANCELLED }, now),
      ).rejects.toMatchObject({
        response: { code: 'invalid_reservation_step' },
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('cancelMine', () => {
    it('o cliente desiste de uma por vir, mas não de uma que passou', async () => {
      prisma.reservation.findFirst.mockResolvedValue({
        status: CONFIRMED,
        starts_at: new Date('2026-11-24T20:00:00Z'),
      });
      await expect(service.cancelMine('client', 'r1', now)).resolves.toEqual({
        status: CANCELLED,
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        'r1',
        'cancelled_by_customer',
      );
      notifications.notify.mockClear();

      prisma.reservation.findFirst.mockResolvedValue({
        status: CONFIRMED,
        starts_at: new Date('2026-11-23T20:00:00Z'),
      });
      await expect(
        service.cancelMine('client', 'r1', now),
      ).rejects.toMatchObject({
        response: { code: 'reservation_not_cancellable' },
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('tarefas periódicas', () => {
    it('as pendentes que passaram a hora acabam; só quem tem conta é avisado', async () => {
      prisma.reservation.findMany.mockResolvedValue([
        { id: 'a', user_id: 'client' },
        { id: 'b', user_id: null },
      ]);
      await expect(service.expirePending(now)).resolves.toBe(2);
      expect(prisma.reservation.updateMany).toHaveBeenCalledWith({
        where: { id: 'a', status: PENDING },
        data: { status: EXPIRED },
      });
      expect(notifications.notify.mock.calls).toEqual([['a', 'expired']]);
    });

    it('se o restaurante respondeu entretanto, não a dá como acabada', async () => {
      prisma.reservation.findMany.mockResolvedValue([
        { id: 'a', user_id: 'client' },
      ]);
      prisma.reservation.updateMany.mockResolvedValue({ count: 0 });
      await service.expirePending(now);
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('o lembrete vai uma vez, e só às feitas com tempo', async () => {
      const base = {
        status: CONFIRMED,
        starts_at: new Date('2026-11-24T12:00:00Z'),
        reminder_sent_at: null,
        user_id: 'client',
      };
      prisma.reservation.findMany.mockResolvedValue([
        { ...base, id: 'old', created_at: new Date('2026-11-20T12:00:00Z') },
        { ...base, id: 'fresh', created_at: new Date('2026-11-24T09:30:00Z') },
      ]);
      await expect(service.sendReminders(now)).resolves.toBe(1);
      // As duas ficam marcadas (para não voltarem a ser vistas)
      expect(prisma.reservation.updateMany).toHaveBeenCalledTimes(2);
      expect(notifications.notify.mock.calls).toEqual([['old', 'reminder']]);
    });
  });
});
