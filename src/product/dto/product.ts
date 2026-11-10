import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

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

  // País de origem da loja, em código e nome ("AO,Angola"); sem distinguir maiúsculas
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  country?: string[];
}

// Os números chegam como texto no multipart, daí o @Type(() => Number)
export class CreateProductDto {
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
}

export class UpdateProductDto {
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

  @IsOptional()
  @IsString()
  image_url?: string;

  @IsOptional()
  @IsUUID()
  category_id?: string;
}
