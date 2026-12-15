import { ReservationStatus } from '@prisma/client';

import type { StoreAvailability, WeeklyHours } from '../store/opening-hours';
import {
  canCustomerCancel,
  capacityError,
  isExpired,
  noticeLabel,
  ownerStepError,
  reminderDue,
  reservationTimeError,
  seatsLeft,
  slotStart,
} from './reservation-rules';

// Novembro: Lisboa está em UTC+0. 2026-11-24 é terça-feira.
const at = (iso: string) => new Date(iso);
const dinner = [{ open: '19:00', close: '23:00' }];
const hours: WeeklyHours = {
  mon: [],
  tue: dinner,
  wed: dinner,
  thu: dinner,
  fri: dinner,
  sat: dinner,
  sun: dinner,
};
const restaurant: StoreAvailability = { opening_hours: hours };
const now = at('2026-11-24T10:00:00Z');
const { PENDING, CONFIRMED, DECLINED, CANCELLED, COMPLETED, NO_SHOW } =
  ReservationStatus;

describe('reservationTimeError', () => {
  it('aceita uma hora dentro do horário', () => {
    expect(
      reservationTimeError(restaurant, at('2026-11-24T20:00:00Z'), now),
    ).toBeNull();
  });

  it('pede a antecedência do restaurante (1 hora, por omissão)', () => {
    const soon = at('2026-11-24T10:30:00Z');
    expect(reservationTimeError(restaurant, soon, now)).toMatch(/1 hora/);
    // Com 1 dia de antecedência, hoje à noite já não dá
    expect(
      reservationTimeError(restaurant, at('2026-11-24T20:00:00Z'), now, {
        notice_minutes: 1440,
        days_ahead: 30,
      }),
    ).toMatch(/1 dia de antecedência/);
  });

  it('só aceita até aos dias que o restaurante escolheu (30, por omissão)', () => {
    expect(
      reservationTimeError(restaurant, at('2026-12-27T20:00:00Z'), now),
    ).toMatch(/30 dias/);
    expect(
      reservationTimeError(restaurant, at('2026-12-27T20:00:00Z'), now, {
        notice_minutes: 60,
        days_ahead: 60,
      }),
    ).toBeNull();
  });

  it('recusa horas fora do horário, dias de folga e encerramentos', () => {
    // Terça às 16:00: só abre às 19:00
    expect(
      reservationTimeError(restaurant, at('2026-11-24T16:00:00Z'), now),
    ).toMatch(/não está aberto/);
    // Segunda: folga
    expect(
      reservationTimeError(restaurant, at('2026-11-30T20:00:00Z'), now),
    ).toMatch(/não está aberto/);
    // Encerrado nesse dia
    const closed = {
      ...restaurant,
      closures: [{ from: '2026-11-25', to: '2026-11-25' }],
    };
    expect(
      reservationTimeError(closed, at('2026-11-25T20:00:00Z'), now),
    ).toMatch(/não está aberto/);
  });

  it('a última mesa é 1 hora antes de fechar', () => {
    // Fecha às 23:00: 22:00 ainda dá, 22:30 já não
    expect(
      reservationTimeError(restaurant, at('2026-11-24T22:00:00Z'), now),
    ).toBeNull();
    expect(
      reservationTimeError(restaurant, at('2026-11-24T22:30:00Z'), now),
    ).toMatch(/perto do fecho/);
  });

  it('sem horário definido, reserva-se das 12:00 às 23:00 (como a web propõe)', () => {
    const anyTime: StoreAvailability = { opening_hours: null };
    expect(
      reservationTimeError(anyTime, at('2026-11-24T13:00:00Z'), now),
    ).toBeNull();
    expect(
      reservationTimeError(anyTime, at('2026-11-25T04:00:00Z'), now),
    ).toMatch(/não está aberto/);
    expect(
      reservationTimeError(anyTime, at('2026-11-24T22:30:00Z'), now),
    ).toMatch(/perto do fecho/);
  });

  it('escreve a antecedência por extenso', () => {
    expect(noticeLabel(30)).toBe('30 minutos');
    expect(noticeLabel(60)).toBe('1 hora');
    expect(noticeLabel(240)).toBe('4 horas');
    expect(noticeLabel(1440)).toBe('1 dia');
  });
});

describe('lotação por meia hora', () => {
  it('conta a meia hora em que a reserva começa', () => {
    expect(slotStart(at('2026-11-24T20:14:00Z'))).toEqual(
      at('2026-11-24T20:00:00Z'),
    );
    expect(slotStart(at('2026-11-24T20:30:00Z'))).toEqual(
      at('2026-11-24T20:30:00Z'),
    );
  });

  it('deixa entrar enquanto houver lugar, e diz quantos sobram', () => {
    expect(seatsLeft(null, 50)).toBeNull();
    expect(capacityError(null, 50, 8)).toBeNull();
    expect(seatsLeft(20, 16)).toBe(4);
    expect(capacityError(20, 16, 4)).toBeNull();
    expect(capacityError(20, 16, 5)).toMatch(/só há lugar para 4 pessoas/);
    expect(capacityError(20, 20, 1)).toMatch(/Já não há mesa/);
  });
});

