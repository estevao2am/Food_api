import { Prisma } from '@prisma/client';

import { endOfLisbonDay, isSoldOut } from '../product/dish';
import { releaseStock, reserveStock } from './order.helpers';

type Flags = { track_stock: boolean; sold_out_until: Date | null };

/** Um tx com os produtos indicados (por id). */
function fakeTx(products: Record<string, Flags>, updated = 1) {
  return {
    product: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(products[where.id] ?? null),
      ),
      updateMany: jest.fn(() => Promise.resolve({ count: updated })),
    },
  };
}
const asTx = (tx: ReturnType<typeof fakeTx>) =>
  tx as unknown as Prisma.TransactionClient;

const line = (id: string, quantity = 2) => ({
  product_id: id,
  quantity,
  product: { name: id },
});
const now = new Date('2026-11-24T12:00:00Z');

describe('reserveStock', () => {
  it('tira unidades só aos que as contam', async () => {
    const tx = fakeTx({
      bolo: { track_stock: true, sold_out_until: null },
      muamba: { track_stock: false, sold_out_until: null },
    });
    await reserveStock(asTx(tx), [line('bolo'), line('muamba')], now);
    expect(tx.product.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.product.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'bolo' }) as object,
      }),
    );
  });

  it('recusa um prato esgotado hoje', async () => {
    const tx = fakeTx({
      muamba: {
        track_stock: false,
        sold_out_until: new Date('2026-11-25T00:00:00Z'),
      },
    });
    await expect(
      reserveStock(asTx(tx), [line('muamba')], now),
    ).rejects.toMatchObject({ response: { code: 'product_sold_out' } });
  });

  it('continua a falhar quando falta stock', async () => {
    const tx = fakeTx({ bolo: { track_stock: true, sold_out_until: null } }, 0);
    await expect(
      reserveStock(asTx(tx), [line('bolo')], now),
    ).rejects.toMatchObject({ response: { code: 'out_of_stock' } });
  });
});

describe('releaseStock', () => {
  it('só devolve unidades aos que as contam', async () => {
    const tx = fakeTx({});
    await releaseStock(asTx(tx), [{ product_id: 'muamba', quantity: 2 }]);
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'muamba', track_stock: true },
      data: { stock: { increment: 2 } },
    });
  });
});

describe('esgotado hoje', () => {
  it('dura até à meia-noite de Lisboa (também na hora de verão)', () => {
    // Novembro: UTC+0
    expect(endOfLisbonDay(new Date('2026-11-24T22:30:00Z'))).toEqual(
      new Date('2026-11-25T00:00:00Z'),
    );
    // Julho: UTC+1, a meia-noite de Lisboa é às 23:00 UTC
    expect(endOfLisbonDay(new Date('2026-07-07T12:00:00Z'))).toEqual(
      new Date('2026-07-07T23:00:00Z'),
    );
  });

  it('acaba sozinho quando passa a hora', () => {
    const until = new Date('2026-11-25T00:00:00Z');
    expect(isSoldOut({ sold_out_until: until }, now)).toBe(true);
    expect(
      isSoldOut({ sold_out_until: until }, new Date('2026-11-25T08:00:00Z')),
    ).toBe(false);
    expect(isSoldOut({ sold_out_until: null }, now)).toBe(false);
  });
});
