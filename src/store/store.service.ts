import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { PrismaService } from '../prisma/prisma.service';
import { CreateStoreDto, UpdateStoreDto } from './dto/store';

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

    return store;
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
          created_at: true,
        },
      }),
      this.prismaService.store.count(),
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: stores,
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
