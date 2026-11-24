import {
  type StoreAvailability,
  type WeeklyHours,
  isOpenAt,
  lisbonTime,
  nextOpening,
  openingIntervals,
  storeStatus,
  upcomingClosures,
  validateClosures,
  validateWeeklyHours,
} from './opening-hours';

// Novembro: Lisboa está em UTC+0, por isso a hora local é a hora UTC.
// 2026-11-23 é segunda-feira, 2026-11-24 terça.
const at = (iso: string) => new Date(iso);

const lunchAndDinner = [
  { open: '12:00', close: '15:00' },
  { open: '19:00', close: '23:00' },
];

/** Restaurante: folga à segunda; almoço e jantar com pausa a meio. */
const restaurant: WeeklyHours = {
  mon: [],
  tue: lunchAndDinner,
  wed: lunchAndDinner,
  thu: lunchAndDinner,
  fri: lunchAndDinner,
  sat: lunchAndDinner,
  sun: lunchAndDinner,
};

/** Bar: fecha às 02:00 de sexta e sábado; de sábado para domingo sem parar. */
const bar: WeeklyHours = {
  mon: [],
  tue: [],
  wed: [],
  thu: [],
  fri: [{ open: '20:00', close: '02:00' }],
  sat: [{ open: '20:00', close: '00:00' }],
  sun: [{ open: '00:00', close: '03:00' }],
};

const store = (extra: StoreAvailability = {}): StoreAvailability => ({
  opening_hours: restaurant,
  ...extra,
});

describe('storeStatus', () => {
  it('aberta ao almoço: fecha às 15:00', () => {
    expect(storeStatus(store(), at('2026-11-24T13:00:00Z'))).toEqual({
      open: true,
      reason: 'hours',
      closesAt: at('2026-11-24T15:00:00Z'),
    });
  });

  it('na pausa entre almoço e jantar: abre às 19:00', () => {
    expect(storeStatus(store(), at('2026-11-24T16:30:00Z'))).toEqual({
      open: false,
      reason: 'hours',
      opensAt: at('2026-11-24T19:00:00Z'),
    });
  });

  it('depois de fechar: abre no dia seguinte', () => {
    const status = storeStatus(store(), at('2026-11-24T23:30:00Z'));
    expect(status).toMatchObject({
      open: false,
      opensAt: at('2026-11-25T12:00:00Z'),
    });
  });

  it('domingo à noite: salta a segunda de folga e abre na terça', () => {
    const status = storeStatus(store(), at('2026-11-22T23:30:00Z'));
    expect(status).toMatchObject({
      open: false,
      opensAt: at('2026-11-24T12:00:00Z'),
    });
  });

  it('às 15:00 em ponto já está fechada (o fecho não conta)', () => {
    expect(storeStatus(store(), at('2026-11-24T15:00:00Z')).open).toBe(false);
    expect(storeStatus(store(), at('2026-11-24T14:59:00Z')).open).toBe(true);
  });

  it('bar depois da meia-noite: aberto até às 02:00 de sábado', () => {
    // 2026-11-28 é sábado
    expect(
      storeStatus({ opening_hours: bar }, at('2026-11-28T01:00:00Z')),
    ).toEqual({
      open: true,
      reason: 'hours',
      closesAt: at('2026-11-28T02:00:00Z'),
    });
    expect(
      storeStatus({ opening_hours: bar }, at('2026-11-28T03:00:00Z')),
    ).toMatchObject({ open: false, opensAt: at('2026-11-28T20:00:00Z') });
  });

  it('de sábado para domingo sem parar: fecha às 03:00 de domingo', () => {
    expect(
      storeStatus({ opening_hours: bar }, at('2026-11-28T23:00:00Z')),
    ).toEqual({
      open: true,
      reason: 'hours',
      closesAt: at('2026-11-29T03:00:00Z'),
    });
  });

  it('sem horário definido: sempre aberta', () => {
    expect(
      storeStatus({ opening_hours: null }, at('2026-11-24T04:00:00Z')),
    ).toEqual({ open: true, reason: 'always' });
  });

  it('pausa do dono: fechada até à hora marcada', () => {
    const status = storeStatus(
      store({ paused_until: '2026-11-24T13:30:00Z' }),
      at('2026-11-24T13:00:00Z'),
    );
    expect(status).toEqual({
      open: false,
      reason: 'paused',
      until: at('2026-11-24T13:30:00Z'),
      opensAt: at('2026-11-24T13:30:00Z'),
    });
  });

  it('pausa que acaba depois do fecho: volta a abrir ao jantar', () => {
    const status = storeStatus(
      store({ paused_until: '2026-11-24T15:30:00Z' }),
      at('2026-11-24T14:50:00Z'),
    );
    expect(status).toMatchObject({
      reason: 'paused',
      opensAt: at('2026-11-24T19:00:00Z'),
    });
  });

  it('pausa que já passou não conta', () => {
    const status = storeStatus(
      store({ paused_until: '2026-11-24T12:30:00Z' }),
      at('2026-11-24T13:00:00Z'),
    );
    expect(status.open).toBe(true);
  });

  it('fechada até reabrir: sem data de abertura', () => {
    const s = store({ temporarily_closed: true });
    expect(storeStatus(s, at('2026-11-24T13:00:00Z'))).toEqual({
      open: false,
      reason: 'temporarily_closed',
    });
    expect(nextOpening(s, at('2026-11-24T13:00:00Z'))).toBeNull();
  });

  it('encerramento no Natal: abre a 27 de dezembro', () => {
    const closure = { from: '2026-12-24', to: '2026-12-26', reason: 'Natal' };
    const status = storeStatus(
      store({ closures: [closure] }),
      at('2026-12-25T13:00:00Z'),
    );
    expect(status).toEqual({
      open: false,
      reason: 'closure',
      closure,
      opensAt: at('2026-12-27T12:00:00Z'),
    });
  });

  it('encerramento numa loja sem horário: abre à meia-noite do dia seguinte', () => {
    const status = storeStatus(
      {
        opening_hours: null,
        closures: [{ from: '2026-11-24', to: '2026-11-24' }],
      },
      at('2026-11-24T10:00:00Z'),
    );
    expect(status).toMatchObject({
      reason: 'closure',
      opensAt: at('2026-11-25T00:00:00Z'),
    });
  });

  it('encerramento longo: encontra a abertura semanas depois', () => {
    const status = storeStatus(
      store({ closures: [{ from: '2026-11-24', to: '2027-01-10' }] }),
      at('2026-11-24T13:00:00Z'),
    );
    // 2027-01-11 é segunda (folga): abre na terça, dia 12
    expect(status).toMatchObject({
      reason: 'closure',
      opensAt: at('2027-01-12T12:00:00Z'),
    });
  });
});

