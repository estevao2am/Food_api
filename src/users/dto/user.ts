import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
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

  /**
   * A prova da Google (o `link_token` do 409 `google_link_required` de
   * POST /users/google): com a senha certa, liga a conta à Google.
   */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  google_link_token?: string;
}

export class RefreshTokenDto {
  @IsNotEmpty()
  @IsString()
  refresh_token!: string;
}

/** Login com Google: o que a web recebeu da Google e o que usou para o pedir. */
export class GoogleLoginDto {
  /** Código de uso único que a Google deu à web (dura poucos minutos). */
  @IsNotEmpty()
  @IsString()
  @MaxLength(2048)
  code!: string;

  /** Segredo do PKCE, criado pela web antes de ir à Google (RFC 7636: 43–128 caracteres). */
  @Matches(/^[A-Za-z0-9\-._~]{43,128}$/)
  code_verifier!: string;

  /** O mesmo endereço de volta usado no pedido à Google (a Google confere). */
  @IsUrl({
    require_tld: false,
    protocols: ['http', 'https'],
    require_protocol: true,
  })
  redirect_uri!: string;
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
