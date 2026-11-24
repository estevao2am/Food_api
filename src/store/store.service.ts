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
  UpdateStoreAvailabilityDto,
  UpdateStoreDto,
  UpdateStoreHoursDto,
} from './dto/store';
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

    return this.prismaService.store.create({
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
  }

  async findById(id: string) {
    const store = await this.prismaService.store.findUnique({
      where: {
        id,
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

    return withOpenState(store);
  }

  async findAllStores(page = 1, requestedLimit = 30) {
    const limit = Math.min(Math.max(Math.trunc(requestedLimit) || 30, 1), 50);
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const [stores, total] = await Promise.all([
      this.prismaService.store.findMany({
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
          created_at: true,
        },
      }),
      this.prismaService.store.count(),
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: stores.map(withOpenState),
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

    return withOpenState(store);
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
        latitude: data.latitude,
        longitude: data.longitude,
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
