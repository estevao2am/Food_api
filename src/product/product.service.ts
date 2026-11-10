import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  CreateProductDto,
  ListProductsQueryDto,
  UpdateProductDto,
} from './dto/product';
import { v2 as cloudinary } from 'cloudinary';
@Injectable()
export class ProductService {
  private readonly logger = new Logger(ProductService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {
    cloudinary.config({
      cloud_name: this.configService.get<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: this.configService.get<string>('CLOUDINARY_API_KEY'),
      api_secret: this.configService.get<string>('CLOUDINARY_API_SECRET'),
    });
  }

  async createProduct(
    data: CreateProductDto,
    userId: string,
    file?: Express.Multer.File,
  ) {
    // Verifica se o usuário possui uma loja
    const store = await this.prismaService.store.findUnique({
      where: {
        owner_id: userId,
      },
    });

    if (!store) {
      throw new NotFoundException(
        'Você precisa ter uma loja para criar produtos',
      );
    }

    // Verifica se a categoria existe
    const category = await this.prismaService.category.findUnique({
      where: {
        id: data.category_id,
      },
    });

    if (!category) {
      throw new BadRequestException('Categoria não encontrada');
    }

    const imageUrl = file ? await this.uploadImage(file) : data.image_url;

    // Cria o produto
    return this.prismaService.product.create({
      data: {
        name: data.name,
        description: data.description,
        price: data.price,
        stock: data.stock ?? 0,
        image_url: imageUrl ?? null,

        store: {
          connect: {
            id: store.id,
          },
        },

        category: {
          connect: {
            id: category.id,
          },
        },
      },
      include: { category: { select: { name: true } } },
    });
  }

  async findAllProducts(query: ListProductsQueryDto) {
    return this.listProducts({ is_active: true }, query);
  }

  async findProductById(id: string) {
    const product = await this.prismaService.product.findUnique({
      where: { id },
      include: { category: { select: { name: true } } },
    });

    if (!product || !product.is_active) {
      throw new NotFoundException('Product not found');
    }

    return product;
  }

  async updateProduct(
    id: string,
    userId: string,
    data: UpdateProductDto,
    file?: Express.Multer.File,
  ) {
    await this.findOwnProduct(id, userId);

    if (data.category_id) {
      const category = await this.prismaService.category.findUnique({
        where: { id: data.category_id },
      });

      if (!category) {
        throw new BadRequestException('Categoria não encontrada');
      }
    }

    const imageUrl = file ? await this.uploadImage(file) : data.image_url;
    return await this.prismaService.product.update({
      where: { id },
      data: { ...data, image_url: imageUrl },
      include: { category: { select: { name: true } } },
    });
  }

  /**
   * Desativa o produto em vez de o apagar: os pedidos antigos continuam a
   * apontar para ele. Sai das listagens e dos carrinhos.
   */
  async deleteProduct(id: string, userId: string) {
    await this.findOwnProduct(id, userId);

    return await this.prismaService.product.update({
      where: { id },
      data: { is_active: false },
    });
  }

  private async findOwnProduct(id: string, userId: string) {
    const product = await this.prismaService.product.findUnique({
      where: { id },
      include: { store: { select: { owner_id: true } } },
    });

    if (!product || !product.is_active) {
      throw new NotFoundException('Product not found');
    }

    if (product.store.owner_id !== userId) {
      throw new ForbiddenException('Este produto não é da sua loja');
    }

    return product;
  }

  async findProductsByStoreId(storeId: string, query: ListProductsQueryDto) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId },
    });

    if (!store) {
      throw new NotFoundException('Store not found');
    }

    return this.listProducts({ store_id: storeId, is_active: true }, query);
  }

  /**
   * Uma página de produtos: os mais recentes primeiro, ou pelo preço. Pode
   * filtrar pela pesquisa e pela categoria e país da loja.
   */
  private async listProducts(
    where: Prisma.ProductWhereInput,
    {
      page,
      limit,
      q,
      sort = 'recent',
      store_category: storeCategories,
      country: countries,
    }: ListProductsQueryDto,
  ) {
    const search = q?.trim();
    // Uma das formas gravadas, sem distinguir maiúsculas
    const oneOf = (values: string[]) =>
      values.map((value) => ({
        equals: value,
        mode: Prisma.QueryMode.insensitive,
      }));
    const conditions: Prisma.ProductWhereInput[] = [where];
    if (search) {
      conditions.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    if (storeCategories?.length) {
      conditions.push({
        store: {
          OR: oneOf(storeCategories).map((category) => ({ category })),
        },
      });
    }
    if (countries?.length) {
      conditions.push({
        store: {
          OR: oneOf(countries).map((origin_country) => ({ origin_country })),
        },
      });
    }
    const filter: Prisma.ProductWhereInput =
      conditions.length === 1 ? where : { AND: conditions };

    // O id desempata: sem ele, produtos iguais no critério podiam
    // repetir-se ou faltar entre páginas
    const orderBy: Prisma.ProductOrderByWithRelationInput[] =
      sort === 'price_asc'
        ? [{ price: 'asc' }, { created_at: 'desc' }, { id: 'desc' }]
        : sort === 'price_desc'
          ? [{ price: 'desc' }, { created_at: 'desc' }, { id: 'desc' }]
          : [{ created_at: 'desc' }, { id: 'desc' }];

    const [products, total] = await Promise.all([
      this.prismaService.product.findMany({
        where: filter,
        include: { category: { select: { name: true } } },
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
      }),
      this.prismaService.product.count({ where: filter }),
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: products,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  private async uploadImage(file: Express.Multer.File) {
    try {
      const result = await new Promise<{ secure_url: string }>(
        (resolve, reject) => {
          const uploadStream = cloudinary.uploader.upload_stream(
            {
              folder: 'products',
              resource_type: 'image',
              public_id: `${Date.now()}-${file.originalname
                .split('.')[0]
                .replace(/[^a-zA-Z0-9-_]/g, '')}`,
            },
            (error, uploaded) => {
              if (error) {
                reject(new Error(error.message));
                return;
              }
              if (!uploaded) {
                reject(
                  new Error('O Cloudinary não devolveu a imagem enviada.'),
                );
                return;
              }
              resolve(uploaded);
            },
          );

          Readable.from(file.buffer).pipe(uploadStream);
        },
      );
      return result.secure_url;
    } catch (error) {
      this.logger.error(
        'Erro ao fazer upload da imagem do produto',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException('Erro ao fazer upload da imagem');
    }
  }
}
