import {
  MAX_PICKUP_CODE_ATTEMPTS,
  PICKUP_CODE_LOCK_MS,
  checkPickupCode,
  newPickupCode,
} from './pickup-code';

const NOW = new Date('2026-12-08T18:00:00Z');
const order = (
  fields: Partial<Parameters<typeof checkPickupCode>[0]> = {},
) => ({
  pickup_code: '0427',
  pickup_code_attempts: 0,
  pickup_code_locked_until: null,
  ...fields,
});

describe('código de levantamento', () => {
  it('newPickupCode: sempre 4 algarismos (com zeros à esquerda)', () => {
    for (let i = 0; i < 200; i++) expect(newPickupCode()).toMatch(/^\d{4}$/);
  });

  it('aceita o código certo', () => {
    expect(checkPickupCode(order(), '0427', NOW)).toEqual({ result: 'ok' });
  });

  it('pedidos de antes do código passam sem ele', () => {
    expect(
      checkPickupCode(order({ pickup_code: null }), undefined, NOW),
    ).toEqual({ result: 'ok' });
  });

  it('sem código, pede-o (não conta como tentativa)', () => {
    expect(checkPickupCode(order(), undefined, NOW)).toEqual({
      result: 'missing',
    });
  });

  it('errado: conta a tentativa e diz quantas faltam', () => {
    expect(
      checkPickupCode(order({ pickup_code_attempts: 1 }), '1111', NOW),
    ).toEqual({
      result: 'wrong',
      attempts: 2,
      attemptsLeft: MAX_PICKUP_CODE_ATTEMPTS - 2,
      lockUntil: null,
    });
  });

  it('à última tentativa errada, bloqueia 15 minutos e volta a contar do zero', () => {
    const check = checkPickupCode(
      order({ pickup_code_attempts: MAX_PICKUP_CODE_ATTEMPTS - 1 }),
      '1111',
      NOW,
    );
    expect(check).toEqual({
      result: 'wrong',
      attempts: 0,
      attemptsLeft: 0,
      lockUntil: new Date(NOW.getTime() + PICKUP_CODE_LOCK_MS),
    });
  });

  it('bloqueado: nem o código certo passa até acabar o tempo', () => {
    const locked = order({
      pickup_code_locked_until: new Date(NOW.getTime() + 4.5 * 60_000),
    });
    expect(checkPickupCode(locked, '0427', NOW)).toEqual({
      result: 'locked',
      minutesLeft: 5,
    });
  });

  it('depois do bloqueio, volta a aceitar e a contar (e tira o bloqueio velho)', () => {
    const expired = order({
      pickup_code_locked_until: new Date(NOW.getTime() - 60_000),
    });
    expect(checkPickupCode(expired, '0427', NOW)).toEqual({ result: 'ok' });
    expect(checkPickupCode(expired, '9999', NOW)).toMatchObject({
      result: 'wrong',
      attempts: 1,
      lockUntil: null,
    });
  });
});
