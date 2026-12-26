import { PackageSize } from '@prisma/client';

import {
  CARRIER_IDS,
  type CarrierId,
  DEFAULT_CARRIER,
} from '../store/shipping';

/**
 * Portes de envio (como na Vinted, geridos pela plataforma).
 *
 * O preço depende de duas coisas:
 *  - o tamanho da encomenda: cada produto tem o tamanho da caixa onde cabe uma
 *    unidade (pequeno até 2 kg, médio até 5 kg, grande até 10 kg). A encomenda
 *    vai na caixa do maior, ou numa maior se as unidades não couberem;
 *  - a rota: só no continente, ou com ilhas (de ou para a Madeira e os Açores).
 * É igual para todas as transportadoras (a plataforma paga-lhes com o seu
 * contrato). Quais servem a rota e o prazo dependem de cada uma.
 *
 * A web e a app pedem a cotação (GET /order/shipping-quote) para mostrar o
 * preço, e o checkout volta a calculá-la: nunca se cobra o que vem do cliente.
 */

export type Region = 'continente' | 'madeira' | 'acores';
export type ShippingRoute = 'mainland' | 'islands';

/** Em cêntimos. Mudar aqui muda o preço em todo o lado (web e app). */
export const SHIPPING_RATES: Record<
  ShippingRoute,
  Record<PackageSize, number>
> = {
  mainland: { SMALL: 349, MEDIUM: 499, LARGE: 699 },
  islands: { SMALL: 649, MEDIUM: 899, LARGE: 1299 },
};

/** Onde cada transportadora recolhe e entrega (as mesmas da web e da app). */
export const CARRIER_REGIONS: Record<CarrierId, Region[]> = {
  dhl: ['continente', 'madeira'],
  ctt: ['continente', 'madeira', 'acores'],
  dpd: ['continente'],
};

const SIZES: PackageSize[] = [
  PackageSize.SMALL,
  PackageSize.MEDIUM,
  PackageSize.LARGE,
];

/** Quanto ocupa uma unidade de cada tamanho… */
const SPACE: Record<PackageSize, number> = { SMALL: 1, MEDIUM: 2, LARGE: 4 };
/** …e quanto cabe em cada caixa (na grande vai tudo o que sobrar). */
const ROOM: Record<PackageSize, number> = {
  SMALL: 2,
  MEDIUM: 4,
  LARGE: Infinity,
};

/**
 * A caixa da encomenda: a do maior produto, ou a seguinte se as unidades não
 * couberem (3 pequenos vão numa média; 3 médios, numa grande).
 */
export function orderPackageSize(
  items: { package_size: PackageSize; quantity: number }[],
): PackageSize {
  const space = items.reduce(
    (sum, item) => sum + SPACE[item.package_size] * item.quantity,
    0,
  );
  const largest = Math.max(
    0,
    ...items.map((item) => SIZES.indexOf(item.package_size)),
  );
  return (
    SIZES.slice(largest).find((size) => ROOM[size] >= space) ??
    PackageSize.LARGE
  );
}

const POSTAL_CODE = /\b(\d{4})-(\d{3})\b/;

/** "1000-001" num texto (ex.: a morada completa), ou null. */
export function postalCodeIn(text: string | null | undefined) {
  const match = POSTAL_CODE.exec(text ?? '');
  return match ? `${match[1]}-${match[2]}` : null;
}

/** Pelo código postal: 9000–9499 Madeira, 9500–9999 Açores, resto continente. */
export function regionFromPostalCode(postalCode: string): Region {
  const n = Number(postalCode.slice(0, 4));
  if (n >= 9500) return 'acores';
  if (n >= 9000) return 'madeira';
  return 'continente';
}

const MADEIRA_TOWNS = [
  'funchal',
  'porto santo',
  'machico',
  'camara de lobos',
  'calheta',
  'santana',
];
const ACORES_TOWNS = [
  'ponta delgada',
  'angra do heroismo',
  'horta',
  'ribeira grande',
  'praia da vitoria',
];

/**
 * A região de uma morada em texto livre (a da loja): pelo código postal se o
 * tiver, senão pela localidade; por omissão, o continente.
 */
export function regionFromText(address: string | null | undefined): Region {
  const postalCode = postalCodeIn(address);
  if (postalCode) return regionFromPostalCode(postalCode);
  const text = (address ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (ACORES_TOWNS.some((town) => text.includes(town))) return 'acores';
  if (MADEIRA_TOWNS.some((town) => text.includes(town))) return 'madeira';
  return 'continente';
}

/** Só no continente, ou com ilhas pelo meio. */
export const routeOf = (from: Region, to: Region): ShippingRoute =>
  from === 'continente' && to === 'continente' ? 'mainland' : 'islands';

/**
 * As transportadoras da loja que servem esta rota, a predefinida primeiro.
 * Uma loja que nunca escolheu (lista vazia) trabalha com todas.
 */
export function carriersFor(
  storeCarriers: string[],
  from: Region,
  to: Region,
): CarrierId[] {
  const chosen = storeCarriers.length ? storeCarriers : CARRIER_IDS;
  return CARRIER_IDS.filter(
    (id) =>
      (id === DEFAULT_CARRIER || chosen.includes(id)) &&
      CARRIER_REGIONS[id].includes(from) &&
      CARRIER_REGIONS[id].includes(to),
  );
}

export type ShippingQuote = {
  from: Region;
  to: Region;
  route: ShippingRoute;
  package_size: PackageSize;
  /** Em cêntimos. */
  delivery_fee: number;
  /** As transportadoras que se podem escolher (vazio: não há envio para lá). */
  carriers: CarrierId[];
};

/** Os portes de uma encomenda desta loja para este código postal. */
export function quoteShipping(input: {
  storeAddress: string | null;
  storeCarriers: string[];
  postalCode: string;
  items: { package_size: PackageSize; quantity: number }[];
}): ShippingQuote {
  const from = regionFromText(input.storeAddress);
  const to = regionFromPostalCode(input.postalCode);
  const route = routeOf(from, to);
  const packageSize = orderPackageSize(input.items);
  return {
    from,
    to,
    route,
    package_size: packageSize,
    delivery_fee: SHIPPING_RATES[route][packageSize],
    carriers: carriersFor(input.storeCarriers, from, to),
  };
}

/** O preço mais baixo (pequeno, no continente): o "desde" das lojas. */
export const LOWEST_SHIPPING_FEE = SHIPPING_RATES.mainland.SMALL;
