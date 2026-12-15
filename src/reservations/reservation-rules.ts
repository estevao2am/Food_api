import { ReservationStatus } from '@prisma/client';

import {
  type StoreAvailability,
  type WeeklyHours,
  WEEKDAYS,
  openingIntervals,
} from '../store/opening-hours';

// Regras das reservas de mesa (sem base de dados, para se testarem sozinhas).
//
// O cliente pede mesa (PENDING) e o restaurante confirma ou recusa
// (DECLINED); qualquer um cancela uma por vir (CANCELLED); o cliente pode
// alterar a hora ou as pessoas. Uma pendente a que ninguém respondeu acaba
// quando passa a hora (EXPIRED). Depois da hora, o restaurante marca se o
// cliente veio (COMPLETED) ou não (NO_SHOW).

const { PENDING, CONFIRMED, DECLINED, CANCELLED, COMPLETED, NO_SHOW } =
  ReservationStatus;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** As mesas reservam-se de meia em meia hora; a lotação conta-se assim. */
export const SLOT_MINUTES = 30;
const SLOT_MS = SLOT_MINUTES * MINUTE_MS;

// O que o restaurante escolhe (com estes valores por omissão)
export const NOTICE_OPTIONS = [30, 60, 120, 240, 1440] as const;
export const DAYS_AHEAD_OPTIONS = [7, 14, 30, 60, 90] as const;
export const DEFAULT_NOTICE_MINUTES = 60;
export const DEFAULT_DAYS_AHEAD = 30;
export const MAX_SLOT_CAPACITY = 500;

/** Reservas por vir (pendentes ou confirmadas) de um cliente num restaurante. */
export const MAX_ACTIVE_PER_STORE = 3;
export const MAX_NOTES_LENGTH = 300;
export const MAX_STATUS_NOTE_LENGTH = 200;
export const MAX_GUEST_NAME = 80;

/** O restaurante pode marcar a chegada a partir de meia hora antes. */
export const ARRIVAL_EARLY_MINUTES = 30;
/** E até 3 dias depois (para pôr em dia as do fim de semana). */
export const ARRIVAL_WINDOW_DAYS = 3;
/** Uma reserva registada pelo restaurante pode ser de agora (quem acabou de chegar). */
export const STORE_BOOKING_GRACE_MINUTES = 30;
export const STORE_BOOKING_MAX_DAYS = 365;

/** O lembrete vai umas horas antes, às reservas feitas com tempo. */
export const REMINDER_HOURS = 3;
/** Uma reserva feita menos de 4 h antes não leva lembrete (ainda está fresca). */
const REMINDER_MIN_LEAD_MS = (REMINDER_HOURS + 1) * HOUR_MS;

/** As que ainda contam: à espera de resposta, ou confirmadas. */
export const ACTIVE_STATUSES: ReservationStatus[] = [PENDING, CONFIRMED];

/** O que cada restaurante decide sobre as reservas. */
export type ReservationPolicy = {
  notice_minutes: number;
  days_ahead: number;
};

const DEFAULT_POLICY: ReservationPolicy = {
  notice_minutes: DEFAULT_NOTICE_MINUTES,
  days_ahead: DEFAULT_DAYS_AHEAD,
};

/** "30 minutos", "1 hora", "4 horas", "1 dia" */
export function noticeLabel(minutes: number) {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? 'dia' : 'dias'}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  }
  return `${minutes} minutos`;
}

/** A última mesa é 1 hora antes de fechar, para dar tempo de comer. */
export const MEAL_MINUTES = 60;

/**
 * Sem horário definido (aberto a qualquer hora), as mesas reservam-se das
 * 12:00 às 23:00: as mesmas horas que a web propõe.
 */
export const DEFAULT_RESERVATION_HOURS = Object.fromEntries(
  WEEKDAYS.map((day) => [day, [{ open: '12:00', close: '23:00' }]]),
) as WeeklyHours;

/** Mensagem de erro para a hora pedida, ou null se der. */
export function reservationTimeError(
  availability: StoreAvailability,
  startsAt: Date,
  now: Date = new Date(),
  policy: ReservationPolicy = DEFAULT_POLICY,
): string | null {
  if (startsAt.getTime() < now.getTime() + policy.notice_minutes * MINUTE_MS) {
    return `Escolha uma hora com pelo menos ${noticeLabel(policy.notice_minutes)} de antecedência.`;
  }
  if (startsAt.getTime() > now.getTime() + policy.days_ahead * DAY_MS) {
    return `Só se pode reservar até ${policy.days_ahead} dias antes.`;
  }
  const hours = availability.opening_hours
    ? availability
    : { ...availability, opening_hours: DEFAULT_RESERVATION_HOURS };
  // O período de abertura em que a hora cai (horário, folgas, encerramentos, pausa)
  const open = openingIntervals(hours, startsAt, 1)[0];
  if (!open || open.start > startsAt || startsAt >= open.end) {
    return 'O restaurante não está aberto a essa hora. Escolha outra.';
  }
  if (startsAt.getTime() + MEAL_MINUTES * MINUTE_MS > open.end.getTime()) {
    return 'Essa hora fica muito perto do fecho. Escolha uma hora até 1 hora antes de fechar.';
  }
  return null;
}

