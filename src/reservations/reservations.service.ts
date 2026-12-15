import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, ReservationStatus } from '@prisma/client';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import { isRestaurantCategory } from '../store/restaurant';
import { availabilityOf } from '../store/store.service';
import {
  ChangeReservationDto,
  CreateReservationDto,
  DecideReservationDto,
  StoreReservationDto,
  StoreReservationsQueryDto,
} from './dto/reservation';
import {
  ReservationNotifications,
  type ReservationEvent,
} from './reservation-notifications';
import {
  ACTIVE_STATUSES,
  MAX_ACTIVE_PER_STORE,
  REMINDER_HOURS,
  STORE_BOOKING_GRACE_MINUTES,
  STORE_BOOKING_MAX_DAYS,
  canCustomerCancel,
  canCustomerChange,
  capacityError,
  ownerStepError,
  reminderDue,
  reservationTimeError,
  slotEnd,
  slotStart,
} from './reservation-rules';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SWEEP_INTERVAL_MS = MINUTE_MS;

/** O que o cliente vê do restaurante em cada reserva. */
const withStore = {
  store: {
    select: {
      id: true,
      name: true,
      profile_image: true,
      address: true,
      phone: true,
    },
  },
} satisfies Prisma.ReservationInclude;

/** O que o restaurante vê de quem reservou (null nas que ele registou). */
const withCustomer = {
  user: {
    select: { id: true, first_name: true, last_name: true, avatar_url: true },
  },
} satisfies Prisma.ReservationInclude;

/** O que se lê do restaurante para validar um pedido de mesa. */
const reservationStoreSelect = {
  owner_id: true,
  category: true,
  accepts_reservations: true,
  max_party_size: true,
  reservation_slot_capacity: true,
  reservation_notice_minutes: true,
  reservation_days_ahead: true,
  opening_hours: true,
  closures: true,
  paused_until: true,
  temporarily_closed: true,
} satisfies Prisma.StoreSelect;

type ReservationStore = Prisma.StoreGetPayload<{
  select: typeof reservationStoreSelect;
}>;

/** O aviso ao cliente para cada resposta do restaurante. */
const DECISION_EVENTS: Partial<Record<ReservationStatus, ReservationEvent>> = {
  [ReservationStatus.CONFIRMED]: 'confirmed',
  [ReservationStatus.DECLINED]: 'declined',
  [ReservationStatus.CANCELLED]: 'cancelled_by_store',
};

const phoneOrNull = (value: string | null | undefined) => value || null;

/**
 * Reservas de mesa nos restaurantes (ver reservation-rules para o fluxo).
 * Cada passo avisa a outra parte por email (ver ReservationNotifications); de
 * minuto a minuto, as pendentes que passaram a hora acabam e as confirmadas
 * levam um lembrete umas horas antes.
 */
