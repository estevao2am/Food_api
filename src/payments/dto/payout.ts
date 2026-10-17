import { IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export const PAYOUT_METHODS = ['standard', 'instant'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

export class CreatePayoutDto {
  @IsInt()
  @Min(1)
  amount_cents!: number;

  @IsUUID()
  request_id!: string;

  // standard: grátis, só com o saldo já libertado; instant: chega em minutos,
  // pode usar o que ainda está em liquidação
  @IsOptional()
  @IsIn(PAYOUT_METHODS)
  method?: PayoutMethod;
}