describe('hora de Lisboa', () => {
  it('no inverno é UTC; no verão, UTC+1', () => {
    expect(lisbonTime('2026-01-15', 12 * 60)).toEqual(
      at('2026-01-15T12:00:00Z'),
    );
    expect(lisbonTime('2026-07-01', 12 * 60)).toEqual(
      at('2026-07-01T11:00:00Z'),
    );
  });

  it('no dia da mudança para a hora de verão, as horas certas', () => {
    // 29/03/2026: às 01:00 passa a 02:00. Aberto das 10:00 às 20:00 locais.
    const s: StoreAvailability = {
      opening_hours: {
        ...restaurant,
        sun: [{ open: '10:00', close: '20:00' }],
      },
    };
    expect(storeStatus(s, at('2026-03-29T09:30:00Z'))).toEqual({
      open: true,
      reason: 'hours',
      closesAt: at('2026-03-29T19:00:00Z'),
    });
    expect(storeStatus(s, at('2026-03-29T08:30:00Z'))).toMatchObject({
      open: false,
      opensAt: at('2026-03-29T09:00:00Z'),
    });
  });
});

describe('isOpenAt / openingIntervals', () => {
  it('serve para validar a hora de levantamento', () => {
    expect(isOpenAt(store(), at('2026-11-24T19:30:00Z'))).toBe(true);
    expect(isOpenAt(store(), at('2026-11-24T17:00:00Z'))).toBe(false);
    expect(isOpenAt(store(), at('2026-11-23T13:00:00Z'))).toBe(false); // segunda
  });

  it('a pausa corta o início do período', () => {
    const intervals = openingIntervals(
      store({ paused_until: '2026-11-24T13:30:00Z' }),
      at('2026-11-24T13:00:00Z'),
      1,
    );
    expect(intervals[0]).toEqual({
      start: at('2026-11-24T13:30:00Z'),
      end: at('2026-11-24T15:00:00Z'),
    });
  });
});

describe('validateWeeklyHours', () => {
  it('aceita um horário com pausas e o que passa da meia-noite', () => {
    expect(validateWeeklyHours(restaurant)).toBeNull();
    expect(validateWeeklyHours(bar)).toBeNull();
  });

  it('recusa períodos sobrepostos', () => {
    expect(
      validateWeeklyHours({
        ...restaurant,
        tue: [
          { open: '12:00', close: '16:00' },
          { open: '15:00', close: '20:00' },
        ],
      }),
    ).toMatch(/sobrepor/);
  });

  it('recusa um período da véspera que entra no dia seguinte', () => {
    expect(
      validateWeeklyHours({
        ...bar,
        sat: [{ open: '01:00', close: '05:00' }],
      }),
    ).toMatch(/meia-noite/);
  });

  it('recusa horas mal escritas, dias em falta e períodos a mais', () => {
    expect(
      validateWeeklyHours({
        ...restaurant,
        tue: [{ open: '9:00', close: '13:00' }],
      }),
    ).toMatch(/HH:MM/);
    const missing: Partial<WeeklyHours> = { ...restaurant };
    delete missing.sun;
    expect(validateWeeklyHours(missing)).toMatch(/7 dias/);
    expect(
      validateWeeklyHours({
        ...restaurant,
        tue: [
          { open: '08:00', close: '09:00' },
          { open: '10:00', close: '11:00' },
          { open: '12:00', close: '13:00' },
          { open: '14:00', close: '15:00' },
        ],
      }),
    ).toMatch(/No máximo 3/);
  });
});

describe('validateClosures / upcomingClosures', () => {
  it('valida as datas', () => {
    expect(
      validateClosures([{ from: '2026-12-24', to: '2026-12-26' }]),
    ).toBeNull();
    expect(
      validateClosures([{ from: '2026-12-26', to: '2026-12-24' }]),
    ).toMatch(/antes de começar/);
    expect(
      validateClosures([{ from: '2026-02-30', to: '2026-03-01' }]),
    ).toMatch(/AAAA-MM-DD/);
  });

  it('esquece os encerramentos que já passaram', () => {
    expect(
      upcomingClosures(
        [
          { from: '2026-12-24', to: '2026-12-26' },
          { from: '2026-08-01', to: '2026-08-15' },
        ],
        at('2026-11-24T10:00:00Z'),
      ),
    ).toEqual([{ from: '2026-12-24', to: '2026-12-26' }]);
  });
});
