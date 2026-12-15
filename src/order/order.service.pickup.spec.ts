import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeliveryMode, OrderStatus } from '@prisma/client';

import { OrderService } from './order.service';
import { MAX_PICKUP_CODE_ATTEMPTS } from './pickup-code';
import { PrismaService } from '../prisma/prisma.service';

// "Cliente levantou": a loja só o marca com o código que o cliente mostra
describe('OrderService: levantar com o código', () => {
  const prisma = {
    store: { findUnique: jest.fn() },
    order: {
      findFirst: jest.fn<Promise<unknown>, [{ where: unknown }]>(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const service = new OrderService(
    prisma as unknown as PrismaService,
    { get: jest.fn() } as unknown as ConfigService,
  );
  const pickupOrder = (fields: Record<string, unknown> = {}) => ({
    id: 'order_1',
    pickup_code: '0427',
    pickup_code_attempts: 0,
    pickup_code_locked_until: null,
    ...fields,
  });
  const complete = (pickup_code?: string) =>
    service.updateStatusByStore('owner_1', 'order_1', {
      status: OrderStatus.COMPLETED,
      pickup_code,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.store.findUnique.mockResolvedValue({ id: 'store_1' });
    prisma.$transaction.mockResolvedValue({ id: 'order_1' });
  });

  it('procura só os levantamentos desta loja', async () => {
    prisma.order.findFirst.mockResolvedValue(pickupOrder());
    await complete('0427');
    expect(prisma.order.findFirst.mock.calls[0][0]).toMatchObject({
      where: {
        id: 'order_1',
        delivery_mode: DeliveryMode.PICKUP,
        order_stores: { some: { store_id: 'store_1' } },
      },
    });
  });

  it('com o código certo, segue para mudar o estado', async () => {
    prisma.order.findFirst.mockResolvedValue(pickupOrder());
    await expect(complete('0427')).resolves.toEqual({ id: 'order_1' });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('sem código, pede-o (e não muda nada)', async () => {
    prisma.order.findFirst.mockResolvedValue(pickupOrder());
    await expect(complete()).rejects.toMatchObject({
      response: { code: 'pickup_code_required' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('errado: grava a tentativa e diz quantas restam', async () => {
    prisma.order.findFirst.mockResolvedValue(pickupOrder());
    await expect(complete('1111')).rejects.toMatchObject({
      response: {
        code: 'pickup_code_invalid',
        message: expect.stringContaining('restam 4 tentativas') as string,
      },
    });
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'order_1' },
      data: { pickup_code_attempts: 1, pickup_code_locked_until: null },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('à última errada bloqueia (429), e bloqueado nem o certo passa', async () => {
    prisma.order.findFirst.mockResolvedValueOnce(
      pickupOrder({ pickup_code_attempts: MAX_PICKUP_CODE_ATTEMPTS - 1 }),
    );
    await expect(complete('1111')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { code: 'pickup_code_locked' },
    });

    prisma.order.findFirst.mockResolvedValueOnce(
      pickupOrder({
        pickup_code_locked_until: new Date(Date.now() + 10 * 60_000),
      }),
    );
    await expect(complete('0427')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('noutros estados (ex.: aceitar) não pede código', async () => {
    await service.updateStatusByStore('owner_1', 'order_1', {
      status: OrderStatus.PREPARING,
    });
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});
