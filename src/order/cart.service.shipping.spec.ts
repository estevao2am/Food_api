import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeliveryMode,
  PackageSize,
  PaymentMethod,
  type Prisma,
} from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { CartService } from './cart.service';
import type { CheckoutDto } from './dto/order';
import { SHIPPING_RATES } from './shipping';

const STORE_ID = '6f1c0b0e-5a43-4c4e-9a52-1b0f1c7d2a10';

const checkout = (overrides: Partial<CheckoutDto> = {}): CheckoutDto => ({
  store_id: STORE_ID,
  delivery_mode: DeliveryMode.SHIPPING,
  payment_method: PaymentMethod.ONLINE,
  delivery_address: 'Rua das Flores, 10, 4050-262 Porto',
  ...overrides,
});

describe('CartService: portes', () => {
  const prisma = {
    $transaction: jest.fn(),
    store: { findUnique: jest.fn() },
    orderItem: { findMany: jest.fn() },
  };
  const service = new CartService(
    prisma as unknown as PrismaService,
    new ConfigService({}),
  );

  // O cálculo do checkout (privado): a mesma conta da cotação, com as regras
  // da transportadora e dos portes que o cliente viu
  const shippingFor = (
    data: CheckoutDto,
    items = [{ quantity: 1, product: { package_size: PackageSize.SMALL } }],
    store: { address: string | null; shipping_carriers: string[] } = {
      address: 'Rua X, 1100-001 Lisboa',
      shipping_carriers: [],
    },
  ) =>
    (
      service as unknown as {
        shippingFor: (
          s: typeof store,
          postalCode: string,
          i: typeof items,
          d: CheckoutDto,
        ) => { fee: number; carrier: string; packageSize: PackageSize };
      }
    ).shippingFor(store, '4050-262', items, data);

  beforeEach(() => jest.resetAllMocks());

  it('sem código postal (nem na morada), recusa antes de mexer no carrinho', async () => {
    await expect(
      service.checkout(
        'user_1',
        checkout({ delivery_address: 'Rua sem código' }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'postal_code_required' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('calcula os portes do tamanho e da rota, com a predefinida', () => {
    expect(shippingFor(checkout())).toEqual({
      fee: SHIPPING_RATES.mainland.SMALL,
      carrier: 'dhl',
      packageSize: PackageSize.SMALL,
    });
  });

  it('fica com a transportadora escolhida, se faz a rota', () => {
    expect(shippingFor(checkout({ shipping_carrier: 'ctt' })).carrier).toBe(
      'ctt',
    );
  });

  it('recusa uma transportadora que a loja não tem', () => {
    expect(() =>
      shippingFor(checkout({ shipping_carrier: 'dpd' }), undefined, {
        address: 'Rua X, 1100-001 Lisboa',
        shipping_carriers: ['dhl', 'ctt'],
      }),
    ).toThrow(BadRequestException);
  });

  it('se os portes que o cliente viu já não são os mesmos, não cobra', () => {
    expect(() =>
      shippingFor(checkout({ expected_delivery_fee: 399 }), [
        { quantity: 3, product: { package_size: PackageSize.SMALL } },
      ]),
    ).toThrow(ConflictException);
  });

  it('com os portes certos, segue', () => {
    const fee = SHIPPING_RATES.mainland.MEDIUM;
    expect(
      shippingFor(checkout({ expected_delivery_fee: fee }), [
        { quantity: 3, product: { package_size: PackageSize.SMALL } },
      ]).fee,
    ).toBe(fee);
  });

  describe('shippingQuote', () => {
    it('usa o que o cliente tem no carrinho desta loja', async () => {
      prisma.store.findUnique.mockResolvedValue({
        address: 'Rua X, 1100-001 Lisboa',
        category: 'Mercearia',
        shipping_carriers: [],
      });
      prisma.orderItem.findMany.mockResolvedValue([
        { quantity: 1, product: { package_size: PackageSize.LARGE } },
      ]);

      const quote = await service.shippingQuote('user_1', STORE_ID, '9000-018');

      const where = (
        prisma.orderItem.findMany.mock.calls as [
          { where: Prisma.OrderItemWhereInput },
        ][]
      )[0][0].where;
      expect(where).toEqual({
        order_store: {
          store_id: STORE_ID,
          order: { user_id: 'user_1', status: 'CART' },
        },
      });
      expect(quote).toMatchObject({
        route: 'islands',
        package_size: PackageSize.LARGE,
        delivery_fee: SHIPPING_RATES.islands.LARGE,
        carriers: ['dhl', 'ctt'],
      });
    });

    it('nos restaurantes não há envio', async () => {
      prisma.store.findUnique.mockResolvedValue({
        address: null,
        category: 'Restaurante',
        shipping_carriers: [],
      });
      await expect(
        service.shippingQuote('user_1', STORE_ID, '1000-001'),
      ).rejects.toMatchObject({ response: { code: 'shipping_not_available' } });
    });
  });
});
