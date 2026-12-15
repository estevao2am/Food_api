import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { v2 as cloudinary } from 'cloudinary';
import { Writable } from 'node:stream';

import { StoresService } from './store.service';
import { PrismaService } from '../prisma/prisma.service';

jest.mock('cloudinary', () => ({
  v2: { config: jest.fn(), uploader: { upload_stream: jest.fn() } },
}));

type UploadCallback = (error?: Error, result?: { secure_url: string }) => void;
type UploadOptions = {
  public_id: string;
  folder?: string;
  resource_type?: string;
};
type UpdateArgs = {
  where: { id: string };
  data: Record<string, unknown>;
};

/** Simula o Cloudinary: aceita o ficheiro e devolve um link com o public_id. */
const fakeUpload = (options: UploadOptions, callback: UploadCallback) =>
  new Writable({
    write(_chunk, _encoding, next) {
      next();
    },
    final(done) {
      callback(undefined, {
        secure_url: `https://cdn.test/${options.public_id}`,
      });
      done();
    },
  });

const myStore = { id: 'store_1', name: 'Elantra', owner: {}, products: [] };

describe('StoresService.updateMyStore', () => {
  let service: StoresService;

  const prisma = {
    store: {
      findUnique: jest.fn(),
      update: jest.fn<Promise<unknown>, [UpdateArgs]>(),
    },
    // As avaliações da loja (store-ratings): ainda nenhuma
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const uploadStream = cloudinary.uploader
    .upload_stream as unknown as jest.Mock<
    Writable,
    [UploadOptions, UploadCallback]
  >;

  beforeEach(async () => {
    jest.clearAllMocks();
    uploadStream.mockImplementation(fakeUpload);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StoresService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get<StoresService>(StoresService);
  });

  it('responde 404 a quem ainda não tem loja', async () => {
    prisma.store.findUnique.mockResolvedValue(null);

    await expect(
      service.updateMyStore('user_1', { name: 'Elantra' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.store.update).not.toHaveBeenCalled();
  });

  it('só muda o que vier, e texto vazio apaga a descrição', async () => {
    prisma.store.findUnique
      .mockResolvedValueOnce({ id: 'store_1' })
      .mockResolvedValueOnce(myStore);

    await expect(
      service.updateMyStore('user_1', {
        name: 'Elantra',
        description: '',
      }),
    ).resolves.toEqual({
      ...myStore,
      is_open: true,
      // Ainda sem avaliações nem carteira verificada
      rating: null,
      reviews: 0,
      verified: false,
    });

    const [{ where, data }] = prisma.store.update.mock.calls[0];
    expect(where).toEqual({ id: 'store_1' });
    expect(data).toMatchObject({ name: 'Elantra', description: null });
    // O que não veio fica como estava (undefined = o Prisma não mexe)
    for (const field of [
      'address',
      'category',
      'profile_image',
      'cover_image',
    ]) {
      expect(data[field]).toBeUndefined();
    }
    expect(uploadStream).not.toHaveBeenCalled();
  });

  it('grava o telefone, e texto vazio apaga-o', async () => {
    prisma.store.findUnique
      .mockResolvedValueOnce({ id: 'store_1' })
      .mockResolvedValueOnce(myStore)
      .mockResolvedValueOnce({ id: 'store_1' })
      .mockResolvedValueOnce(myStore);

    await service.updateMyStore('user_1', { phone: '912345678' });
    await service.updateMyStore('user_1', { phone: '' });

    expect(prisma.store.update.mock.calls[0][0].data.phone).toBe('912345678');
    expect(prisma.store.update.mock.calls[1][0].data.phone).toBeNull();
  });

  it('envia a capa nova para o Cloudinary e guarda o link', async () => {
    prisma.store.findUnique
      .mockResolvedValueOnce({ id: 'store_1' })
      .mockResolvedValueOnce(myStore);

    await service.updateMyStore(
      'user_1',
      {},
      { cover_image: [{ buffer: Buffer.from('img') } as Express.Multer.File] },
    );

    expect(uploadStream).toHaveBeenCalledTimes(1);
    expect(uploadStream.mock.calls[0][0]).toMatchObject({
      folder: 'stores',
      resource_type: 'image',
    });
    const [{ data }] = prisma.store.update.mock.calls[0];
    expect(data.cover_image).toMatch(/^https:\/\/cdn\.test\/\d+-cover$/);
    expect(data.profile_image).toBeUndefined();
  });
});

describe('StoresService: a casa do restaurante', () => {
  let service: StoresService;

  const restaurant = {
    id: 'store_1',
    category: 'Restaurante',
    gallery: ['https://cdn.test/sala', 'https://cdn.test/esplanada'],
  };
  const prisma = {
    store: {
      findUnique: jest.fn(),
      update: jest.fn<Promise<unknown>, [UpdateArgs]>(),
    },
    // As avaliações da loja (store-ratings): ainda nenhuma
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const uploadStream = cloudinary.uploader
    .upload_stream as unknown as jest.Mock<
    Writable,
    [UploadOptions, UploadCallback]
  >;
  const photo = { buffer: Buffer.from('img') } as Express.Multer.File;

  beforeEach(async () => {
    jest.clearAllMocks();
    uploadStream.mockImplementation(fakeUpload);
    // 1.º a loja (ownRestaurantId), depois a loja toda (findMyStore). O reset
    // tira o que sobrou de um teste que parou antes (ex.: um erro)
    prisma.store.findUnique
      .mockReset()
      .mockResolvedValueOnce(restaurant)
      .mockResolvedValueOnce(myStore);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StoresService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    service = module.get<StoresService>(StoresService);
  });

  it('grava a casa e os contactos; texto vazio apaga, o que não vem fica', async () => {
    await service.updateRestaurant('owner', {
      story: '  Desde 1998 a servir muamba.  ',
      chef_name: '',
      phone: '912345678',
      amenities: ['terrace', 'wifi'],
      set_menu_price: 950,
      catering: true,
    });
    const [{ data }] = prisma.store.update.mock.calls[0];
    expect(data).toMatchObject({
      story: 'Desde 1998 a servir muamba.',
      chef_name: null,
      phone: '912345678',
      amenities: ['terrace', 'wifi'],
      set_menu_price: 950,
      catering: true,
    });
    expect(data.website).toBeUndefined();
    expect(data.gallery).toBeUndefined();
  });

  it('recusa um ano de abertura no futuro', async () => {
    await expect(
      service.updateRestaurant('owner', {
        founded_year: new Date().getFullYear() + 1,
      }),
    ).rejects.toMatchObject({ response: { code: 'invalid_founded_year' } });
    expect(prisma.store.update).not.toHaveBeenCalled();
  });

  it('na galeria só tira ou reordena fotos que já lá estão', async () => {
    await service.updateRestaurant('owner', {
      gallery: ['https://cdn.test/esplanada'],
    });
    expect(prisma.store.update.mock.calls[0][0].data.gallery).toEqual([
      'https://cdn.test/esplanada',
    ]);

    prisma.store.findUnique.mockReset().mockResolvedValueOnce(restaurant);
    await expect(
      service.updateRestaurant('owner', {
        gallery: ['https://outro-site.test/foto.jpg'],
      }),
    ).rejects.toMatchObject({ response: { code: 'invalid_gallery' } });
  });

  it('envia as fotos do espaço para o Cloudinary e junta-as ao fim', async () => {
    await service.addGalleryPhotos('owner', [photo, photo]);
    expect(uploadStream).toHaveBeenCalledTimes(2);
    const [{ data }] = prisma.store.update.mock.calls[0];
    expect(data.gallery).toEqual({
      push: [
        expect.stringMatching(/-gallery-0$/),
        expect.stringMatching(/-gallery-1$/),
      ],
    });
  });

  it('não passa das 12 fotos', async () => {
    prisma.store.findUnique
      .mockReset()
      .mockResolvedValueOnce({ ...restaurant, gallery: Array(11).fill('x') });
    await expect(
      service.addGalleryPhotos('owner', [photo, photo]),
    ).rejects.toMatchObject({ response: { code: 'gallery_full' } });
    expect(uploadStream).not.toHaveBeenCalled();
  });

  it('só os restaurantes têm a casa', async () => {
    prisma.store.findUnique
      .mockReset()
      .mockResolvedValueOnce({ ...restaurant, category: 'Mercearia' });
    await expect(
      service.updateRestaurant('owner', { story: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'not_a_restaurant' } });
  });
});
