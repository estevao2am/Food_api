import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { PrismaService } from '../prisma/prisma.service';
import { CreateProductDto, UpdateProductDto } from './dto/product';
import { v2 as cloudinary } from 'cloudinary';
@Injectable()
export class ProductService {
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
    file: Express.Multer.File,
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

    // Verifica se recebeu imagem
    if (!file) {
      throw new BadRequestException('A imagem do produto é obrigatória');
    }

    // Upload para o Cloudinary
    let imageUrl: string;

    try {
      const result = await new Promise<any>((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: 'products',
            resource_type: 'image',
            public_id: `${Date.now()}-${file.originalname
              .split('.')[0]
              .replace(/[^a-zA-Z0-9-_]/g, '')}`,
          },
          (error, result) => {
            if (error) {
              reject(error);
              return;
            }

            resolve(result);
          },
        );

        Readable.from(file.buffer).pipe(uploadStream);
      });

      imageUrl = result.secure_url;
    } catch (error) {
      console.error('Cloudinary error:', error);

      throw new InternalServerErrorException('Erro ao fazer upload da imagem');
    }

    // Cria o produto
    return this.prismaService.product.create({
      data: {
        name: data.name,
        description: data.description,
        price: data.price,
        stock: data.stock ?? 0,
        image_url: imageUrl,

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
    });
  }

  async findAllProducts(page = 1) {
    const limit = 10;

    const skip = (page - 1) * limit;

    const [products, total] = await Promise.all([
      this.prismaService.product.findMany({
        where: { is_active: true },
        skip,
        take: limit,
        orderBy: {
          created_at: 'desc',
        },
      }),

      this.prismaService.product.count({ where: { is_active: true } }),
    ]);

    return {
      data: products,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page < Math.ceil(total / limit),
        hasPreviousPage: page > 1,
      },
    };
  }

  async findProductById(id: string) {
    const product = await this.prismaService.product.findUnique({
      where: { id },
    });

    if (!product || !product.is_active) {
      throw new NotFoundException('Product not found');
    }

    return product;
  }

  async updateProduct(id: string, userId: string, data: UpdateProductDto) {
    await this.findOwnProduct(id, userId);

    if (data.category_id) {
      const category = await this.prismaService.category.findUnique({
        where: { id: data.category_id },
      });

      if (!category) {
        throw new BadRequestException('Categoria não encontrada');
      }
    }

    return await this.prismaService.product.update({
      where: { id },
      data,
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

  async findProductsByStoreId(storeId: string, page = 1) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId },
    });

    if (!store) {
      throw new NotFoundException('Store not found');
    }

    const limit = 10;
    const skip = (page - 1) * limit;

    const [products, total] = await Promise.all([
      this.prismaService.product.findMany({
        where: { store_id: storeId, is_active: true },
        skip,
        take: limit,
        orderBy: {
          created_at: 'desc',
        },
      }),

      this.prismaService.product.count({
        where: { store_id: storeId, is_active: true },
      }),
    ]);

    return {
      data: products,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page < Math.ceil(total / limit),
        hasPreviousPage: page > 1,
      },
    };
  }
}
