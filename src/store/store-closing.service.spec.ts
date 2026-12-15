import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { StoreClosingService } from './store-closing.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StripeService } from '../stripe/stripe.service';
import { normalizeCarriers } from './shipping';
import { reviewerName, roundRating, withRatings } from './store-ratings';

const STORE = { id: 'store_1', name: 'Loja da Erica', stripe_account_id: null };

/** Um Prisma de mentira: cada teste diz o que as contagens devolvem. */
function makePrisma(counts: {
  open?: number;
  refunds?: number;
  upcoming?: number;
  history?: number;
  reservations?: number;
  inCarts?: { id: string; order_id: string }[];
}) {
  const orderStoreCount = jest
    .fn()
    // ensureNothingPending: pedidos em curso, depois reembolsos
    .mockResolvedValueOnce(counts.open ?? 0)
    .mockResolvedValueOnce(counts.refunds ?? 0)
    // na transação: o histórico
    .mockResolvedValueOnce(counts.history ?? 0);
  const reservationCount = jest
    .fn()
    .mockResolvedValueOnce(counts.upcoming ?? 0)
    .mockResolvedValueOnce(counts.reservations ?? 0);

  const tx = {
    orderStore: {
      count: orderStoreCount,
      findMany: jest.fn().mockResolvedValue(counts.inCarts ?? []),
      deleteMany: jest.fn(),
    },
    reservation: { count: reservationCount },
    product: {
      findMany: jest.fn().mockResolvedValue([{ id: 'prod_1' }]),
      updateMany: jest.fn(),
    },
    userFavorite: { deleteMany: jest.fn() },
    store: { delete: jest.fn(), update: jest.fn() },
    order: { update: jest.fn() },
  };
  const prisma = {
    ...tx,
    store: { ...tx.store, findUnique: jest.fn().mockResolvedValue(STORE) },
    $transaction: jest.fn((work: (t: typeof tx) => unknown) => work(tx)),
  };
  return { prisma, tx };
}

const stripeWith = (balance: unknown) =>
  ({
    getClient: () => ({ balance: { retrieve: jest.fn(balance as never) } }),
  }) as unknown as StripeService;

const NO_STRIPE = stripeWith(() => Promise.reject(new Error('não chamar')));

const service = (prisma: unknown, stripe = NO_STRIPE) =>
  new StoreClosingService(prisma as PrismaService, stripe);

