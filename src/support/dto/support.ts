import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';

// Assuntos do formulário "Contactar a Coentros"
export const SUPPORT_TOPICS = [
  'order',
  'payment',
  'account',
  'selling',
  'other',
] as const;
export type SupportTopic = (typeof SUPPORT_TOPICS)[number];

// De que lado da app escreve: como cliente ou como dono de uma loja
export const SUPPORT_SIDES = ['customer', 'store'] as const;
export type SupportSide = (typeof SUPPORT_SIDES)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SupportRequestDto {
  @IsIn(SUPPORT_TOPICS)
  topic!: SupportTopic;

  @Transform(trim)
  @IsString()
  @Length(10, 2000, {
    message: 'Escreva entre 10 e 2000 caracteres.',
  })
  message!: string;

  // O pedido de que fala (do cliente ou da loja de quem escreve)
  @IsOptional()
  @IsUUID()
  order_id?: string;

  @IsOptional()
  @IsIn(SUPPORT_SIDES)
  side?: SupportSide;
}
