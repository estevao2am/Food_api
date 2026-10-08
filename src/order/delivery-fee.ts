/**
 * Valor pago ao estafeta por entrega, em cêntimos.
 * Base por pedido + um extra por cada loja adicional onde tem de recolher.
 * Configurável por DELIVERY_FEE_BASE_CENTS e DELIVERY_FEE_EXTRA_STORE_CENTS.
 */
export function deliveryFeeCents(storeCount: number): number {
  const base = Number(process.env.DELIVERY_FEE_BASE_CENTS ?? 250);
  const extraStore = Number(process.env.DELIVERY_FEE_EXTRA_STORE_CENTS ?? 100);
  return base + extraStore * Math.max(0, storeCount - 1);
}
