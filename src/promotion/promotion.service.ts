import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePromotionDto, UpdatePromotionDto } from './dto/promotion';
import { promotionPrice } from './promotion-price';

/** Uma promoção dura no máximo um ano. */
const MAX_PROMOTION_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Quantas promoções a lista do dono mostra (as mais recentes). */
const MAX_LISTED = 200;

/**
 * - active: a decorrer (o preço com desconto é o que se cobra)
 * - scheduled: ligada, começa mais tarde
 * - paused: desligada pelo dono, antes de acabar
 * - ended: já acabou
 */
export type PromotionStatus = 'active' | 'scheduled' | 'paused' | 'ended';

const STATUS_ORDER: PromotionStatus[] = [
  'active',
  'scheduled',
  'paused',
  'ended',
];

const promotionInclude = {
  product: { select: { id: true, name: true, price: true, image_url: true } },
} satisfies Prisma.PromotionInclude;

type PromotionWithProduct = Prisma.PromotionGetPayload<{
  include: typeof promotionInclude;
}>;

type Terms = {
  discount_percent: number | null;
  promo_price: number | null;
  starts_at: Date;
  ends_at: Date;
  is_active: boolean;
};

// "€10,00", como na app
const euros = (cents: number) =>
  `€${(cents / 100).toFixed(2).replace('.', ',')}`;

export function promotionStatus(
  promotion: Pick<Terms, 'starts_at' | 'ends_at' | 'is_active'>,
  now: Date,
): PromotionStatus {
  if (promotion.ends_at <= now) return 'ended';
  if (!promotion.is_active) return 'paused';
  return promotion.starts_at > now ? 'scheduled' : 'active';
}

/**
 * As promoções dos produtos de cada loja, geridas pelo dono: pôr um ou vários
 * produtos em promoção (percentagem ou preço promocional, entre duas datas),
 * mudar, ligar/desligar e tirar. Os clientes veem-nas nos produtos
 * (`promotion`) e na secção "Promoções" (GET /product?on_sale=true).
 */
@Injectable()
export class PromotionService {
  constructor(private readonly prismaService: PrismaService) {}

  /** As promoções da loja: as que estão a decorrer primeiro, as que acabaram no fim. */
  async listMine(userId: string, now: Date = new Date()) {
    const storeId = await this.ownStoreId(userId);
    const promotions = await this.prismaService.promotion.findMany({
      where: { store_id: storeId, product: { is_active: true } },
      include: promotionInclude,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: MAX_LISTED,
    });
    return promotions
      .map((promotion) => this.present(promotion, now))
      .sort(
        (a, b) =>
          STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
          (a.status === 'ended'
            ? b.ends_at.getTime() - a.ends_at.getTime()
            : a.starts_at.getTime() - b.starts_at.getTime()),
      );
  }

  /** Põe um ou vários produtos da loja em promoção, nas mesmas condições. */
  async create(userId: string, data: CreatePromotionDto, now = new Date()) {
    const storeId = await this.ownStoreId(userId);
    const terms = this.checkTerms(
      {
        discount_percent: data.discount_percent ?? null,
        promo_price: data.promo_price ?? null,
        starts_at: data.starts_at ? new Date(data.starts_at) : now,
        ends_at: new Date(data.ends_at),
        is_active: data.is_active ?? true,
      },
      now,
      {
        bothGiven:
          data.discount_percent !== undefined && data.promo_price !== undefined,
      },
    );

    const products = await this.prismaService.product.findMany({
      where: {
        id: { in: data.product_ids },
        store_id: storeId,
        is_active: true,
      },
      select: { id: true, name: true, price: true },
    });
    if (products.length !== data.product_ids.length) {
      throw new NotFoundException(
        errorBody(
          'product_not_found',
          'Algum dos produtos já não existe ou não é da sua loja.',
        ),
      );
    }
    for (const product of products) {
      this.assertLowersPrice(product, terms);
    }
    if (terms.is_active) {
      await this.assertNoOverlap(products, terms);
    }

    const created = await this.prismaService.$transaction(
      products.map((product) =>
        this.prismaService.promotion.create({
          data: { ...terms, product_id: product.id, store_id: storeId },
          include: promotionInclude,
        }),
      ),
    );
    return created.map((promotion) => this.present(promotion, now));
  }

