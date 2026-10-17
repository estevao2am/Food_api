import { ConfigService } from '@nestjs/config';

const DEFAULT_PLATFORM_FEE_PERCENT = 5;

/** Percentagem que a plataforma retém sobre o valor dos produtos. */
export function platformFeePercent(configService: ConfigService) {
  const value = Number(
    configService.get('PLATFORM_FEE_PERCENT') ?? DEFAULT_PLATFORM_FEE_PERCENT,
  );
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error('PLATFORM_FEE_PERCENT tem de estar entre 0 e 100');
  }
  return value;
}

/** Comissão de uma venda, em cêntimos. Os portes não entram. */
export const platformFee = (subtotal: number, percent: number) =>
  Math.round((subtotal * percent) / 100);
