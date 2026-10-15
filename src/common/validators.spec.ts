import { normalizePhone } from './validators';

describe('normalizePhone', () => {
  it.each([
    ['912345678', '+351912345678'],
    ['912 345 678', '+351912345678'],
    ['+351 912 345 678', '+351912345678'],
    ['00351912345678', '+351912345678'],
    ['+34 612 345 678', '+34612345678'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['12345', '812345678', '+351212345678', '+3519123', 'abc'])(
    'rejeita %s',
    (input) => {
      expect(normalizePhone(input)).toBeNull();
    },
  );
});
