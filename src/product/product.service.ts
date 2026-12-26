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
import { errorBody } from '../common/http-error';
import { lisbonParts, storeStatus, weekdayOf } from '../store/opening-hours';
import {
  MAX_DAILY_DISHES_HOME,
  isRestaurantCategory,
} from '../store/restaurant';
import { availabilityOf } from '../store/store.service';
import { endOfLisbonDay, normalizeDays } from './dish';
import {
  runningPromotionWhere,
  runningPromotions,
  withPromotion,
} from '../promotion/promotion-price';

/** No máximo, as lojas que vendem uma categoria (ex.: as que têm bebidas). */
const MAX_CATEGORY_STORES = 200;

/**
 * A categoria e as promoções a decorrer: a resposta passa depois por
 * `withPromotion`, que deixa só `promotion` (a que vale agora, ou null).
 */
const productInclude = (now: Date) =>
  ({
    category: { select: { name: true } },
    promotions: runningPromotions(now),
  }) satisfies Prisma.ProductInclude;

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

    if (data.menu_section_id) {
      await this.assertMenuSection(store.id, data.menu_section_id);
    }

    const imageUrl = file ? await this.uploadImage(file) : data.image_url;

    // Cria o produto
    const product = await this.prismaService.product.create({
      data: {
        name: data.name,
        description: data.description,
        price: data.price,
        stock: data.stock ?? 0,
        image_url: imageUrl ?? null,
        // Os pratos de um restaurante, por omissão, não contam unidades
        track_stock: data.track_stock ?? !isRestaurantCategory(store.category),
        menu_section_id: data.menu_section_id ?? null,
        allergens: data.allergens ?? [],
        dietary: data.dietary ?? [],
        serves: data.serves ?? null,
        available_days: normalizeDays(data.available_days ?? []),
        is_specialty: data.is_specialty ?? false,
        // Sem escolha, fica o da base de dados (pequeno)
        package_size: data.package_size,
        store_id: store.id,
        category_id: category.id,
      },
      include: productInclude(new Date()),
    });
    return withPromotion(product);
  }

  /**
   * "Esgotado hoje" (até ao fim do dia, em Lisboa) ou de volta à venda. Para
   * os pratos que não contam unidades; nos outros, também tira-os de venda.
   */
  async setAvailability(id: string, userId: string, soldOut: boolean) {
    await this.findOwnProduct(id, userId);
    const product = await this.prismaService.product.update({
      where: { id },
      data: { sold_out_until: soldOut ? endOfLisbonDay() : null },
      include: productInclude(new Date()),
    });
    return withPromotion(product);
  }

  /** A secção tem de ser da ementa da mesma loja. */
  private async assertMenuSection(storeId: string, sectionId: string) {
    const section = await this.prismaService.menuSection.findFirst({
      where: { id: sectionId, store_id: storeId },
      select: { id: true },
    });
    if (!section) {
      throw new BadRequestException(
        errorBody(
          'menu_section_not_found',
          'Essa secção não existe na ementa da loja.',
        ),
      );
    }
  }

  async findAllProducts(query: ListProductsQueryDto) {
    return this.listProducts({ is_active: true }, query);
  }

  /**
   * Marketing: os pratos do dia que se servem hoje (em Lisboa) nos
   * restaurantes que os promovem no início da app. À venda (sem "esgotado
   * hoje" e com unidades, se as contam); os dos restaurantes abertos
   * primeiro. Cada um com a loja (nome, logótipo, cozinha, a frase do
   * destaque e se está aberta agora).
   */
  async findDailyDishes(now: Date = new Date()) {
    const weekday = weekdayOf(lisbonParts(now).day);
    const dishes = await this.prismaService.product.findMany({
      where: {
        is_active: true,
        available_days: { has: weekday },
        store: { promote_daily_dish: true },
        AND: [
          { OR: [{ sold_out_until: null }, { sold_out_until: { lte: now } }] },
          { OR: [{ track_stock: false }, { stock: { gt: 0 } }] },
        ],
      },
      include: {
        ...productInclude(now),
        store: {
          select: {
            id: true,
            name: true,
            profile_image: true,
            cuisine: true,
            daily_dish_tagline: true,
            opening_hours: true,
            closures: true,
            paused_until: true,
            temporarily_closed: true,
          },
        },
      },
      orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
      take: MAX_DAILY_DISHES_HOME,
    });

    return dishes
      .map(({ store, ...dish }) => {
        const {
          opening_hours,
          closures,
          paused_until,
          temporarily_closed,
          ...shown
        } = store;
        const is_open = storeStatus(
          availabilityOf({
            opening_hours,
            closures,
            paused_until,
            temporarily_closed,
          }),
          now,
        ).open;
        return { ...withPromotion(dish), store: { ...shown, is_open } };
      })
      .sort((a, b) => Number(b.store.is_open) - Number(a.store.is_open));
  }

  async findProductById(id: string) {
    const product = await this.prismaService.product.findUnique({
      where: { id },
      include: productInclude(new Date()),
    });

    if (!product || !product.is_active) {
      throw new NotFoundException('Product not found');
    }

    return withPromotion(product);
  }

  async updateProduct(
    id: string,
    userId: string,
    data: UpdateProductDto,
    file?: Express.Multer.File,
  ) {
    const product = await this.findOwnProduct(id, userId);

    if (data.menu_section_id) {
      await this.assertMenuSection(product.store_id, data.menu_section_id);
    }

    if (data.category_id) {
      const category = await this.prismaService.category.findUnique({
        where: { id: data.category_id },
      });

      if (!category) {
        throw new BadRequestException('Categoria não encontrada');
      }
    }

    const imageUrl = file ? await this.uploadImage(file) : data.image_url;
    const updated = await this.prismaService.product.update({
      where: { id },
      data: {
        ...data,
        ...(data.available_days && {
          available_days: normalizeDays(data.available_days),
        }),
        image_url: imageUrl,
      },
      include: productInclude(new Date()),
    });
    return withPromotion(updated);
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
   * filtrar pela pesquisa, pela categoria do produto, pela categoria e país
   * da loja e pelos que estão em promoção. Com a categoria do produto, diz
   * também que lojas os vendem. Cada um traz `promotion` (ou null).
   */
  private async listProducts(
    where: Prisma.ProductWhereInput,
    {
      page,
      limit,
      q,
      sort = 'recent',
      store_category: storeCategories,
      category: categories,
      country: countries,
      on_sale: onSale,
    }: ListProductsQueryDto,
  ) {
    const now = new Date();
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
    if (categories?.length) {
      // As bebidas de qualquer loja, e tudo o que vende uma loja de bebidas
      conditions.push({
        OR: [
          { category: { OR: oneOf(categories).map((name) => ({ name })) } },
          {
            store: { OR: oneOf(categories).map((category) => ({ category })) },
          },
        ],
      });
    }
    if (countries?.length) {
      conditions.push({
        store: {
          OR: oneOf(countries).map((origin_country) => ({ origin_country })),
        },
      });
    }
    if (onSale) {
      conditions.push({ promotions: { some: runningPromotionWhere(now) } });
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

    const [products, total, sellers] = await Promise.all([
      this.prismaService.product.findMany({
        where: filter,
        include: productInclude(now),
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
      }),
      this.prismaService.product.count({ where: filter }),
      categories?.length
        ? this.prismaService.product.findMany({
            where: filter,
            distinct: ['store_id'],
            select: { store_id: true },
            take: MAX_CATEGORY_STORES,
          })
        : undefined,
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: products.map(withPromotion),
      ...(sellers && { store_ids: sellers.map((p) => p.store_id) }),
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
