import {
  isForeignLocality,
  isPersonalNif,
  isSepaIban,
  isValidIban,
  isValidNif,
  normalizeIban,
  normalizePhone,
} from './validators';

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

describe('IBAN', () => {
  it('aceita IBANs com o dígito de controlo certo', () => {
    expect(isValidIban(normalizeIban('PT50 0002 0123 1234 5678 9015 4'))).toBe(
      true,
    );
    expect(isValidIban(normalizeIban('de89 3704 0044 0532 0130 00'))).toBe(
      true,
    );
  });

  it.each(['PT50000201231234567890155', 'PT5000020123', '12345', ''])(
    'rejeita %s',
    (input) => {
      expect(isValidIban(normalizeIban(input))).toBe(false);
    },
  );
});

describe('isValidNif', () => {
  it.each(['123456789', '999999990'])('aceita %s', (input) => {
    expect(isValidNif(input)).toBe(true);
  });

  it.each(['123456780', '12345678', 'abcdefghi'])('rejeita %s', (input) => {
    expect(isValidNif(input)).toBe(false);
  });
});

describe('isSepaIban', () => {
  it.each([
    'PT50000201231234567890154',
    'LT121000011101001000',
    'DE89370400440532013000',
  ])('aceita %s', (iban) => expect(isSepaIban(iban)).toBe(true));

  it.each(['AO06004400006729503010102', 'BR1800360305000010009795493C1'])(
    'recusa %s (fora da zona SEPA)',
    (iban) => expect(isSepaIban(iban)).toBe(false),
  );
});

describe('isPersonalNif', () => {
  it.each(['123456789', '234567899', '301234567', '451234567'])(
    'aceita o NIF pessoal %s',
    (nif) => expect(isPersonalNif(nif)).toBe(true),
  );

  it.each(['503504564', '600000000', '980000000', '701234567'])(
    'recusa o NIF de empresa %s',
    (nif) => expect(isPersonalNif(nif)).toBe(false),
  );
});

describe('isForeignLocality', () => {
  it.each([
    'Luanda',
    '  LUANDA ',
    'Kilamba Kiaxi',
    'Maputo, Moçambique',
    'Guiné-Bissau',
    'São Paulo',
    'Luanda - Angola',
    'Timor-Leste',
  ])('reconhece "%s" como fora de Portugal', (city) => {
    expect(isForeignLocality(city)).toBe(true);
  });

  it.each([
    'Lisboa',
    'Vila Nova de Gaia',
    'Montemor-o-Novo',
    'Praia da Vitória',
    'Belém',
    'Mindelo',
    'Salvador',
    'Póvoa de Varzim',
    'Angra do Heroísmo',
  ])('aceita "%s"', (city) => {
    expect(isForeignLocality(city)).toBe(false);
  });
});
