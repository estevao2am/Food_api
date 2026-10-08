import {
  CourierApprovalStatus,
  CourierDocumentStatus,
  CourierStatus,
  VehicleType,
} from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const PHONE = /^\+?[\d\s]{9,16}$/;
const PHONE_MESSAGE = 'Número de telemóvel inválido';

export class CreateCourierDto {
  @IsNotEmpty()
  @Matches(PHONE, { message: PHONE_MESSAGE })
  phone!: string;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsEnum(VehicleType)
  vehicle_type!: VehicleType;

  @IsOptional()
  @IsString()
  vehicle_plate?: string;
}

export class UpdateCourierDto {
  @IsOptional()
  @Matches(PHONE, { message: PHONE_MESSAGE })
  phone?: string;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsOptional()
  @IsEnum(VehicleType)
  vehicle_type?: VehicleType;

  @IsOptional()
  @IsString()
  vehicle_plate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  address?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{3}$/, { message: 'Código postal no formato 0000-000' })
  postal_code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  iban?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  iban_holder?: string;
}

// O estado BUSY é definido pelo backend ao aceitar uma entrega
export class UpdateCourierStatusDto {
  @IsIn([CourierStatus.AVAILABLE, CourierStatus.OFFLINE])
  status!: CourierStatus;
}

// ============================================
// REGISTO NA APP DO ESTAFETA
// ============================================

/** Passo 1: confirma que email e telemóvel estão livres e envia o código por SMS. */
export class StartCourierSignupDto {
  @IsEmail()
  email!: string;

  @Matches(PHONE, { message: PHONE_MESSAGE })
  phone!: string;
}

export class VerifyCourierPhoneDto {
  @Matches(PHONE, { message: PHONE_MESSAGE })
  phone!: string;

  @Matches(/^\d{6}$/, { message: 'O código tem 6 dígitos' })
  code!: string;
}

/** Último passo: cria o utilizador e o perfil de estafeta numa só transação. */
export class CreateCourierAccountDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  first_name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  last_name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8, { message: 'A password precisa de pelo menos 8 caracteres' })
  @MaxLength(128)
  password!: string;

  @Matches(PHONE, { message: PHONE_MESSAGE })
  phone!: string;

  /** Devolvido por /courier/signup/verify-phone: prova que o telemóvel foi verificado. */
  @IsString()
  @IsNotEmpty()
  phone_token!: string;

  /** AAAA-MM-DD */
  @IsISO8601({ strict: true })
  birth_date!: string;

  @Matches(/^\d{9}$/, { message: 'NIF inválido' })
  nif!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  address!: string;

  @Matches(/^\d{4}-\d{3}$/, { message: 'Código postal no formato 0000-000' })
  postal_code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  city!: string;

  @IsEnum(VehicleType)
  vehicle_type!: VehicleType;

  @IsOptional()
  @IsString()
  @MaxLength(12)
  vehicle_plate?: string;

  @IsOptional()
  @IsString()
  document_number?: string;

  @IsString()
  @IsNotEmpty()
  iban!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  iban_holder!: string;
}

// ============================================
// GANHOS
// ============================================

export class EarningsQueryDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

// ============================================
// BACK-OFFICE
// ============================================

export class ReviewCourierDto {
  @IsIn([CourierApprovalStatus.APPROVED, CourierApprovalStatus.REJECTED])
  status!: CourierApprovalStatus;

  /** Obrigatório ao rejeitar: é mostrado ao estafeta na app. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReviewCourierDocumentDto {
  @IsIn([CourierDocumentStatus.APPROVED, CourierDocumentStatus.REJECTED])
  status!: CourierDocumentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
