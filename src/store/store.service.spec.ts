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
    ).resolves.toEqual({ ...myStore, is_open: true });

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
