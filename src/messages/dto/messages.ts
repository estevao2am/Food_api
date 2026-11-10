import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';

// De que lado da conversa está quem pede: o cliente ou a loja (o dono)
export const MESSAGE_SIDES = ['customer', 'store'] as const;
export type MessageSide = (typeof MESSAGE_SIDES)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SideQueryDto {
  @IsIn(MESSAGE_SIDES)
  as!: MessageSide;
}

// Mensagens de uma conversa; `before` pede as anteriores a essa data
export class ConversationQueryDto extends SideQueryDto {
  @IsOptional()
  @IsDateString()
  before?: string;
}

export class SendMessageDto {
  @Transform(trim)
  @IsString()
  @Length(1, 2000, {
    message: 'A mensagem tem de ter entre 1 e 2000 caracteres.',
  })
  text!: string;

  // O pedido de que se fala
  @IsUUID()
  order_id!: string;
}

// Abrir (e, com texto, começar) a conversa a partir de um pedido
export class OrderMessageDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 2000, {
    message: 'A mensagem tem de ter entre 1 e 2000 caracteres.',
  })
  text?: string;
}