@Injectable()
export class ReservationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReservationsService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: ReservationNotifications,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  // ---------- Cliente ----------

  /**
   * O que o cliente precisa para escolher a hora: as regras do restaurante e
   * as pessoas já com mesa em cada meia hora (só números, sem quem).
   */
  async availability(storeId: string, now = new Date()) {
    const store = await this.findReservationStore(storeId);
    const until = new Date(
      now.getTime() + store.reservation_days_ahead * DAY_MS,
    );
    const booked = await this.prisma.reservation.findMany({
      where: {
        store_id: storeId,
        status: { in: ACTIVE_STATUSES },
        starts_at: { gte: slotStart(now), lte: until },
      },
      select: { starts_at: true, party_size: true },
    });

    const bySlot = new Map<number, number>();
    for (const r of booked) {
      const slot = slotStart(r.starts_at).getTime();
      bySlot.set(slot, (bySlot.get(slot) ?? 0) + r.party_size);
    }

    return {
      accepts_reservations:
        isRestaurantCategory(store.category) && store.accepts_reservations,
      max_party_size: store.max_party_size,
      notice_minutes: store.reservation_notice_minutes,
      days_ahead: store.reservation_days_ahead,
      slot_capacity: store.reservation_slot_capacity,
      booked: [...bySlot.entries()]
        .sort(([a], [b]) => a - b)
        .map(([slot, people]) => ({
          slot: new Date(slot).toISOString(),
          people,
        })),
    };
  }

  async create(userId: string, data: CreateReservationDto, now = new Date()) {
    const store = await this.findReservationStore(data.store_id);
    if (store.owner_id === userId) {
      throw new BadRequestException(
        errorBody('own_store', 'Não pode reservar no seu próprio restaurante.'),
      );
    }
    const startsAt = new Date(data.starts_at);
    this.assertCanBook(store, startsAt, data.party_size, now);

    const reservation = await this.prisma.$transaction(async (tx) => {
      await lockStore(tx, data.store_id);

      const active = await tx.reservation.count({
        where: {
          user_id: userId,
          store_id: data.store_id,
          status: { in: ACTIVE_STATUSES },
          starts_at: { gt: now },
        },
      });
      if (active >= MAX_ACTIVE_PER_STORE) {
        throw new ConflictException(
          errorBody(
            'too_many_reservations',
            `Já tem ${active} reservas por vir neste restaurante.`,
          ),
        );
      }

      await this.assertCapacity(
        tx,
        store,
        data.store_id,
        startsAt,
        data.party_size,
      );

      return tx.reservation.create({
        data: {
          store_id: data.store_id,
          user_id: userId,
          starts_at: startsAt,
          party_size: data.party_size,
          notes: data.notes?.trim() || null,
          contact_phone: phoneOrNull(data.contact_phone),
          status: ReservationStatus.PENDING,
        },
        include: withStore,
      });
    });

    this.notifications.notify(reservation.id, 'requested');
    return reservation;
  }

  /** As do cliente: as por vir e as dos últimos 30 dias, por data. */
  async listMine(userId: string, now = new Date()) {
    return this.prisma.reservation.findMany({
      where: {
        user_id: userId,
        starts_at: { gte: new Date(now.getTime() - 30 * DAY_MS) },
      },
      orderBy: { starts_at: 'asc' },
      include: withStore,
    });
  }

  /**
   * O cliente altera uma reserva por vir. Se mudar a hora ou as pessoas,
   * volta a passar pelas regras e pela lotação: o restaurante volta a
   * responder antes de a nova hora ficar confirmada.
   */
  async changeMine(
    userId: string,
    id: string,
    data: ChangeReservationDto,
    now = new Date(),
  ) {
    const current = await this.prisma.reservation.findFirst({
      where: { id, user_id: userId },
    });
    if (!current) {
      throw new NotFoundException(
        errorBody('reservation_not_found', 'Reserva não encontrada.'),
      );
    }
    if (!canCustomerChange(current, now)) {
      throw new ConflictException(
        errorBody(
          'reservation_not_changeable',
          'Esta reserva já não se pode alterar.',
        ),
      );
    }

    const startsAt = data.starts_at
      ? new Date(data.starts_at)
      : current.starts_at;
    const partySize = data.party_size ?? current.party_size;
    const rebooked =
      startsAt.getTime() !== current.starts_at.getTime() ||
      partySize !== current.party_size;

    const store = await this.findReservationStore(current.store_id);
    if (rebooked) this.assertCanBook(store, startsAt, partySize, now);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (rebooked) {
        await lockStore(tx, current.store_id);
        await this.assertCapacity(
          tx,
          store,
          current.store_id,
          startsAt,
          partySize,
          id,
        );
      }
      return tx.reservation.update({
        where: { id },
        data: {
          starts_at: startsAt,
          party_size: partySize,
          notes:
            data.notes === undefined ? undefined : data.notes.trim() || null,
          contact_phone:
            data.contact_phone === undefined
              ? undefined
              : phoneOrNull(data.contact_phone),
          // A hora ou o tamanho do grupo mudaram: precisa de nova confirmação.
          ...(rebooked && {
            status: ReservationStatus.PENDING,
            reminder_sent_at: null,
          }),
        },
        include: withStore,
      });
    });

    this.notifications.notify(id, 'changed');
    return updated;
  }

  async cancelMine(userId: string, id: string, now = new Date()) {
    const reservation = await this.prisma.reservation.findFirst({
      where: { id, user_id: userId },
    });
    if (!reservation) {
      throw new NotFoundException(
        errorBody('reservation_not_found', 'Reserva não encontrada.'),
      );
    }
    if (!canCustomerCancel(reservation, now)) {
      throw new ConflictException(
        errorBody(
          'reservation_not_cancellable',
          'Esta reserva já não se pode cancelar.',
        ),
      );
    }
    const cancelled = await this.prisma.reservation.update({
      where: { id },
      data: { status: ReservationStatus.CANCELLED },
      include: withStore,
    });
    this.notifications.notify(id, 'cancelled_by_customer');
    return cancelled;
  }

  // ---------- Restaurante ----------

  /**
   * As do restaurante de quem tem a sessão. `upcoming` (por omissão): de há
   * 3 horas em diante (as de hoje continuam à vista); `past`: os últimos 60 dias.
   */
  async listForStore(
    userId: string,
    { scope = 'upcoming' }: StoreReservationsQueryDto,
    now = new Date(),
  ) {
    const store = await this.ownStore(userId);
    const since = new Date(now.getTime() - 3 * HOUR_MS);
    return this.prisma.reservation.findMany({
      where: {
        store_id: store.id,
        starts_at:
          scope === 'past'
            ? { lt: since, gte: new Date(now.getTime() - 60 * DAY_MS) }
            : { gte: since },
      },
      orderBy: { starts_at: scope === 'past' ? 'desc' : 'asc' },
      include: withCustomer,
    });
  }

  /**
   * O restaurante regista uma reserva feita fora da app (por telefone, ao
   * balcão): fica confirmada e conta para a lotação. Não há email (a pessoa
   * não tem conta), mas fica o telefone. Pode ser fora do horário e passar
   * da lotação: é o restaurante que decide.
   */
  async addForStore(
    userId: string,
    data: StoreReservationDto,
    now = new Date(),
  ) {
    const store = await this.ownStore(userId);
    const startsAt = new Date(data.starts_at);
    if (
      startsAt.getTime() <
        now.getTime() - STORE_BOOKING_GRACE_MINUTES * MINUTE_MS ||
      startsAt.getTime() > now.getTime() + STORE_BOOKING_MAX_DAYS * DAY_MS
    ) {
      throw new BadRequestException(
        errorBody(
          'reservation_time_unavailable',
          'Escolha uma hora a partir de agora, até um ano.',
        ),
      );
    }
    return this.prisma.reservation.create({
      data: {
        store_id: store.id,
        user_id: null,
        added_by_store: true,
        guest_name: data.guest_name.trim(),
        contact_phone: phoneOrNull(data.contact_phone),
        starts_at: startsAt,
        party_size: data.party_size,
        notes: data.notes?.trim() || null,
        status: ReservationStatus.CONFIRMED,
      },
      include: withCustomer,
    });
  }

  /**
   * Confirmar ou recusar uma pendente, cancelar uma confirmada (antes da
   * hora), ou marcar se o cliente veio (perto e depois da hora).
   */
  async decide(
    userId: string,
    id: string,
    data: DecideReservationDto,
    now = new Date(),
  ) {
    const store = await this.ownStore(userId);
    const reservation = await this.prisma.reservation.findFirst({
      where: { id, store_id: store.id },
    });
    if (!reservation) {
      throw new NotFoundException(
        errorBody('reservation_not_found', 'Reserva não encontrada.'),
      );
    }
    const stepError = ownerStepError(reservation, data.status, now);
    if (stepError) {
      throw new ConflictException(errorBody(stepError.code, stepError.message));
    }
    const updated = await this.prisma.reservation.update({
      where: { id },
      data: {
        status: data.status,
        // O motivo só conta ao recusar ou cancelar
        status_note:
          data.status === ReservationStatus.DECLINED ||
          data.status === ReservationStatus.CANCELLED
            ? data.note?.trim() || null
            : reservation.status_note,
      },
      include: withCustomer,
    });
    const event = DECISION_EVENTS[data.status];
    // Só quem pediu na app recebe email (as registadas pelo restaurante não têm conta)
    if (event && reservation.user_id) this.notifications.notify(id, event);
    return updated;
  }

  // ---------- Tarefas periódicas ----------

  async sweep(now = new Date()) {
    try {
      await this.expirePending(now);
      await this.sendReminders(now);
    } catch (error) {
      this.logger.error('Falha nas tarefas periódicas das reservas', error);
    }
  }

  /** Pendentes a que ninguém respondeu antes da hora: acabam, e o cliente sabe. */
  async expirePending(now = new Date()) {
    const expired = await this.prisma.reservation.findMany({
      where: { status: ReservationStatus.PENDING, starts_at: { lte: now } },
      select: { id: true, user_id: true },
      take: 100,
    });
    for (const reservation of expired) {
      // Só se ainda estiver pendente (o restaurante pode ter respondido entretanto)
      const { count } = await this.prisma.reservation.updateMany({
        where: { id: reservation.id, status: ReservationStatus.PENDING },
        data: { status: ReservationStatus.EXPIRED },
      });
      if (count && reservation.user_id) {
        this.notifications.notify(reservation.id, 'expired');
      }
    }
    return expired.length;
  }

  /** Lembrete às confirmadas, umas horas antes (uma vez). */
  async sendReminders(now = new Date()) {
    const soon = await this.prisma.reservation.findMany({
      where: {
        status: ReservationStatus.CONFIRMED,
        reminder_sent_at: null,
        user_id: { not: null },
        starts_at: {
          gt: now,
          lte: new Date(now.getTime() + REMINDER_HOURS * HOUR_MS),
        },
      },
      select: {
        id: true,
        status: true,
        starts_at: true,
        created_at: true,
        reminder_sent_at: true,
        user_id: true,
      },
      take: 100,
    });
    let sent = 0;
    for (const reservation of soon) {
      // Marca-se sempre (também as feitas em cima da hora), para não voltar a ver
      const { count } = await this.prisma.reservation.updateMany({
        where: { id: reservation.id, reminder_sent_at: null },
        data: { reminder_sent_at: now },
      });
      if (count && reminderDue(reservation, now)) {
        this.notifications.notify(reservation.id, 'reminder');
        sent++;
      }
    }
    return sent;
  }

  // ---------- Auxiliares ----------

  /** O restaurante, se aceitar reservas pela app. */
  private async findReservationStore(storeId: string) {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
      select: reservationStoreSelect,
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Restaurante não encontrado.'),
      );
    }
    if (!isRestaurantCategory(store.category) || !store.accepts_reservations) {
      throw new BadRequestException(
        errorBody(
          'reservations_unavailable',
          'Este restaurante não aceita reservas pela Coentros.',
        ),
      );
    }
    return store;
  }

  /** As regras do restaurante: pessoas por reserva, antecedência, dias e horário. */
  private assertCanBook(
    store: ReservationStore,
    startsAt: Date,
    partySize: number,
    now: Date,
  ) {
    if (partySize > store.max_party_size) {
      throw new BadRequestException(
        errorBody(
          'party_too_large',
          `Este restaurante aceita reservas até ${store.max_party_size} pessoas. Para grupos maiores, fale com o restaurante.`,
        ),
      );
    }
    const timeError = reservationTimeError(
      availabilityOf(store),
      startsAt,
      now,
      {
        notice_minutes: store.reservation_notice_minutes,
        days_ahead: store.reservation_days_ahead,
      },
    );
    if (timeError) {
      throw new BadRequestException(
        errorBody('reservation_time_unavailable', timeError),
      );
    }
  }

  /** Cabem `partySize` pessoas nessa meia hora (sem contar `exceptId`)? */
  private async assertCapacity(
    tx: Prisma.TransactionClient,
    store: ReservationStore,
    storeId: string,
    startsAt: Date,
    partySize: number,
    exceptId?: string,
  ) {
    if (store.reservation_slot_capacity == null) return;
    const booked = await tx.reservation.aggregate({
      where: {
        store_id: storeId,
        status: { in: ACTIVE_STATUSES },
        starts_at: { gte: slotStart(startsAt), lt: slotEnd(startsAt) },
        ...(exceptId && { id: { not: exceptId } }),
      },
      _sum: { party_size: true },
    });
    const message = capacityError(
      store.reservation_slot_capacity,
      booked._sum.party_size ?? 0,
      partySize,
    );
    if (message) {
      throw new ConflictException(errorBody('slot_full', message));
    }
  }

  private async ownStore(userId: string) {
    const store = await this.prisma.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    return store;
  }
}

/**
 * Uma reserva de cada vez por restaurante (até ao fim da transação): dois
 * pedidos para a mesma hora não passam os dois a lotação.
 */
async function lockStore(tx: Prisma.TransactionClient, storeId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${storeId}))`;
}
