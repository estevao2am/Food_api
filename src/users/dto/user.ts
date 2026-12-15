import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateUserDto {
  @IsNotEmpty()
  @IsString()
  first_name!: string;

  @IsNotEmpty()
  @IsString()
  last_name!: string;

  @IsOptional()
  @IsString()
  avatar_url?: string;

  @IsNotEmpty()
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  @Matches(/^[a-zA-Z0-9._]+$/)
  username?: string;

  @IsNotEmpty()
  @IsString()
  password!: string;
}

export class UpdateUserDto {
  @IsNotEmpty()
  @IsString()
  first_name!: string;

  @IsNotEmpty()
  @IsString()
  last_name!: string;

  @IsOptional()
  @IsString()
  avatar_url?: string;

  @IsNotEmpty()
  @IsEmail()
  email!: string;
}

export class LoginUserDto {
  @IsNotEmpty()
  @IsEmail()
  email!: string;
  @IsNotEmpty()
  @IsString()
  password!: string;
}

export class RefreshTokenDto {
  @IsNotEmpty()
  @IsString()
  refresh_token!: string;
}

export class ForgotPasswordDto {
  @IsNotEmpty()
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @IsNotEmpty()
  @IsEmail()
  email!: string;

  @Matches(/^\d{6}$/, { message: 'O código tem 6 dígitos' })
  code!: string;

  @IsString()
  @MinLength(8, { message: 'A password precisa de pelo menos 8 caracteres' })
  @MaxLength(128)
  password!: string;
}

export class UserPreferencesDto {
  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  @Matches(/^[a-zA-Z0-9._]+$/)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  origins?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  interests?: string[];

  @IsOptional()
  @IsBoolean()
  wants_to_sell?: boolean;

  @IsOptional()
  @IsBoolean()
  onboarded?: boolean;
}

export class FavoriteIdsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  stores!: string[];

  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  products!: string[];
}

export class AddressDto {
  @IsString()
  @IsIn(['Casa', 'Trabalho', 'Outra'])
  label!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(200)
  street!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  details?: string;

  @IsString()
  @Matches(/^\d{4}-\d{3}$/)
  postal_code!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city!: string;
}

export class UpdateAddressDto {
  @IsOptional()
  @IsString()
  @IsIn(['Casa', 'Trabalho', 'Outra'])
  label?: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  street?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  details?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{3}$/)
  postal_code?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city?: string;
}
