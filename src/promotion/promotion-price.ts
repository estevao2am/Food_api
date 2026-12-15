import { Prisma } from '@prisma/client';

// O preço de um produto em promoção. Serve as listagens (o que se mostra) e o
// carrinho (o que se cobra): os dois usam estas mesmas contas.

/** A percentagem máxima de desconto. */
export const MAX_DISCOUNT_PERCENT = 90;

/** O que conta de uma promoção para o preço. */
export type PromotionTerms = {
  id: string;
  discount_percent: number | null;
  promo_price: number | null;
  starts_at: Date;
  ends_at: Date;
};

/** A promoção que um produto mostra (null = sem promoção a decorrer). */
export type ProductPromotion = {
  id: string;
  /** O preço com desconto, em cêntimos (é o que se cobra). */
  price: number;
  /** O preço normal, em cêntimos. */
  original_price: number;
  /** O desconto, em percentagem arredondada (também nos preços promocionais). */
  discount_percent: number;
  starts_at: Date;
  ends_at: Date;
};

/** As promoções a decorrer neste momento: ligadas e dentro das datas. */
export const runningPromotionWhere = (now: Date) =>
  ({
    is_active: true,
    starts_at: { lte: now },
    ends_at: { gt: now },
  }) satisfies Prisma.PromotionWhereInput;

/** Para incluir num produto as promoções que estão a decorrer. */
export const runningPromotions = (now: Date) =>
  ({
    where: runningPromotionWhere(now),
    select: {
      id: true,
      discount_percent: true,
      promo_price: true,
      starts_at: true,
      ends_at: true,
    },
  }) satisfies Prisma.Product$promotionsArgs;

/**
 * O preço com a promoção, em cêntimos. Nunca acima do preço normal (se o
 * produto entretanto ficou mais barato do que o preço promocional, vale o
 * normal) e nunca abaixo de 1 cêntimo.
 */
export function promotionPrice(
  price: number,
  terms: Pick<PromotionTerms, 'discount_percent' | 'promo_price'>,
) {
  const discounted =
    terms.promo_price ??
    Math.round((price * (100 - (terms.discount_percent ?? 0))) / 100);
  return Math.max(1, Math.min(price, discounted));
}

/**
 * A promoção que vale para um produto: a que dá o preço mais baixo entre as
 * que estão a decorrer. null se nenhuma o baixa (ex.: o preço promocional
 * ficou acima do preço normal depois de o dono o mudar).
 */
export function bestPromotion(
  price: number,
  running: PromotionTerms[],
): ProductPromotion | null {
  let best: ProductPromotion | null = null;
  for (const terms of running) {
    const discounted = promotionPrice(price, terms);
    if (discounted >= price || (best && discounted >= best.price)) continue;
    best = {
      id: terms.id,
      price: discounted,
      original_price: price,
      discount_percent: Math.round((1 - discounted / price) * 100),
      starts_at: terms.starts_at,
      ends_at: terms.ends_at,
    };
  }
  return best;
}

/** O preço a cobrar: o da promoção, se houver uma a decorrer. */
export const effectivePrice = (price: number, running: PromotionTerms[]) =>
  bestPromotion(price, running)?.price ?? price;

/**
 * O produto como o veem os clientes: com `promotion` (a que vale agora, ou
 * null) no lugar da lista de promoções.
 */
export function withPromotion<
  T extends { price: number; promotions: PromotionTerms[] },
>({ promotions, ...product }: T) {
  return {
    ...product,
    promotion: bestPromotion(product.price, promotions),
  };
}
