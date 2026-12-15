import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

// A avaliação de uma loja: a média das notas (1 a 5) que os clientes deram
// aos pedidos concluídos dessa loja (POST /order/:id/review). Cada pedido
// feito tem uma só loja (o checkout é por loja), por isso cada nota conta
// para uma loja.

export type StoreRating = {
  /** A média, com uma casa decimal (null: ainda sem avaliações). */
  rating: number | null;
  /** Quantas avaliações. */
  reviews: number;
};

const NO_RATING: StoreRating = { rating: null, reviews: 0 };

/** 4.25 → 4.3 */
export const roundRating = (value: number) => Math.round(value * 10) / 10;

/** As avaliações de várias lojas de uma vez (uma só consulta). */
export async function ratingsFor(
  prisma: Pick<PrismaService, '$queryRaw'>,
  storeIds: string[],
): Promise<Map<string, StoreRating>> {
  const ratings = new Map<string, StoreRating>();
  if (storeIds.length === 0) return ratings;

  const rows = await prisma.$queryRaw<
    { store_id: string; average: number; total: number }[]
  >(Prisma.sql`
    SELECT os.store_id, AVG(o.rating)::float AS average, COUNT(*)::int AS total
    FROM orders o
    JOIN order_stores os ON os.order_id = o.id
    WHERE o.rating IS NOT NULL
      AND os.store_id IN (${Prisma.join(storeIds)})
    GROUP BY os.store_id
  `);

  for (const row of rows) {
    ratings.set(row.store_id, {
      rating: roundRating(Number(row.average)),
      reviews: Number(row.total),
    });
  }
  return ratings;
}

/**
 * Junta a avaliação e o selo de verificada (a carteira verificada no Stripe:
 * a identidade do vendedor foi confirmada) a cada loja. Nas respostas
 * públicas, o estado da carteira em si não sai (é da loja e da
 * administração).
 */
export async function withRatings<
  T extends { id: string; wallet_status?: string },
>(
  prisma: Pick<PrismaService, '$queryRaw'>,
  stores: T[],
  { keepWalletStatus = false } = {},
) {
  const ratings = await ratingsFor(
    prisma,
    stores.map((s) => s.id),
  );
  return stores.map((store) => {
    const { wallet_status, ...rest } = store;
    return {
      ...(keepWalletStatus ? store : rest),
      ...(ratings.get(store.id) ?? NO_RATING),
      verified: wallet_status === 'VERIFIED',
    };
  });
}

/** Uma loja só (ver withRatings). */
export const withRating = async <
  T extends { id: string; wallet_status?: string },
>(
  prisma: Pick<PrismaService, '$queryRaw'>,
  store: T,
  options?: { keepWalletStatus?: boolean },
) => (await withRatings(prisma, [store], options))[0];

/** "Ana S." (o nome e a inicial do apelido, como nas avaliações públicas). */
export function reviewerName(first: string, last: string | null) {
  const initial = last?.trim().charAt(0);
  return initial ? `${first.trim()} ${initial.toUpperCase()}.` : first.trim();
}
