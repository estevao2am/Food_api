import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { PackageSize } from '@prisma/client';

import { WEEKDAYS } from '../../store/opening-hours';
import { ALLERGENS, DIETARY, MAX_SERVES } from '../dish';

export const PRODUCT_SORTS = ['recent', 'price_asc', 'price_desc'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

// "a,b" -> ["a", "b"] (listas no endereço)
const toList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : value;

// No endereço e no multipart tudo chega como texto: "true"/"false"
const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;

// Listagens paginadas (GET /product e GET /product/store/:storeId)
export class ListProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 10;

  // Pesquisa no nome e na descrição (sem distinguir maiúsculas)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  // recent (por omissão), price_asc ou price_desc
  @IsOptional()
  @IsIn(PRODUCT_SORTS)
  sort?: ProductSort;

  // Categoria da loja, em todas as formas com que pode estar gravada
  // ("restaurante,Restaurantes"); sem distinguir maiúsculas
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  store_category?: string[];

  // Categoria do produto ("Bebidas"); numa loja dessa categoria (uma
  // garrafeira), contam todos os produtos. Sem distinguir maiúsculas. A
  // resposta traz também `store_ids`: as lojas com produtos nesta categoria
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  category?: string[];

  // País de origem da loja, em código e nome ("AO,Angola"); sem distinguir maiúsculas
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  country?: string[];

  // Só os que têm uma promoção a decorrer (a secção "Promoções")
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  on_sale?: boolean;
}

// No multipart, "" (ou "null") limpa o campo
const emptyToNull = ({ value }: { value: unknown }) =>
  value === '' || value === 'null' ? null : value;
const toNullableInt = ({ value }: { value: unknown }) =>
  value === '' || value === 'null' || value === null
    ? null
    : typeof value === 'string'
      ? Number(value)
      : value;

/**
 * Campos de todos os produtos que servem sobretudo aos restaurantes: stock
 * opcional, a secção da ementa e a ficha do prato. Só muda o que vier.
 */
class DishFieldsDto {
  // false: não conta unidades (um prato feito na hora); usa-se "Esgotado hoje"
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  track_stock?: boolean;

  // Secção da ementa da loja; "" tira a secção
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_dto, value) => value !== null)
  @IsUUID()
  menu_section_id?: string | null;

  // "gluten,milk"; "" limpa
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(ALLERGENS.length)
  @IsIn(ALLERGENS, { each: true })
  allergens?: string[];

  // "vegetarian,spicy"; "" limpa
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(DIETARY.length)
  @IsIn(DIETARY, { each: true })
  dietary?: string[];

  // Dose para N pessoas; "" limpa
  @IsOptional()
  @Transform(toNullableInt)
  @ValidateIf((_dto, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(MAX_SERVES)
  serves?: number | null;

  // Prato do dia: "fri,sat" (só nesses dias); "" = todos os dias
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(WEEKDAYS.length)
  @IsIn(WEEKDAYS, { each: true })
  available_days?: string[];

  // Especialidade da casa (em destaque no perfil do restaurante)
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  is_specialty?: boolean;
}

// Os números chegam como texto no multipart, daí o @Type(() => Number)
export class CreateProductDto extends DishFieldsDto {
  @IsNotEmpty()
  @IsString()
  name!: string;

  @IsNotEmpty()
  @IsString()
  description!: string;

  // Em cêntimos (1250 = 12,50 €)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  price!: number;

  // Unidades à venda
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock?: number;

  @IsOptional()
  @IsString()
  image_url?: string;

  @IsUUID()
  category_id!: string;

  // Envio: a caixa onde cabe uma unidade (por omissão, pequena; ver order/shipping.ts)
  @IsOptional()
  @IsEnum(PackageSize)
  package_size?: PackageSize;
}

export class UpdateProductDto extends DishFieldsDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  // Em cêntimos. Não mexe nos pedidos já feitos, só nos carrinhos.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  price?: number;

  // Unidades disponíveis agora (as já reservadas em pedidos não contam)
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock?: number;

  // Envio: a caixa onde cabe uma unidade. Muda os portes dos carrinhos, não
  // os dos pedidos já feitos
  @IsOptional()
  @IsEnum(PackageSize)
  package_size?: PackageSize;

  @IsOptional()
  @IsString()
  image_url?: string;

  @IsOptional()
  @IsUUID()
  category_id?: string;
}

// "Esgotado hoje" (até ao fim do dia, em Lisboa) ou de volta à venda
export class SetProductAvailabilityDto {
  @IsBoolean()
  sold_out!: boolean;
}
