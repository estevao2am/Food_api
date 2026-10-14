import { DeliveryMode, OrderStatus } from '@prisma/client';

const {
  AWAITING_PAYMENT,
  PENDING,
  PREPARING,
  READY,
  SHIPPED,
  DELIVERED,
  COMPLETED,
  CANCELLED,
} = OrderStatus;

/**
 * Passos que a loja pode dar a partir de cada estado.
 * A loja pode cancelar enquanto o pedido ainda não saiu (o stock volta e,
 * se estava pago, o cliente é reembolsado).
 */
const STORE_STEPS: Record<
  DeliveryMode,
  Partial<Record<OrderStatus, OrderStatus[]>>
> = {
  SHIPPING: {
    [PENDING]: [PREPARING, CANCELLED],
    [PREPARING]: [SHIPPED, CANCELLED],
    // Normalmente vem da transportadora; a loja também o pode marcar
    [SHIPPED]: [DELIVERED],
  },
  PICKUP: {
    [PENDING]: [PREPARING, CANCELLED],
    [PREPARING]: [READY, CANCELLED],
    // COMPLETED: o cliente levantou. CANCELLED: não apareceu.
    [READY]: [COMPLETED, CANCELLED],
  },
};

export const canStoreMove = (
  mode: DeliveryMode,
  from: OrderStatus,
  to: OrderStatus,
) => STORE_STEPS[mode][from]?.includes(to) ?? false;

/** O cliente pode desistir enquanto a loja ainda não aceitou. */
export const CUSTOMER_CANCELLABLE: OrderStatus[] = [AWAITING_PAYMENT, PENDING];

/** Estados de um pedido que chegou à loja (os que aparecem nas vendas). */
export const REACHED_STORE: OrderStatus[] = [
  PENDING,
  PREPARING,
  READY,
  SHIPPED,
  DELIVERED,
  COMPLETED,
];
