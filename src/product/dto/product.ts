import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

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