describe('StoreClosingService.closeStore', () => {
  it('responde 404 a quem não tem loja', async () => {
    const { prisma } = makePrisma({});
    prisma.store.findUnique.mockResolvedValue(null);
    await expect(
      service(prisma).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('pede o nome da loja (sem contar maiúsculas nem espaços)', async () => {
    const { prisma } = makePrisma({});
    await expect(
      service(prisma).closeStore('user_1', 'outra loja'),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service(prisma).closeStore('user_1', '  loja da erica '),
    ).resolves.toEqual({ outcome: 'deleted' });
  });

  it('recusa com pedidos em curso, sem mexer em nada', async () => {
    const { prisma, tx } = makePrisma({ open: 2 });
    await expect(
      service(prisma).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toMatchObject({
      response: { code: 'store_has_open_orders' },
    });
    expect(tx.store.delete).not.toHaveBeenCalled();
    expect(tx.store.update).not.toHaveBeenCalled();
  });

  it('recusa com reembolsos por fazer ou reservas por vir', async () => {
    const refunds = makePrisma({ refunds: 1 }).prisma;
    await expect(
      service(refunds).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toMatchObject({
      response: { code: 'store_has_pending_refunds' },
    });

    const upcoming = makePrisma({ upcoming: 3 }).prisma;
    await expect(
      service(upcoming).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toMatchObject({
      response: { code: 'store_has_upcoming_reservations' },
    });
  });

  it('recusa com dinheiro na carteira, e não arrisca se o Stripe falhar', async () => {
    const withAccount = () => {
      const made = makePrisma({});
      made.prisma.store.findUnique.mockResolvedValue({
        ...STORE,
        stripe_account_id: 'acct_1',
      });
      return made.prisma;
    };

    const rich = stripeWith(() =>
      Promise.resolve({
        available: [{ amount: 0 }],
        pending: [{ amount: 1250 }],
      }),
    );
    await expect(
      service(withAccount(), rich).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toBeInstanceOf(ConflictException);

    const down = stripeWith(() => Promise.reject(new Error('timeout')));
    await expect(
      service(withAccount(), down).closeStore('user_1', 'Loja da Erica'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const empty = stripeWith(() =>
      Promise.resolve({ available: [{ amount: 0 }], pending: [] }),
    );
    await expect(
      service(withAccount(), empty).closeStore('user_1', 'Loja da Erica'),
    ).resolves.toEqual({ outcome: 'deleted' });
  });

  it('sem histórico, apaga de vez (e sai dos favoritos)', async () => {
    const { prisma, tx } = makePrisma({});
    await expect(
      service(prisma).closeStore('user_1', 'Loja da Erica'),
    ).resolves.toEqual({ outcome: 'deleted' });
    expect(tx.store.delete).toHaveBeenCalledWith({ where: { id: 'store_1' } });
    expect(tx.userFavorite.deleteMany).toHaveBeenCalled();
  });

  it('com histórico, encerra: sem dono, fora da montra, produtos inativos', async () => {
    const { prisma, tx } = makePrisma({ history: 4 });
    const now = new Date('2026-12-08T12:00:00Z');
    await expect(
      service(prisma).closeStore('user_1', 'Loja da Erica', now),
    ).resolves.toEqual({ outcome: 'closed' });

    expect(tx.store.delete).not.toHaveBeenCalled();
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { store_id: 'store_1' },
      data: { is_active: false },
    });
    const [[update]] = tx.store.update.mock.calls as [
      [{ data: Record<string, unknown> }],
    ];
    expect(update.data).toMatchObject({
      deleted_at: now,
      owner_id: null,
      temporarily_closed: true,
      accepts_reservations: false,
    });
  });

  it('tira a loja dos carrinhos e acerta os totais', async () => {
    const { prisma, tx } = makePrisma({
      inCarts: [
        { id: 'os_1', order_id: 'cart_1' },
        { id: 'os_2', order_id: 'cart_2' },
      ],
    });
    // recalculateOrderTotals lê o que sobrou de cada carrinho
    tx.orderStore.findMany
      .mockResolvedValueOnce([
        { id: 'os_1', order_id: 'cart_1' },
        { id: 'os_2', order_id: 'cart_2' },
      ])
      .mockResolvedValue([]);

    await service(prisma).closeStore('user_1', 'Loja da Erica');

    expect(tx.orderStore.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['os_1', 'os_2'] } },
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'cart_1' },
      data: { total: 0 },
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'cart_2' },
      data: { total: 0 },
    });
  });
});

describe('avaliações e transportadoras das lojas', () => {
  it('a média com uma casa decimal e o nome com a inicial', () => {
    expect(roundRating(4.25)).toBe(4.3);
    expect(roundRating(5)).toBe(5);
    expect(reviewerName('Ana', 'Silva')).toBe('Ana S.');
    expect(reviewerName(' Rui ', null)).toBe('Rui');
  });

  it('junta a média e o selo, sem mostrar o estado da carteira', async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ store_id: 'a', average: 4.666, total: 3 }]),
    };
    const [a, b] = await withRatings(prisma as never, [
      { id: 'a', wallet_status: 'VERIFIED' },
      { id: 'b', wallet_status: 'PENDING' },
    ]);
    expect(a).toEqual({ id: 'a', rating: 4.7, reviews: 3, verified: true });
    expect(b).toEqual({ id: 'b', rating: null, reviews: 0, verified: false });
  });

  it('guarda as transportadoras sem repetir e sempre com a DHL', () => {
    expect(normalizeCarriers(['dpd', 'ctt', 'dpd'])).toEqual([
      'dhl',
      'ctt',
      'dpd',
    ]);
    expect(normalizeCarriers([])).toEqual(['dhl']);
  });
});
