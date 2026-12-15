// As transportadoras com que uma loja envia (as mesmas da app e do site:
// shippingStore / lib/client/shipping). A predefinida da Coentros (DHL) está
// sempre ativa; as outras, a loja liga e desliga. Uma loja que nunca escolheu
// (lista vazia) trabalha com todas.

export const CARRIER_IDS = ['dhl', 'ctt', 'dpd'] as const;
export type CarrierId = (typeof CARRIER_IDS)[number];

/** A predefinida: não se desliga. */
export const DEFAULT_CARRIER: CarrierId = 'dhl';

/**
 * As transportadoras a guardar: sem repetidas, pela ordem da lista, e sempre
 * com a predefinida. As que não existem já foram recusadas pelo DTO.
 */
export function normalizeCarriers(ids: string[]): CarrierId[] {
  const chosen = new Set<string>([DEFAULT_CARRIER, ...ids]);
  return CARRIER_IDS.filter((id) => chosen.has(id));
}
