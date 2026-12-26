import { PackageSize } from '@prisma/client';

import {
  SHIPPING_RATES,
  carriersFor,
  orderPackageSize,
  postalCodeIn,
  quoteShipping,
  regionFromPostalCode,
  regionFromText,
  routeOf,
} from './shipping';

const { SMALL, MEDIUM, LARGE } = PackageSize;
const items = (...lines: [PackageSize, number][]) =>
  lines.map(([package_size, quantity]) => ({ package_size, quantity }));

describe('orderPackageSize', () => {
  it.each([
    ['1 pequeno', items([SMALL, 1]), SMALL],
    ['2 pequenos', items([SMALL, 2]), SMALL],
    ['3 pequenos', items([SMALL, 3]), MEDIUM],
    ['4 pequenos', items([SMALL, 4]), MEDIUM],
    ['5 pequenos', items([SMALL, 5]), LARGE],
    ['1 médio', items([MEDIUM, 1]), MEDIUM],
    ['2 médios', items([MEDIUM, 2]), MEDIUM],
    ['3 médios', items([MEDIUM, 3]), LARGE],
    ['1 pequeno e 1 médio', items([SMALL, 1], [MEDIUM, 1]), MEDIUM],
    ['1 grande', items([LARGE, 1]), LARGE],
    ['muitos grandes (não há maior)', items([LARGE, 9]), LARGE],
    ['carrinho vazio', [], SMALL],
  ])('%s → %s', (_, lines, expected) => {
    expect(orderPackageSize(lines)).toBe(expected);
  });
});

describe('regiões e rota', () => {
  it('pelo código postal', () => {
    expect(regionFromPostalCode('1000-001')).toBe('continente');
    expect(regionFromPostalCode('8900-100')).toBe('continente');
    expect(regionFromPostalCode('9000-018')).toBe('madeira');
    expect(regionFromPostalCode('9499-999')).toBe('madeira');
    expect(regionFromPostalCode('9500-150')).toBe('acores');
  });

  it('encontra o código postal numa morada completa', () => {
    expect(postalCodeIn('Rua A, 12, 4000-322 Porto')).toBe('4000-322');
    expect(postalCodeIn('Rua sem código')).toBeNull();
    expect(postalCodeIn(null)).toBeNull();
  });

  it('a morada da loja: pelo código postal, senão pela localidade', () => {
    expect(regionFromText('Av. Arriaga 10, 9000-064 Funchal')).toBe('madeira');
    expect(regionFromText('Rua X, Ponta Delgada')).toBe('acores');
    expect(regionFromText('Rua Y, Câmara de Lobos')).toBe('madeira');
    expect(regionFromText(null)).toBe('continente');
  });

  it('com ilhas é qualquer rota que não seja só no continente', () => {
    expect(routeOf('continente', 'continente')).toBe('mainland');
    expect(routeOf('continente', 'acores')).toBe('islands');
    expect(routeOf('madeira', 'continente')).toBe('islands');
    expect(routeOf('madeira', 'madeira')).toBe('islands');
  });
});

describe('carriersFor', () => {
  it('loja sem escolha: todas as que fazem a rota, a predefinida primeiro', () => {
    expect(carriersFor([], 'continente', 'continente')).toEqual([
      'dhl',
      'ctt',
      'dpd',
    ]);
    expect(carriersFor([], 'continente', 'acores')).toEqual(['ctt']);
    expect(carriersFor([], 'continente', 'madeira')).toEqual(['dhl', 'ctt']);
  });

  it('só as da loja, e a predefinida sempre', () => {
    expect(carriersFor(['dhl', 'dpd'], 'continente', 'continente')).toEqual([
      'dhl',
      'dpd',
    ]);
    expect(carriersFor(['dhl'], 'continente', 'acores')).toEqual([]);
  });
});

describe('quoteShipping', () => {
  it('o preço é o do tamanho e da rota', () => {
    const quote = quoteShipping({
      storeAddress: 'Rua X, 1100-001 Lisboa',
      storeCarriers: [],
      postalCode: '9500-150',
      items: items([SMALL, 3]),
    });

    expect(quote).toEqual({
      from: 'continente',
      to: 'acores',
      route: 'islands',
      package_size: MEDIUM,
      delivery_fee: SHIPPING_RATES.islands.MEDIUM,
      carriers: ['ctt'],
    });
  });
});
