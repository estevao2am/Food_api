import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { errorBody } from '../common/http-error';
import { isSoldOut } from '../product/dish';

/** Relações devolvidas com um pedido. `storeId` limita às linhas dessa loja. */
export const orderInclude = (storeId?: string) =>
  ({
    order_stores: {
      where: storeId ? { store_id: storeId } : undefined,
      include: {
        store: true,
        items: {
          include: { product: true },
          orderBy: { created_at: 'asc' },
        },
      },
    },
    status_history: {
      select: { status: true, created_at: true },
      orderBy: { created_at: 'asc' },
    },
  }) satisfies Prisma.OrderInclude;

/** Só o que a loja precisa de saber de quem comprou. */
export const buyerSelect = {
  select: { id: true, first_name: true, last_name: true, avatar_url: true },
} satisfies Prisma.UserDefaultArgs;

type StockLine = {
  product_id: string;
  quantity: number;
  product: { name: string };
};

// Ordenar por produto: dois checkouts com os mesmos produtos bloqueiam as
// linhas pela mesma ordem e não ficam à espera um do outro (deadlock).
const byProduct = <T extends { product_id: string }>(lines: T[]) =>
  [...lines].sort((a, b) => a.product_id.localeCompare(b.product_id));

/**
 * Tira as unidades do stock. Falha (e desfaz a transação) se alguma faltar,
 * ou se o produto estiver esgotado hoje. Os que não contam unidades (pratos
 * feitos na hora) só têm de estar à venda.
 */
export async function reserveStock(
  tx: Prisma.TransactionClient,
  lines: StockLine[],
  now: Date = new Date(),
) {
  for (const line of byProduct(lines)) {
    const product = await tx.product.findUnique({
      where: { id: line.product_id },
      select: { track_stock: true, sold_out_until: true },
    });
    if (product && isSoldOut(product, now)) {
      throw new ConflictException(
        errorBody(
          'product_sold_out',
          `"${line.product.name}" está esgotado hoje.`,
        ),
      );
    }
    if (product && !product.track_stock) {
      continue;
    }

    const { count } = await tx.product.updateMany({
      where: {
        id: line.product_id,
        is_active: true,
        stock: { gte: line.quantity },
      },
      data: { stock: { decrement: line.quantity } },
    });

    if (count === 0) {
      throw new ConflictException(
        errorBody(
          'out_of_stock',
          `Já não há stock suficiente de "${line.product.name}".`,
        ),
      );
    }
  }
}

/** Devolve ao stock as unidades de um pedido cancelado (só dos que as contam). */
export async function releaseStock(
  tx: Prisma.TransactionClient,
  lines: Omit<StockLine, 'product'>[],
) {
  for (const line of byProduct(lines)) {
    await tx.product.updateMany({
      where: { id: line.product_id, track_stock: true },
      data: { stock: { increment: line.quantity } },
    });
  }
}

/** Recalcula os subtotais de cada loja e o total a partir dos itens. */
export async function recalculateOrderTotals(
  tx: Prisma.TransactionClient,
  orderId: string,
) {
  const orderStores = await tx.orderStore.findMany({
    where: { order_id: orderId },
    include: { items: true },
  });

  let total = 0;

  for (const orderStore of orderStores) {
    const subtotal = orderStore.items.reduce(
      (sum, item) => sum + item.unit_price * item.quantity,
      0,
    );
    total += subtotal + orderStore.delivery_fee;

    if (subtotal !== orderStore.subtotal) {
      await tx.orderStore.update({
        where: { id: orderStore.id },
        data: { subtotal },
      });
    }
  }

  await tx.order.update({ where: { id: orderId }, data: { total } });
}
