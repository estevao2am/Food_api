import {
  bestPromotion,
  effectivePrice,
  promotionPrice,
  withPromotion,
} from './promotion-price';

const at = new Date('2026-12-01T00:00:00Z');
const until = new Date('2026-12-31T00:00:00Z');
const percent = (id: string, discount_percent: number) => ({
  id,
  discount_percent,
  promo_price: null,
  starts_at: at,
  ends_at: until,
});
const fixed = (id: string, promo_price: number) => ({
  id,
  discount_percent: null,
  promo_price,
  starts_at: at,
  ends_at: until,
});

describe('preço em promoção', () => {
  it('percentagem: arredonda ao cêntimo', () => {
    expect(promotionPrice(1000, percent('a', 20))).toBe(800);
    expect(promotionPrice(999, percent('a', 15))).toBe(849);
  });

  it('preço promocional: nunca acima do preço normal', () => {
    expect(promotionPrice(1000, fixed('a', 750))).toBe(750);
    expect(promotionPrice(1000, fixed('a', 1200))).toBe(1000);
  });

  it('a melhor das que estão a decorrer, com o desconto em percentagem', () => {
    expect(
      bestPromotion(1000, [
        percent('a', 10),
        fixed('b', 700),
        percent('c', 20),
      ]),
    ).toEqual({
      id: 'b',
      price: 700,
      original_price: 1000,
      discount_percent: 30,
      starts_at: at,
      ends_at: until,
    });
  });

  it('sem promoção se nenhuma baixa o preço', () => {
    expect(bestPromotion(1000, [])).toBeNull();
    expect(bestPromotion(1000, [fixed('a', 1000)])).toBeNull();
    expect(effectivePrice(1000, [fixed('a', 1500)])).toBe(1000);
  });

  it('o preço cobrado é o da promoção', () => {
    expect(effectivePrice(2500, [percent('a', 50)])).toBe(1250);
  });

  it('o produto fica com `promotion` em vez da lista', () => {
    const shown = withPromotion({
      id: 'p',
      price: 1000,
      promotions: [percent('a', 25)],
    });
    expect(shown).not.toHaveProperty('promotions');
    expect(shown.promotion?.price).toBe(750);
  });
});
