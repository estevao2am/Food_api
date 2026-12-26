import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeliveryMode,
  OrderStatus,
  PackageSize,
  PaymentMethod,
  Prisma,
  Product,
} from '@prisma/client';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import { dishDayError, isSoldOut } from '../product/dish';
import { isOpenAt, storeStatus } from '../store/opening-hours';
import { isRestaurantCategory } from '../store/restaurant';
import { availabilityOf } from '../store/store.service';
import {
  effectivePrice,
  runningPromotions,
} from '../promotion/promotion-price';
import { CheckoutDto } from './dto/order';
import { newPickupCode } from './pickup-code';
import { LOWEST_SHIPPING_FEE, postalCodeIn, quoteShipping } from './shipping';
import {
  orderInclude,
  recalculateOrderTotals,
  reserveStock,
} from './order.helpers';

const DEFAULT_PAYMENT_TIMEOUT_MINUTES = 30;

/**
 * O carrinho é um pedido CART por utilizador, com produtos de várias lojas.
 * Até ao checkout segue os preços atuais dos produtos (com a promoção que
 * estiver a decorrer) e não reserva stock.
 */
@Injectable()
export class CartService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  // ============================================
  // CARRINHO
  // ============================================

  async getMyCart(userId: string) {
    return this.prismaService.$transaction(async (tx) => {
      const cartId = await this.getOrCreateCartId(tx, userId);
      return this.refreshCart(tx, cartId);
    });
  }

  async addItem(userId: string, productId: string, quantity: number) {
    return this.prismaService.$transaction(async (tx) => {
      const product = await tx.product.findUnique({
        where: { id: productId },
        include: {
          store: { select: { owner_id: true } },
          promotions: runningPromotions(new Date()),
        },
      });

      if (!product || !product.is_active) {
        throw new NotFoundException('Produto não encontrado');
      }

      if (product.store.owner_id === userId) {
        throw new BadRequestException(
          errorBody(
            'own_product',
            'Não pode comprar produtos da sua própria loja.',
          ),
        );
      }

      const cartId = await this.getOrCreateCartId(tx, userId);

      const orderStore = await tx.orderStore.upsert({
        where: {
          order_id_store_id: { order_id: cartId, store_id: product.store_id },
        },
        create: { order_id: cartId, store_id: product.store_id },
        update: {},
      });

      const existing = await tx.orderItem.findUnique({
        where: {
          order_store_id_product_id: {
            order_store_id: orderStore.id,
            product_id: product.id,
          },
        },
      });

      const newQuantity = (existing?.quantity ?? 0) + quantity;
      this.assertStock(product, newQuantity);

      await tx.orderItem.upsert({
        where: {
          order_store_id_product_id: {
            order_store_id: orderStore.id,
            product_id: product.id,
          },
        },
        create: {
          order_store_id: orderStore.id,
          product_id: product.id,
          quantity,
          unit_price: effectivePrice(product.price, product.promotions),
        },
        update: { quantity: newQuantity },
      });

      return this.refreshCart(tx, cartId);
    });
  }

  async updateItem(userId: string, productId: string, quantity: number) {
    return this.prismaService.$transaction(async (tx) => {
      const cartId = await this.getOrCreateCartId(tx, userId);
      const item = await this.findCartItem(tx, cartId, productId);

      this.assertStock(item.product, quantity);

      await tx.orderItem.update({
        where: { id: item.id },
        data: { quantity },
      });

      return this.refreshCart(tx, cartId);
    });
  }

  async removeItem(userId: string, productId: string) {
    return this.prismaService.$transaction(async (tx) => {
      const cartId = await this.getOrCreateCartId(tx, userId);
      const item = await this.findCartItem(tx, cartId, productId);

      await tx.orderItem.delete({ where: { id: item.id } });

      return this.refreshCart(tx, cartId);
    });
  }

  async clearCart(userId: string) {
    return this.prismaService.$transaction(async (tx) => {
      const cartId = await this.getOrCreateCartId(tx, userId);

      // Os itens vão em cascata
      await tx.orderStore.deleteMany({ where: { order_id: cartId } });

      return this.refreshCart(tx, cartId);
    });
  }

  // ============================================
  // CHECKOUT
  // ============================================

  /**
   * Tira a parte de uma loja do carrinho para um pedido novo e reserva o stock.
   * - ONLINE: fica AWAITING_PAYMENT até o pagamento chegar (ver OrderService.markAsPaid)
   *   ou até passar o prazo (o pedido é cancelado e o stock volta).
   * - AT_STORE: vai logo para a loja (PENDING); paga-se ao levantar.
   * O resto do carrinho fica como estava.
   */
  async checkout(userId: string, data: CheckoutDto) {
    const shipping = data.delivery_mode === DeliveryMode.SHIPPING;
    const online = data.payment_method === PaymentMethod.ONLINE;

    if (!online && shipping) {
      throw new BadRequestException(
        errorBody(
          'at_store_requires_pickup',
          'Pagar na loja só é possível no levantamento.',
        ),
      );
    }

    // O código postal decide a rota e os portes (ver order/shipping.ts)
    const postalCode = shipping
      ? (data.delivery_postal_code ?? postalCodeIn(data.delivery_address))
      : null;
    if (shipping && !postalCode) {
      throw new BadRequestException(
        errorBody(
          'postal_code_required',
          'Indique o código postal da morada de entrega (ex.: 1000-001).',
        ),
      );
    }

    return this.prismaService.$transaction(async (tx) => {
      const cart = await tx.order.findFirst({
        where: { user_id: userId, status: OrderStatus.CART },
        select: { id: true },
      });

      if (cart) {
        await this.refreshCart(tx, cart.id);
      }

      const orderStore =
        cart &&
        (await tx.orderStore.findUnique({
          where: {
            order_id_store_id: { order_id: cart.id, store_id: data.store_id },
          },
          include: {
            items: {
              include: {
                product: {
                  select: {
                    name: true,
                    available_days: true,
                    package_size: true,
                  },
                },
              },
            },
          },
        }));

      if (!cart || !orderStore || orderStore.items.length === 0) {
        throw new BadRequestException(
          errorBody('cart_empty', 'Não tem produtos desta loja no carrinho.'),
        );
      }

      const store = await this.assertStoreTakesOrder(tx, data);

      // Envio: os portes calculam-se aqui outra vez (nunca os do cliente)
      const delivery = postalCode
        ? this.shippingFor(store, postalCode, orderStore.items, data)
        : null;

      // Pratos do dia: têm de se servir no dia do levantamento (marcado, ou hoje)
      const servedAt =
        data.delivery_mode === DeliveryMode.PICKUP && data.pickup_at
          ? new Date(data.pickup_at)
          : new Date();
      const dayError = dishDayError(
        orderStore.items.map((item) => item.product),
        servedAt,
      );
      if (dayError) {
        throw new BadRequestException(
          errorBody('dish_not_served_that_day', dayError),
        );
      }

      if (
        data.expected_total !== undefined &&
        data.expected_total !== orderStore.subtotal
      ) {
        throw new ConflictException(
          errorBody(
            'price_changed',
            'Os preços mudaram. Reveja o carrinho antes de continuar.',
          ),
        );
      }

      await reserveStock(tx, orderStore.items);

      const status = online
        ? OrderStatus.AWAITING_PAYMENT
        : OrderStatus.PENDING;
      const deliveryFee = delivery?.fee ?? 0;
      const total = orderStore.subtotal + deliveryFee;

      const order = await tx.order.create({
        data: {
          user_id: userId,
          status,
          total,
          delivery_mode: data.delivery_mode,
          payment_method: data.payment_method,
          pickup_at: data.pickup_at ? new Date(data.pickup_at) : null,
          // Levantar na loja: o código que o cliente mostra ao levantar
          pickup_code: shipping ? null : newPickupCode(),
          delivery_address: shipping ? data.delivery_address!.trim() : null,
          delivery_latitude: shipping ? data.delivery_latitude : null,
          delivery_longitude: shipping ? data.delivery_longitude : null,
          delivery_instructions: data.delivery_instructions?.trim() || null,
          shipping_carrier: delivery?.carrier ?? null,
          package_size: delivery?.packageSize ?? null,
          payment_expires_at: online
            ? new Date(Date.now() + this.paymentTimeoutMinutes() * 60_000)
            : null,
          status_history: { create: { status } },
        },
      });

      // Os itens desta loja passam do carrinho para o pedido
      await tx.orderStore.update({
        where: { id: orderStore.id },
        data: { order_id: order.id, delivery_fee: deliveryFee },
      });
      await recalculateOrderTotals(tx, cart.id);

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: orderInclude(),
      });
    });
  }

  /** Os portes mais baixos (pequeno, no continente): o "envio desde" das lojas. */
  lowestDeliveryFee() {
    return LOWEST_SHIPPING_FEE;
  }

  /**
   * Os portes do que este cliente tem no carrinho desta loja, para este
   * código postal: o preço, o tamanho da encomenda e as transportadoras que
   * fazem a rota. O checkout calcula igual (ver shippingFor).
   */
  async shippingQuote(userId: string, storeId: string, postalCode: string) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId, deleted_at: null },
      select: { address: true, category: true, shipping_carriers: true },
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Loja não encontrada.'),
      );
    }
    if (isRestaurantCategory(store.category)) {
      throw new BadRequestException(
        errorBody(
          'shipping_not_available',
          'Este restaurante só tem pedidos para levantar.',
        ),
      );
    }

    const items = await this.prismaService.orderItem.findMany({
      where: {
        order_store: {
          store_id: storeId,
          order: { user_id: userId, status: OrderStatus.CART },
        },
      },
      select: { quantity: true, product: { select: { package_size: true } } },
    });

    return quoteShipping({
      storeAddress: store.address,
      storeCarriers: store.shipping_carriers,
      postalCode,
      items: items.map((item) => ({
        package_size: item.product.package_size,
        quantity: item.quantity,
      })),
    });
  }

  // ============================================
  // AUXILIARES
  // ============================================

  private async getOrCreateCartId(
    tx: Prisma.TransactionClient,
    userId: string,
  ) {
    const cart = await tx.order.findFirst({
      where: { user_id: userId, status: OrderStatus.CART },
      select: { id: true },
      orderBy: { created_at: 'asc' },
    });

    if (cart) {
      return cart.id;
    }

    const created = await tx.order.create({
      data: { user_id: userId, status: OrderStatus.CART, total: 0 },
      select: { id: true },
    });

    return created.id;
  }

  private async findCartItem(
    tx: Prisma.TransactionClient,
    cartId: string,
    productId: string,
  ) {
    const item = await tx.orderItem.findFirst({
      where: { product_id: productId, order_store: { order_id: cartId } },
      include: { product: true },
    });

    if (!item) {
      throw new NotFoundException('Este produto não está no carrinho');
    }

    return item;
  }

  private assertStock(product: Product, quantity: number) {
    if (isSoldOut(product)) {
      throw new BadRequestException(
        errorBody('product_sold_out', `"${product.name}" está esgotado hoje.`),
      );
    }
    // Um prato feito na hora não conta unidades
    if (!product.track_stock) {
      return;
    }
    if (quantity > product.stock) {
      throw new BadRequestException(
        errorBody(
          'out_of_stock',
          product.stock === 0
            ? `"${product.name}" está esgotado.`
            : `Só há ${product.stock} unidade(s) de "${product.name}".`,
        ),
      );
    }
  }

  /**
   * Põe o carrinho em dia com os produtos: tira os que foram apagados,
   * atualiza os preços (com a promoção que estiver a decorrer: começa ou
   * acaba sozinha) e as lojas vazias, recalcula os totais e devolve-o.
   */
  private async refreshCart(tx: Prisma.TransactionClient, cartId: string) {
    await tx.orderItem.deleteMany({
      where: {
        order_store: { order_id: cartId },
        product: { is_active: false },
      },
    });

    const items = await tx.orderItem.findMany({
      where: { order_store: { order_id: cartId } },
      include: {
        product: {
          select: { price: true, promotions: runningPromotions(new Date()) },
        },
      },
    });

    for (const item of items) {
      const price = effectivePrice(item.product.price, item.product.promotions);
      if (item.unit_price !== price) {
        await tx.orderItem.update({
          where: { id: item.id },
          data: { unit_price: price },
        });
      }
    }

    await tx.orderStore.deleteMany({
      where: { order_id: cartId, items: { none: {} } },
    });

    await recalculateOrderTotals(tx, cartId);

    return tx.order.findUniqueOrThrow({
      where: { id: cartId },
      include: orderInclude(),
    });
  }

  /**
   * Só se encomenda a uma loja aberta: dentro do horário, sem pausa, fora dos
   * encerramentos e sem estar fechada até reabrir. Uma hora de levantamento
   * marcada tem de ser no futuro e dentro do horário. Os restaurantes só
   * fazem pedidos para levantar (a comida não vai por transportadora).
   * Devolve a morada e as transportadoras da loja (para os portes).
   */
  private async assertStoreTakesOrder(
    tx: Prisma.TransactionClient,
    data: CheckoutDto,
  ) {
    const store = await tx.store.findUnique({
      where: { id: data.store_id },
      select: {
        category: true,
        opening_hours: true,
        closures: true,
        paused_until: true,
        temporarily_closed: true,
        address: true,
        shipping_carriers: true,
      },
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Loja não encontrada.'),
      );
    }

    if (
      data.delivery_mode === DeliveryMode.SHIPPING &&
      isRestaurantCategory(store.category)
    ) {
      throw new BadRequestException(
        errorBody(
          'shipping_not_available',
          'Este restaurante só tem pedidos para levantar.',
        ),
      );
    }

    const availability = availabilityOf(store);
    const now = new Date();
    const status = storeStatus(availability, now);
    if (!status.open) {
      const opensAt =
        status.reason === 'temporarily_closed' ? null : status.opensAt;
      throw new ConflictException({
        ...errorBody(
          'store_closed',
          'A loja está fechada de momento e não está a receber pedidos.',
        ),
        reason: status.reason,
        opens_at: opensAt?.toISOString() ?? null,
      });
    }

    if (data.delivery_mode === DeliveryMode.PICKUP && data.pickup_at) {
      const pickupAt = new Date(data.pickup_at);
      if (pickupAt <= now || !isOpenAt(availability, pickupAt)) {
        throw new BadRequestException(
          errorBody(
            'pickup_time_unavailable',
            'A loja não está aberta à hora de levantamento escolhida. Escolha outra hora.',
          ),
        );
      }
    }

    return store;
  }

  private paymentTimeoutMinutes() {
    return (
      Number(this.configService.get('ORDER_PAYMENT_TIMEOUT_MINUTES')) ||
      DEFAULT_PAYMENT_TIMEOUT_MINUTES
    );
  }

  /**
   * Os portes do pedido no checkout: a transportadora tem de fazer a rota e,
   * se o cliente mandou os portes que viu, têm de ser os mesmos.
   */
  private shippingFor(
    store: { address: string | null; shipping_carriers: string[] },
    postalCode: string,
    items: { quantity: number; product: { package_size: PackageSize } }[],
    data: CheckoutDto,
  ) {
    const quote = quoteShipping({
      storeAddress: store.address,
      storeCarriers: store.shipping_carriers,
      postalCode,
      items: items.map((item) => ({
        package_size: item.product.package_size,
        quantity: item.quantity,
      })),
    });

    const carrier = data.shipping_carrier ?? quote.carriers[0];
    if (!carrier || !quote.carriers.includes(carrier)) {
      throw new BadRequestException(
        errorBody(
          'carrier_unavailable',
          quote.carriers.length
            ? 'Esta transportadora não faz esta entrega. Escolha outra.'
            : 'Esta loja não envia para esta morada.',
        ),
      );
    }

    if (
      data.expected_delivery_fee !== undefined &&
      data.expected_delivery_fee !== quote.delivery_fee
    ) {
      throw new ConflictException(
        errorBody(
          'shipping_changed',
          'Os portes mudaram. Reveja o valor antes de continuar.',
        ),
      );
    }

    return {
      fee: quote.delivery_fee,
      carrier,
      packageSize: quote.package_size,
    };
  }
}
