import {
  dishDayError,
  isServedAt,
  normalizeDays,
  servedDaysPhrase,
} from './dish';

// 2026-11-27 é sexta-feira; em novembro Lisboa está em UTC+0.
const friday = new Date('2026-11-27T13:00:00Z');
const saturday = new Date('2026-11-28T13:00:00Z');

describe('pratos do dia', () => {
  it('arruma os dias pela ordem da semana; os 7 contam como todos os dias', () => {
    expect(normalizeDays(['sat', 'fri', 'sat'])).toEqual(['fri', 'sat']);
    expect(
      normalizeDays(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
    ).toEqual([]);
    expect(normalizeDays([])).toEqual([]);
  });

  it('um prato sem dias marcados serve-se sempre', () => {
    expect(isServedAt({ available_days: [] }, friday)).toBe(true);
  });

  it('um prato do dia só se serve nos dias marcados (em Lisboa)', () => {
    const cachupa = { available_days: ['sat'] };
    expect(isServedAt(cachupa, friday)).toBe(false);
    expect(isServedAt(cachupa, saturday)).toBe(true);
    // Sexta às 23:30 em Lisboa ainda é sexta; no verão, 23:30 UTC já é sábado
    expect(isServedAt(cachupa, new Date('2026-11-27T23:30:00Z'))).toBe(false);
    expect(isServedAt(cachupa, new Date('2026-07-03T23:30:00Z'))).toBe(true);
  });

  it('escreve os dias como se diz', () => {
    expect(servedDaysPhrase(['sat'])).toBe('ao sábado');
    expect(servedDaysPhrase(['sat', 'fri'])).toBe('à sexta e ao sábado');
    expect(servedDaysPhrase(['mon', 'wed', 'fri'])).toBe(
      'à segunda, à quarta e à sexta',
    );
  });

  it('explica ao cliente qual prato não se serve no dia do levantamento', () => {
    const items = [
      { name: 'Muamba', available_days: [] },
      { name: 'Cachupa rica', available_days: ['sat'] },
    ];
    expect(dishDayError(items, saturday)).toBeNull();
    expect(dishDayError(items, friday)).toBe(
      '"Cachupa rica" só se serve ao sábado. Escolha um levantamento nesse dia.',
    );
  });
});