// ---------- Lotação ----------

/** A meia hora em que a reserva começa (é por meia hora que se conta a lotação). */
export const slotStart = (date: Date) =>
  new Date(Math.floor(date.getTime() / SLOT_MS) * SLOT_MS);

export const slotEnd = (date: Date) =>
  new Date(slotStart(date).getTime() + SLOT_MS);

/** Lugares livres nessa meia hora (null = o restaurante não pôs limite). */
export const seatsLeft = (capacity: number | null, bookedPeople: number) =>
  capacity == null ? null : Math.max(0, capacity - bookedPeople);

/** Mensagem se não cabem `partySize` pessoas nessa meia hora, senão null. */
export function capacityError(
  capacity: number | null,
  bookedPeople: number,
  partySize: number,
): string | null {
  const left = seatsLeft(capacity, bookedPeople);
  if (left === null || partySize <= left) return null;
  return left === 0
    ? 'Já não há mesa a essa hora. Escolha outra.'
    : `A essa hora só há lugar para ${left} ${left === 1 ? 'pessoa' : 'pessoas'}. Escolha outra hora ou menos pessoas.`;
}

// ---------- Restaurante ----------

export type StepError = { code: string; message: string };

const ANSWERS: ReservationStatus[] = [CONFIRMED, DECLINED];
const ARRIVALS: ReservationStatus[] = [COMPLETED, NO_SHOW];

/**
 * O que o restaurante pode fazer a cada reserva, e quando: responder às
 * pendentes e cancelar as confirmadas, antes da hora; marcar se o cliente
 * veio, de meia hora antes até 3 dias depois. null se puder.
 */
export function ownerStepError(
  reservation: { status: ReservationStatus; starts_at: Date },
  to: ReservationStatus,
  now: Date = new Date(),
): StepError | null {
  const { status, starts_at: startsAt } = reservation;
  const invalid = {
    code: 'invalid_reservation_step',
    message: 'Esta reserva já não pode mudar para esse estado.',
  };

  if (status === PENDING && ANSWERS.includes(to)) {
    return startsAt > now
      ? null
      : { code: 'reservation_past', message: 'Esta reserva já passou.' };
  }
  if (status === CONFIRMED && to === CANCELLED) {
    return startsAt > now
      ? null
      : {
          code: 'reservation_past',
          message:
            'Esta reserva já passou: marque se o cliente veio ou não veio.',
        };
  }
  if (status === CONFIRMED && ARRIVALS.includes(to)) {
    if (
      now.getTime() <
      startsAt.getTime() - ARRIVAL_EARLY_MINUTES * MINUTE_MS
    ) {
      return {
        code: 'arrival_too_early',
        message: `Só pode marcar a chegada a partir de ${ARRIVAL_EARLY_MINUTES} minutos antes da hora.`,
      };
    }
    if (now.getTime() > startsAt.getTime() + ARRIVAL_WINDOW_DAYS * DAY_MS) {
      return {
        code: 'arrival_too_late',
        message: 'Já passou o prazo para marcar esta reserva.',
      };
    }
    return null;
  }
  return invalid;
}

// ---------- Cliente ----------

/** O cliente desiste (ou altera) de uma reserva por vir, pendente ou confirmada. */
export const canCustomerCancel = (
  reservation: { status: ReservationStatus; starts_at: Date },
  now: Date = new Date(),
) =>
  ACTIVE_STATUSES.includes(reservation.status) && reservation.starts_at > now;

export const canCustomerChange = canCustomerCancel;

// ---------- Tarefas periódicas ----------

/** Pendente e já passou a hora: ninguém respondeu, acaba como EXPIRED. */
export const isExpired = (
  reservation: { status: ReservationStatus; starts_at: Date },
  now: Date = new Date(),
) => reservation.status === PENDING && reservation.starts_at <= now;

/**
 * Leva lembrete: confirmada, de alguém com conta, a menos de 3 horas, feita
 * com tempo (pelo menos 4 h antes) e ainda sem lembrete.
 */
export function reminderDue(
  reservation: {
    status: ReservationStatus;
    starts_at: Date;
    created_at: Date;
    reminder_sent_at: Date | null;
    user_id: string | null;
  },
  now: Date = new Date(),
) {
  const start = reservation.starts_at.getTime();
  return (
    reservation.status === CONFIRMED &&
    !!reservation.user_id &&
    !reservation.reminder_sent_at &&
    start > now.getTime() &&
    start - now.getTime() <= REMINDER_HOURS * HOUR_MS &&
    start - reservation.created_at.getTime() >= REMINDER_MIN_LEAD_MS
  );
}
