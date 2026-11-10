import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';

import { ProductService } from './product.service';
import { ListProductsQueryDto } from './dto/product';
import { PrismaService } from '../prisma/prisma.service';

describe('ProductService (listagem)', () => {
  let service: ProductService;

  const prisma = {
    product: { findMany: jest.fn(), count: jest.fn() },
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    prisma.product.findMany.mockResolvedValue([]);
    prisma.product.count.mockResolvedValue(0);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    service = module.get<ProductService>(ProductService);
  });

  const list = async (query: Partial<ListProductsQueryDto>) => {
    await service.findAllProducts({ page: 1, limit: 20, ...query });
    const [args] = prisma.product.findMany.mock.calls[0] as [
      { where: Prisma.ProductWhereInput; orderBy: unknown },
    ];
    return args;
  };

  const insensitive = (value: string) => ({
    equals: value,
    mode: Prisma.QueryMode.insensitive,
  });

  it('sem filtros: só os ativos, os mais recentes primeiro', async () => {
    const { where, orderBy } = await list({});

    expect(where).toEqual({ is_active: true });
    expect(orderBy).toEqual([{ created_at: 'desc' }, { id: 'desc' }]);
  });

  it('ordena pelo preço, com desempate estável entre páginas', async () => {
    expect((await list({ sort: 'price_asc' })).orderBy).toEqual([
      { price: 'asc' },
      { created_at: 'desc' },
      { id: 'desc' },
    ]);
    prisma.product.findMany.mockClear();
    expect((await list({ sort: 'price_desc' })).orderBy).toEqual([
      { price: 'desc' },
      { created_at: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('filtra pela categoria e pelo país da loja, em qualquer forma gravada', async () => {
    const { where } = await list({
      q: 'frango',
      store_category: ['restaurante', 'Restaurantes'],
      country: ['AO', 'Angola'],
    });

    expect(where).toEqual({
      AND: [
        { is_active: true },
        {
          OR: [
            { name: { contains: 'frango', mode: 'insensitive' } },
            { description: { contains: 'frango', mode: 'insensitive' } },
          ],
        },
        {
          store: {
            OR: [
              { category: insensitive('restaurante') },
              { category: insensitive('Restaurantes') },
            ],
          },
        },
        {
          store: {
            OR: [
              { origin_country: insensitive('AO') },
              { origin_country: insensitive('Angola') },
            ],
          },
        },
      ],
    });
    // A contagem usa o mesmo filtro
    expect(prisma.product.count).toHaveBeenCalledWith({ where });
  });
});
