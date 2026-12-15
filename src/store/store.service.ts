import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateStoreDto,
  ReplaceMenuSectionsDto,
  UpdateRestaurantDto,
  UpdateStoreAvailabilityDto,
  UpdateStoreDto,
  UpdateStoreHoursDto,
  UpdateStoreShippingDto,
} from './dto/store';
import { normalizeCarriers } from './shipping';
import { reviewerName, withRating, withRatings } from './store-ratings';
import { MAX_GALLERY_PHOTOS, isRestaurantCategory } from './restaurant';
import {
  type StoreAvailability,
  type StoreClosure,
  type WeeklyHours,
  storeStatus,
  upcomingClosures,
  validateClosures,
  validateWeeklyHours,
} from './opening-hours';

/** Pausa mais longa que se aceita (para mais tempo há o "fechada até reabrir"). */
const MAX_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;

type AvailabilityColumns = {
  opening_hours: Prisma.JsonValue | null;
  closures: Prisma.JsonValue | null;
  paused_until: Date | null;
  temporarily_closed: boolean;
};

/** Os campos do horário de uma loja, como o opening-hours.ts os usa. */
export function availabilityOf(store: AvailabilityColumns): StoreAvailability {
  return {
    opening_hours: (store.opening_hours as WeeklyHours | null) ?? null,
    closures: (store.closures as StoreClosure[] | null) ?? null,
    paused_until: store.paused_until,
    temporarily_closed: store.temporarily_closed,
  };
}

/** O que o perfil público de uma loja mostra (GET /store/:id/profile). */
const PUBLIC_PROFILE_SELECT = {
  id: true,
  name: true,
  description: true,
  category: true,
  origin_country: true,
  address: true,
  profile_image: true,
  cover_image: true,
  latitude: true,
  longitude: true,
  opening_hours: true,
  closures: true,
  paused_until: true,
  temporarily_closed: true,
  // Restaurantes
  cuisine: true,
  price_level: true,
  prep_minutes: true,
  accepts_reservations: true,
  max_party_size: true,
  reservations_auto_confirm: true,
  reservation_slot_capacity: true,
  reservation_notice_minutes: true,
  reservation_days_ahead: true,
  story: true,
  founded_year: true,
  chef_name: true,
  seats: true,
  directions: true,
  amenities: true,
  payment_options: true,
  gallery: true,
  phone: true,
  whatsapp: true,
  instagram: true,
  website: true,
  set_menu_price: true,
  set_menu_includes: true,
  set_menu_when: true,
  catering: true,
  catering_notes: true,
  promote_daily_dish: true,
  daily_dish_tagline: true,
  shipping_carriers: true,
  // Só para o selo de verificada (ver withRatings): não sai na resposta
  wallet_status: true,
  created_at: true,
} satisfies Prisma.StoreSelect;

/** Notas por página na lista de avaliações de uma loja. */
const MAX_REVIEWS_PAGE = 50;

/** Junta `is_open` (se recebe pedidos agora) aos dados da loja. */
function withOpenState<T extends AvailabilityColumns>(
  store: T,
): T & { is_open: boolean } {
  return { ...store, is_open: storeStatus(availabilityOf(store)).open };
}

@Injectable()
export class StoresService {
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

