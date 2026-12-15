import { Transform } from 'class-transformer';
import {
  Equals,
  IsDateString,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

import { normalizeIban } from '../../common/validators';

// =====================================================
// CARTEIRA DA LOJA (ativação dentro da Coentros)
// =====================================================

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const toIban = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeIban(value) : value;

const toDigits = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\D/g, '') : value;

// Só o IBAN: ativar a carteira ou mudar a conta dos levantamentos.
// O dígito de controlo é verificado no serviço (mensagem própria).
export class BankAccountDto {
  @Transform(toIban)
  @IsString()
  @Matches(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/, { message: 'IBAN inválido.' })
  iban!: string;
}

// Nomes como no documento de identificação: letras (com acentos), espaços,
// hífens e apóstrofos (ex.: "Maria-João", "D'Almeida")
const PERSON_NAME = /^\p{L}[\p{L}\p{M}' .-]*$/u;

// O que o Stripe pede a um vendedor particular em Portugal. O vendedor só vê
// este formulário da Coentros: a conta no Stripe é da plataforma.
export class ActivateWalletDto extends BankAccountDto {
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  @Matches(PERSON_NAME, { message: 'O nome só pode ter letras.' })
  given_name!: string;

  @Transform(trim)
  @IsString()
  @Length(1, 60)
  @Matches(PERSON_NAME, { message: 'O apelido só pode ter letras.' })
  surname!: string;

  // AAAA-MM-DD
  @IsDateString({ strict: true }, { message: 'Data de nascimento inválida.' })
  date_of_birth!: string;

  @Transform(toDigits)
  @Matches(/^\d{9}$/, { message: 'O NIF tem 9 dígitos.' })
  nif!: string;

  @Transform(trim)
  @IsString()
  @Length(3, 100)
  address_line1!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  address_line2?: string;

  @Transform(trim)
  @Matches(/^\d{4}-\d{3}$/, {
    message: 'Código postal inválido (ex.: 1100-053).',
  })
  postal_code!: string;

  @Transform(trim)
  @IsString()
  @Length(2, 60)
  city!: string;

  // A conta da loja é portuguesa: o Stripe só a verifica (e só paga) a quem
  // vive em Portugal, com a morada de residência
  @Equals(true, {
    message: 'A carteira só pode ser ativada por quem vive em Portugal.',
  })
  resides_in_portugal!: boolean;

  // A aceitação fica registada no Stripe com a data, o IP e o browser
  @Equals(true, {
    message: 'Para ativar a carteira é preciso aceitar os termos.',
  })
  accept_terms!: boolean;
}