  /** Muda o desconto, as datas, ou liga/desliga. */
  async update(
    userId: string,
    id: string,
    data: UpdatePromotionDto,
    now = new Date(),
  ) {
    const current = await this.findOwn(userId, id);
    const switchingToPrice = data.promo_price !== undefined;
    const switchingToPercent = data.discount_percent !== undefined;
    const terms = this.checkTerms(
      {
        discount_percent: switchingToPrice
          ? null
          : (data.discount_percent ?? current.discount_percent),
        promo_price: switchingToPercent
          ? null
          : (data.promo_price ?? current.promo_price),
        starts_at: data.starts_at
          ? new Date(data.starts_at)
          : current.starts_at,
        ends_at: data.ends_at ? new Date(data.ends_at) : current.ends_at,
        is_active: data.is_active ?? current.is_active,
      },
      now,
      {
        bothGiven: switchingToPrice && switchingToPercent,
        // Ligar/desligar ou mudar o desconto de uma que já acabou é permitido;
        // só uma data de fim nova tem de ser no futuro.
        endInFuture: data.ends_at !== undefined,
      },
    );

    if (data.promo_price !== undefined) {
      this.assertLowersPrice(current.product, terms);
    }
    if (terms.is_active) {
      await this.assertNoOverlap([current.product], terms, id);
    }

    const updated = await this.prismaService.promotion.update({
      where: { id },
      data: terms,
      include: promotionInclude,
    });
    return this.present(updated, now);
  }

  /** Tira o produto da promoção (apaga-a). */
  async remove(userId: string, id: string) {
    await this.findOwn(userId, id);
    await this.prismaService.promotion.delete({ where: { id } });
    return { id };
  }

  // ============================================
  // AUXILIARES
  // ============================================

  private async ownStoreId(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });
    if (!store) {
      throw new NotFoundException(
        errorBody(
          'store_not_found',
          'Precisa de ter uma loja para criar promoções.',
        ),
      );
    }
    return store.id;
  }

  private async findOwn(userId: string, id: string) {
    const promotion = await this.prismaService.promotion.findFirst({
      where: { id, store: { owner_id: userId } },
      include: promotionInclude,
    });
    if (!promotion) {
      throw new NotFoundException(
        errorBody('promotion_not_found', 'Esta promoção já não existe.'),
      );
    }
    return promotion;
  }

  /** As regras de uma promoção: um só desconto e datas que fazem sentido. */
  private checkTerms(
    terms: Terms,
    now: Date,
    { bothGiven = false, endInFuture = true } = {},
  ): Terms {
    if (bothGiven) {
      throw new BadRequestException(
        errorBody(
          'promotion_one_discount',
          'Escolha uma percentagem ou um preço promocional, não os dois.',
        ),
      );
    }
    if (
      Number.isNaN(terms.starts_at.getTime()) ||
      Number.isNaN(terms.ends_at.getTime())
    ) {
      throw new BadRequestException(
        errorBody('promotion_dates_invalid', 'As datas não são válidas.'),
      );
    }
    if (terms.ends_at <= terms.starts_at) {
      throw new BadRequestException(
        errorBody(
          'promotion_dates_invalid',
          'A promoção tem de acabar depois de começar.',
        ),
      );
    }
    if (endInFuture && terms.ends_at <= now) {
      throw new BadRequestException(
        errorBody('promotion_dates_invalid', 'A data de fim já passou.'),
      );
    }
    if (
      terms.ends_at.getTime() - terms.starts_at.getTime() >
      MAX_PROMOTION_DAYS * DAY_MS
    ) {
      throw new BadRequestException(
        errorBody(
          'promotion_too_long',
          'Uma promoção pode durar no máximo um ano.',
        ),
      );
    }
    return terms;
  }

  /** O preço promocional tem de ser mais baixo do que o preço normal. */
  private assertLowersPrice(
    product: { name: string; price: number },
    terms: Pick<Terms, 'promo_price'>,
  ) {
    if (terms.promo_price !== null && terms.promo_price >= product.price) {
      throw new BadRequestException(
        errorBody(
          'promo_price_too_high',
          `O preço promocional tem de ser mais baixo do que o preço de "${product.name}" (${euros(product.price)}).`,
        ),
      );
    }
  }

  /** Um produto não tem duas promoções ligadas nas mesmas datas. */
  private async assertNoOverlap(
    products: { id: string; name: string }[],
    terms: Pick<Terms, 'starts_at' | 'ends_at'>,
    exceptId?: string,
  ) {
    const clash = await this.prismaService.promotion.findFirst({
      where: {
        product_id: { in: products.map((p) => p.id) },
        is_active: true,
        starts_at: { lt: terms.ends_at },
        ends_at: { gt: terms.starts_at },
        ...(exceptId && { id: { not: exceptId } }),
      },
      select: { product_id: true },
    });
    if (clash) {
      const name = products.find((p) => p.id === clash.product_id)?.name;
      throw new ConflictException(
        errorBody(
          'promotion_overlap',
          `"${name}" já tem uma promoção nessas datas. Mude as datas ou desligue a outra primeiro.`,
        ),
      );
    }
  }

  /** A promoção como a vê o dono: com o estado e o preço com desconto. */
  private present(promotion: PromotionWithProduct, now: Date) {
    const { product, ...rest } = promotion;
    const price = promotionPrice(product.price, promotion);
    return {
      ...rest,
      product,
      status: promotionStatus(promotion, now),
      price,
      // false: o produto ficou mais barato do que o preço promocional
      lowers_price: price < product.price,
    };
  }
}