  async createStore(
    data: CreateStoreDto,
    userId: string,
    files?: {
      profile_image?: Express.Multer.File[];
      cover_image?: Express.Multer.File[];
    },
  ) {
    const existingStore = await this.prismaService.store.findUnique({
      where: {
        owner_id: userId,
      },
    });

    if (existingStore) {
      throw new ConflictException('O usuário já possui uma loja');
    }
    // Upload images if provided
    let profileUrl: string | undefined;
    let coverUrl: string | undefined;

    if (files?.profile_image && files.profile_image[0]) {
      profileUrl = await this.uploadImage(files.profile_image[0], 'profile');
    }

    if (files?.cover_image && files.cover_image[0]) {
      coverUrl = await this.uploadImage(files.cover_image[0], 'cover');
    }

    const store = await this.prismaService.store.create({
      data: {
        ...data,

        profile_image: profileUrl,
        cover_image: coverUrl,

        owner: {
          connect: {
            id: userId,
          },
        },
      },

      include: {
        owner: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
          },
        },
        products: {
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            image_url: true,
            stock: true,
          },
        },
      },
    });

    // Já criou: o lembrete "Ainda pretende criar a sua loja?" deixa de fazer sentido
    await this.prismaService.storeDraft.deleteMany({
      where: { user_id: userId },
    });

    return store;
  }

  async findById(id: string) {
    const store = await this.prismaService.store.findUnique({
      where: {
        id,
        // As encerradas pelo dono já não existem para quem as procura
        deleted_at: null,
      },

      include: {
        owner: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            email: true,
          },
        },
      },
    });

    if (!store) {
      throw new NotFoundException('Loja não encontrada');
    }

    return withOpenState(
      await withRating(this.prismaService, store, { keepWalletStatus: true }),
    );
  }

  async findAllStores(page = 1, requestedLimit = 30) {
    const limit = Math.min(Math.max(Math.trunc(requestedLimit) || 30, 1), 50);
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const [stores, total] = await Promise.all([
      this.prismaService.store.findMany({
        // As encerradas pelo dono saem da montra
        where: { deleted_at: null },
        skip: (safePage - 1) * limit,
        take: limit,
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          name: true,
          description: true,
          category: true,
          origin_country: true,
          address: true,
          profile_image: true,
          cover_image: true,
          latitude: true,
          longitude: true,
          opening_hours: true,
          closures: true,
          paused_until: true,
          temporarily_closed: true,
          // Restaurantes
          cuisine: true,
          price_level: true,
          prep_minutes: true,
          accepts_reservations: true,
          max_party_size: true,
          reservations_auto_confirm: true,
          shipping_carriers: true,
          // Só para o selo de verificada (ver withRatings): não sai na resposta
          wallet_status: true,
          created_at: true,
        },
      }),
      this.prismaService.store.count({ where: { deleted_at: null } }),
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: (await withRatings(this.prismaService, stores)).map(withOpenState),
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1,
      },
    };
  }

  async findMyStore(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: {
        owner_id: userId,
      },

      include: {
        owner: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            email: true,
          },
        },
        products: {
          where: { is_active: true },
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            image_url: true,
            stock: true,
          },
        },
      },
    });

    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }

    return withOpenState(
      await withRating(this.prismaService, store, { keepWalletStatus: true }),
    );
  }

  /**
   * As transportadoras com que a loja envia (a predefinida fica sempre).
   * Devolve a lista guardada.
   */
  async updateShipping(userId: string, data: UpdateStoreShippingDto) {
    const store = await this.ownStoreId(userId);
    const updated = await this.prismaService.store.update({
      where: { id: store.id },
      data: { shipping_carriers: normalizeCarriers(data.carriers) },
      select: { shipping_carriers: true },
    });
    return updated;
  }

  /**
   * As avaliações de uma loja (público): a média, quantas há de cada nota e
   * as mais recentes, com o texto (só o nome e a inicial de quem avaliou).
   */
  async findReviews(storeId: string, page = 1, requestedLimit = 20) {
    const store = await this.prismaService.store.findUnique({
      where: { id: storeId, deleted_at: null },
      select: { id: true },
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Loja não encontrada.'),
      );
    }

    const limit = Math.min(
      Math.max(Math.trunc(requestedLimit) || 20, 1),
      MAX_REVIEWS_PAGE,
    );
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const where: Prisma.OrderWhereInput = {
      rating: { not: null },
      order_stores: { some: { store_id: storeId } },
    };

    const [groups, orders] = await Promise.all([
      this.prismaService.order.groupBy({
        by: ['rating'],
        where,
        _count: { _all: true },
      }),
      this.prismaService.order.findMany({
        where,
        orderBy: [
          { reviewed_at: { sort: 'desc', nulls: 'last' } },
          { updated_at: 'desc' },
        ],
        skip: (safePage - 1) * limit,
        take: limit,
        select: {
          id: true,
          rating: true,
          review: true,
          reviewed_at: true,
          updated_at: true,
          user: { select: { first_name: true, last_name: true } },
        },
      }),
    ]);

    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let total = 0;
    let sum = 0;
    for (const group of groups) {
      const rating = group.rating as 1 | 2 | 3 | 4 | 5;
      distribution[rating] = group._count._all;
      total += group._count._all;
      sum += rating * group._count._all;
    }
    const totalPages = Math.ceil(total / limit);

    return {
      summary: {
        rating: total ? Math.round((sum / total) * 10) / 10 : null,
        reviews: total,
        distribution,
      },
      data: orders.map((order) => ({
        id: order.id,
        rating: order.rating!,
        review: order.review,
        reviewed_at: order.reviewed_at ?? order.updated_at,
        author: reviewerName(order.user.first_name, order.user.last_name),
      })),
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1,
      },
    };
  }

  /**
   * Horário semanal e encerramentos da loja de quem tem a sessão.
   * Os encerramentos que já acabaram não se guardam. Devolve como o GET /store/me.
   */
  async updateHours(userId: string, data: UpdateStoreHoursDto) {
    const store = await this.ownStoreId(userId);

    const hoursError =
      data.opening_hours === null
        ? null
        : validateWeeklyHours(data.opening_hours);
    const closuresError = validateClosures(data.closures);
    if (hoursError || closuresError) {
      throw new BadRequestException(
        errorBody('invalid_opening_hours', (hoursError ?? closuresError)!),
      );
    }

    const closures = upcomingClosures(data.closures).map((c) => ({
      from: c.from,
      to: c.to,
      ...(c.reason?.trim() ? { reason: c.reason.trim() } : {}),
    }));

    await this.prismaService.store.update({
      where: { id: store.id },
      data: {
        opening_hours:
          data.opening_hours === null
            ? Prisma.DbNull
            : (data.opening_hours as unknown as Prisma.InputJsonValue),
        closures,
      },
    });

    return this.findMyStore(userId);
  }

  /**
   * Pausa (até uma hora, no máximo 7 dias) ou fecho até reabrir. Só muda o
   * que vier: `paused_until: null` tira a pausa, `temporarily_closed: false` reabre.
   */
  async updateAvailability(userId: string, data: UpdateStoreAvailabilityDto) {
    const store = await this.ownStoreId(userId);

    let pausedUntil: Date | null | undefined;
    if (data.paused_until !== undefined) {
      pausedUntil = data.paused_until ? new Date(data.paused_until) : null;
      const now = Date.now();
      if (
        pausedUntil &&
        (pausedUntil.getTime() <= now ||
          pausedUntil.getTime() > now + MAX_PAUSE_MS)
      ) {
        throw new BadRequestException(
          errorBody(
            'invalid_pause',
            'A pausa tem de acabar no futuro, no máximo daqui a 7 dias.',
          ),
        );
      }
    }

    await this.prismaService.store.update({
      where: { id: store.id },
      data: {
        paused_until: pausedUntil,
        temporarily_closed: data.temporarily_closed,
      },
    });

    return this.findMyStore(userId);
  }

  private async ownStoreId(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    return store;
  }

  /** A loja de quem tem a sessão, que tem de ser um restaurante. */
  private async ownRestaurantId(userId: string) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true, category: true, gallery: true },
    });
    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }
    if (!isRestaurantCategory(store.category)) {
      throw new BadRequestException(
        errorBody(
          'not_a_restaurant',
          'Só os restaurantes têm esta opção. Em Editar informações, mude o tipo para «Restaurante».',
        ),
      );
    }
    return store;
  }

  // ---------- Restaurantes ----------

  /**
   * Perfil do restaurante: cozinha, preço médio, tempo de preparação,
   * reservas, a casa (história, serviços, pagamentos, fotos), contactos, menu
   * do dia e encomendas para festas. Só muda o que vier; null limpa.
   * Devolve a loja como o GET /store/me.
   */
  async updateRestaurant(userId: string, data: UpdateRestaurantDto) {
    const store = await this.ownRestaurantId(userId);

    if (
      data.founded_year != null &&
      data.founded_year > new Date().getFullYear()
    ) {
      throw new BadRequestException(
        errorBody(
          'invalid_founded_year',
          'O ano de abertura não pode ser no futuro.',
        ),
      );
    }

    // Na galeria só ficam fotos que já lá estavam (tirar ou mudar a ordem)
    if (data.gallery) {
      const current = new Set(store.gallery);
      if (data.gallery.some((url) => !current.has(url))) {
        throw new BadRequestException(
          errorBody(
            'invalid_gallery',
            'As fotos novas enviam-se pelo botão «Adicionar fotos».',
          ),
        );
      }
    }

    // undefined = não mexe; texto vazio ou null = apaga
    const text = (value: string | null | undefined) =>
      value === undefined ? undefined : value?.trim() || null;

    await this.prismaService.store.update({
      where: { id: store.id },
      data: {
        cuisine: text(data.cuisine),
        price_level: data.price_level,
        prep_minutes: data.prep_minutes,
        accepts_reservations: data.accepts_reservations,
        max_party_size: data.max_party_size,
        // Reservas
        reservations_auto_confirm: data.reservations_auto_confirm,
        reservation_slot_capacity: data.reservation_slot_capacity,
        reservation_notice_minutes: data.reservation_notice_minutes,
        reservation_days_ahead: data.reservation_days_ahead,
        // A casa
        story: text(data.story),
        founded_year: data.founded_year,
        chef_name: text(data.chef_name),
        seats: data.seats,
        directions: text(data.directions),
        amenities: data.amenities,
        payment_options: data.payment_options,
        gallery: data.gallery,
        // Contactos
        phone: text(data.phone),
        whatsapp: text(data.whatsapp),
        instagram: text(data.instagram),
        website: text(data.website),
        // Menu do dia
        set_menu_price: data.set_menu_price,
        set_menu_includes: text(data.set_menu_includes),
        set_menu_when: text(data.set_menu_when),
        // Encomendas para festas
        catering: data.catering,
        catering_notes: text(data.catering_notes),
        // Marketing: prato do dia no início
        promote_daily_dish: data.promote_daily_dish,
        daily_dish_tagline: text(data.daily_dish_tagline),
      },
    });
    return this.findMyStore(userId);
  }

  /**
   * Fotos do espaço: junta as enviadas ao fim da galeria (até
   * MAX_GALLERY_PHOTOS). Devolve a loja como o GET /store/me.
   */
  async addGalleryPhotos(userId: string, files: Express.Multer.File[]) {
    const store = await this.ownRestaurantId(userId);
    if (files.length === 0) {
      throw new BadRequestException(
        errorBody('no_photos', 'Escolha pelo menos uma foto.'),
      );
    }
    const room = MAX_GALLERY_PHOTOS - store.gallery.length;
    if (files.length > room) {
      throw new BadRequestException(
        errorBody(
          'gallery_full',
          room <= 0
            ? `A galeria já tem ${MAX_GALLERY_PHOTOS} fotos. Tire uma para pôr outra.`
            : `Só cabem mais ${room} ${room === 1 ? 'foto' : 'fotos'} (máximo ${MAX_GALLERY_PHOTOS}).`,
        ),
      );
    }

    const urls: string[] = [];
    for (const [i, file] of files.entries()) {
      urls.push(await this.uploadImage(file, `gallery-${i}`));
    }
    await this.prismaService.store.update({
      where: { id: store.id },
      data: { gallery: { push: urls } },
    });
    return this.findMyStore(userId);
  }

  /**
   * O perfil público de uma loja (o que o cliente vê na página dela): sem o
   * dono nem os dados de pagamentos.
   */
  async findPublicProfile(id: string) {
    const store = await this.prismaService.store.findUnique({
      where: { id, deleted_at: null },
      select: PUBLIC_PROFILE_SELECT,
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Loja não encontrada.'),
      );
    }
    return withOpenState(await withRating(this.prismaService, store));
  }

  /** As secções da ementa de uma loja, pela ordem (para quem a vê). */
  async findMenuSections(storeId: string) {
    return this.prismaService.menuSection.findMany({
      where: { store_id: storeId },
      orderBy: { position: 'asc' },
      select: { id: true, name: true, position: true },
    });
  }

  /**
   * Substitui a ementa (as secções, pela ordem). As que já existem mantêm-se
   * (com os pratos), as novas criam-se e as que faltam apagam-se: os pratos
   * delas ficam sem secção. Devolve as secções como ficaram.
   */
  async replaceMenuSections(userId: string, data: ReplaceMenuSectionsDto) {
    const store = await this.ownRestaurantId(userId);

    const names = data.sections.map((s) => s.name.trim());
    if (names.some((name) => !name)) {
      throw new BadRequestException(
        errorBody('invalid_menu', 'Todas as secções têm de ter nome.'),
      );
    }
    const lower = names.map((name) => name.toLocaleLowerCase('pt'));
    if (new Set(lower).size !== lower.length) {
      throw new BadRequestException(
        errorBody('invalid_menu', 'Há duas secções com o mesmo nome.'),
      );
    }

    const existing = await this.prismaService.menuSection.findMany({
      where: { store_id: store.id },
      select: { id: true },
    });
    const existingIds = new Set(existing.map((s) => s.id));
    const unknown = data.sections.find((s) => s.id && !existingIds.has(s.id));
    if (unknown) {
      throw new BadRequestException(
        errorBody(
          'menu_section_not_found',
          'Uma das secções já não existe. Recarregue a ementa.',
        ),
      );
    }
    const keep = new Set(data.sections.flatMap((s) => (s.id ? [s.id] : [])));

    await this.prismaService.$transaction(async (tx) => {
      await tx.menuSection.deleteMany({
        where: { store_id: store.id, id: { notIn: [...keep] } },
      });
      for (const [position, section] of data.sections.entries()) {
        const name = names[position];
        if (section.id) {
          await tx.menuSection.update({
            where: { id: section.id },
            data: { name, position },
          });
        } else {
          await tx.menuSection.create({
            data: { store_id: store.id, name, position },
          });
        }
      }
    });

    return this.findMenuSections(store.id);
  }

  /**
   * Edita a loja de quem tem a sessão. Só muda o que vier; imagens novas
   * substituem as antigas. Devolve a loja como o GET /store/me.
   */
  async updateMyStore(
    userId: string,
    data: UpdateStoreDto,
    files?: {
      profile_image?: Express.Multer.File[];
      cover_image?: Express.Multer.File[];
    },
  ) {
    const store = await this.prismaService.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });

    if (!store) {
      throw new NotFoundException('Você ainda não possui uma loja');
    }

    const profileImage = files?.profile_image?.[0]
      ? await this.uploadImage(files.profile_image[0], 'profile')
      : undefined;
    const coverImage = files?.cover_image?.[0]
      ? await this.uploadImage(files.cover_image[0], 'cover')
      : undefined;

    // undefined = não mexe; texto vazio = apaga
    const optionalText = (value?: string) =>
      value === undefined ? undefined : value || null;

    await this.prismaService.store.update({
      where: { id: store.id },
      data: {
        name: data.name,
        category: data.category,
        origin_country: data.origin_country,
        description: optionalText(data.description),
        address: optionalText(data.address),
        phone: optionalText(data.phone),
        // Morada nova sem coordenadas: as antigas já não servem (o mapa volta
        // a procurá-la; ver StoreLocationService)
        latitude:
          data.latitude ?? (data.address !== undefined ? null : undefined),
        longitude:
          data.longitude ?? (data.address !== undefined ? null : undefined),
        profile_image: profileImage,
        cover_image: coverImage,
      },
    });

    return this.findMyStore(userId);
  }

  private async uploadImage(file: Express.Multer.File, publicIdSuffix: string) {
    const result = await new Promise<UploadApiResponse>((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: 'stores',
          resource_type: 'image',
          public_id: `${Date.now()}-${publicIdSuffix}`,
        },
        (error, res) => {
          if (error || !res) {
            return reject(new Error(error?.message ?? 'Upload sem resposta'));
          }
          resolve(res);
        },
      );

      Readable.from(file.buffer).pipe(uploadStream);
    });

    return result.secure_url;
  }
}