describe('passos do restaurante', () => {
  const later = at('2026-11-24T20:00:00Z');
  const pending = { status: PENDING, starts_at: later };
  const confirmed = { status: CONFIRMED, starts_at: later };

  it('responde às pendentes e cancela as confirmadas, antes da hora', () => {
    expect(ownerStepError(pending, CONFIRMED, now)).toBeNull();
    expect(ownerStepError(pending, DECLINED, now)).toBeNull();
    expect(ownerStepError(confirmed, CANCELLED, now)).toBeNull();
    // Depois da hora, já não
    const after = at('2026-11-24T21:00:00Z');
    expect(ownerStepError(pending, CONFIRMED, after)?.code).toBe(
      'reservation_past',
    );
    expect(ownerStepError(confirmed, CANCELLED, after)?.code).toBe(
      'reservation_past',
    );
  });

  it('marca se o cliente veio de meia hora antes até 3 dias depois', () => {
    expect(ownerStepError(confirmed, COMPLETED, now)?.code).toBe(
      'arrival_too_early',
    );
    expect(
      ownerStepError(confirmed, COMPLETED, at('2026-11-24T19:35:00Z')),
    ).toBeNull();
    expect(
      ownerStepError(confirmed, NO_SHOW, at('2026-11-26T12:00:00Z')),
    ).toBeNull();
    expect(
      ownerStepError(confirmed, NO_SHOW, at('2026-11-28T12:00:00Z'))?.code,
    ).toBe('arrival_too_late');
    // Só as confirmadas
    expect(
      ownerStepError(pending, COMPLETED, at('2026-11-24T20:10:00Z'))?.code,
    ).toBe('invalid_reservation_step');
  });

  it('não dá passos sem sentido', () => {
    expect(ownerStepError(confirmed, DECLINED, now)?.code).toBe(
      'invalid_reservation_step',
    );
    expect(
      ownerStepError({ status: DECLINED, starts_at: later }, CONFIRMED, now)
        ?.code,
    ).toBe('invalid_reservation_step');
    expect(
      ownerStepError({ status: CANCELLED, starts_at: later }, CONFIRMED, now)
        ?.code,
    ).toBe('invalid_reservation_step');
  });
});

describe('cliente', () => {
  it('só desiste (ou altera) das que ainda estão por vir', () => {
    const later = at('2026-11-24T20:00:00Z');
    expect(canCustomerCancel({ status: PENDING, starts_at: later }, now)).toBe(
      true,
    );
    expect(
      canCustomerCancel({ status: CONFIRMED, starts_at: later }, now),
    ).toBe(true);
    expect(canCustomerCancel({ status: DECLINED, starts_at: later }, now)).toBe(
      false,
    );
    expect(
      canCustomerCancel(
        { status: CONFIRMED, starts_at: at('2026-11-23T20:00:00Z') },
        now,
      ),
    ).toBe(false);
  });
});

describe('tarefas periódicas', () => {
  it('uma pendente acaba quando passa a hora', () => {
    expect(
      isExpired(
        { status: PENDING, starts_at: at('2026-11-24T09:59:00Z') },
        now,
      ),
    ).toBe(true);
    expect(
      isExpired(
        { status: PENDING, starts_at: at('2026-11-24T20:00:00Z') },
        now,
      ),
    ).toBe(false);
    expect(
      isExpired(
        { status: CONFIRMED, starts_at: at('2026-11-24T09:59:00Z') },
        now,
      ),
    ).toBe(false);
  });

  it('o lembrete vai 3 horas antes, às feitas com tempo', () => {
    const base = {
      status: CONFIRMED,
      starts_at: at('2026-11-24T12:00:00Z'),
      created_at: at('2026-11-20T12:00:00Z'),
      reminder_sent_at: null,
      user_id: 'u1',
    };
    expect(reminderDue(base, now)).toBe(true);
    // Ainda faltam mais de 3 horas
    expect(reminderDue(base, at('2026-11-24T08:00:00Z'))).toBe(false);
    // Já foi, ou é de alguém sem conta, ou foi feita há pouco
    expect(reminderDue({ ...base, reminder_sent_at: now }, now)).toBe(false);
    expect(reminderDue({ ...base, user_id: null }, now)).toBe(false);
    expect(
      reminderDue({ ...base, created_at: at('2026-11-24T09:30:00Z') }, now),
    ).toBe(false);
    // Pendentes não levam lembrete
    expect(reminderDue({ ...base, status: PENDING }, now)).toBe(false);
  });
});
