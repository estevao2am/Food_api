import {
  WEEKDAYS,
  type Weekday,
  addDays,
  lisbonParts,
  lisbonTime,
  weekdayOf,
} from '../store/opening-hours';

// Ficha dos pratos dos restaurantes: alergénios, dieta, "esgotado hoje" e os
// pratos do dia (só em certos dias da semana, como no quadro da casa).

/** Os 14 alergénios de declaração obrigatória na UE (Regulamento 1169/2011). */
export const ALLERGENS = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soy',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const DIETARY = [
  'vegetarian',
  'vegan',
  'gluten_free',
  'lactose_free',
  'spicy',
] as const;
export type Dietary = (typeof DIETARY)[number];

export const MAX_SERVES = 20;

/** O fim do dia de hoje, em Lisboa: até quando dura o "esgotado hoje". */
export function endOfLisbonDay(now: Date = new Date()): Date {
  return lisbonTime(addDays(lisbonParts(now).day, 1), 0);
}

/** Marcado como esgotado e ainda não passou a hora. */
export function isSoldOut(
  product: { sold_out_until: Date | null },
  now: Date = new Date(),
) {
  return !!product.sold_out_until && product.sold_out_until > now;
}

// ---------- Pratos do dia ----------
// O MESMO cálculo está no web (src/lib/restaurant.ts): se mudar um, mude o outro.

/** Por ordem da semana e sem repetidos. Os 7 dias = todos os dias (vazio). */
export function normalizeDays(days: string[]): Weekday[] {
  const chosen = new Set(days);
  const ordered = WEEKDAYS.filter((day) => chosen.has(day));
  return ordered.length === WEEKDAYS.length ? [] : ordered;
}

/** Serve-se nesse dia (em Lisboa). Um prato sem dias marcados serve-se sempre. */
export function isServedAt(
  product: { available_days: string[] },
  at: Date,
): boolean {
  return (
    product.available_days.length === 0 ||
    product.available_days.includes(weekdayOf(lisbonParts(at).day))
  );
}

const DAY_PHRASES: Record<Weekday, string> = {
  mon: 'à segunda',
  tue: 'à terça',
  wed: 'à quarta',
  thu: 'à quinta',
  fri: 'à sexta',
  sat: 'ao sábado',
  sun: 'ao domingo',
};

/** "ao sábado", "à sexta e ao sábado", "à segunda, à quarta e à sexta" */
export function servedDaysPhrase(days: string[]): string {
  const phrases = normalizeDays(days).map((day) => DAY_PHRASES[day]);
  if (phrases.length <= 1) return phrases.join('');
  return `${phrases.slice(0, -1).join(', ')} e ${phrases[phrases.length - 1]}`;
}

/**
 * Um pedido leva os pratos no dia do levantamento: se algum não se servir
 * nesse dia, a mensagem para o cliente; senão null.
 */
export function dishDayError(
  products: { name: string; available_days: string[] }[],
  servedAt: Date,
): string | null {
  const missing = products.find((product) => !isServedAt(product, servedAt));
  return missing
    ? `"${missing.name}" só se serve ${servedDaysPhrase(missing.available_days)}. Escolha um levantamento nesse dia.`
    : null;
}
