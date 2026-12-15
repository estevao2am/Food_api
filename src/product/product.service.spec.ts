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

  it('bebidas: as da categoria em qualquer loja e tudo o de uma garrafeira, com as lojas que as vendem', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ store_id: 's1' }, { store_id: 's2' }]);

    const page = await service.findAllProducts({
      page: 1,
      limit: 20,
      category: ['Bebidas'],
    });
    const [[args], [sellers]] = prisma.product.findMany.mock.calls as [
      [{ where: Prisma.ProductWhereInput }],
      [{ where: Prisma.ProductWhereInput; distinct: string[] }],
    ];

    expect(args.where).toEqual({
      AND: [
        { is_active: true },
        {
          OR: [
            { category: { OR: [{ name: insensitive('Bebidas') }] } },
            { store: { OR: [{ category: insensitive('Bebidas') }] } },
          ],
        },
      ],
    });
    expect(sellers.where).toEqual(args.where);
    expect(sellers.distinct).toEqual(['store_id']);
    expect(page.store_ids).toEqual(['s1', 's2']);
  });

  it('sem a categoria do produto não diz as lojas', async () => {
    const page = await service.findAllProducts({ page: 1, limit: 20 });
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveProperty('store_ids');
  });

  it('em promoção: só os que têm uma a decorrer agora', async () => {
    const { where } = await list({ on_sale: true });
    expect(where).toEqual({
      AND: [
        { is_active: true },
        {
          promotions: {
            some: {
              is_active: true,
              starts_at: { lte: expect.any(Date) as Date },
              ends_at: { gt: expect.any(Date) as Date },
            },
          },
        },
      ],
    });
  });

  it('cada produto traz a promoção que vale agora (ou null)', async () => {
    const running = {
      id: 'promo1',
      discount_percent: 20,
      promo_price: null,
      starts_at: new Date('2026-12-01T00:00:00Z'),
      ends_at: new Date('2026-12-31T00:00:00Z'),
    };
    prisma.product.findMany.mockResolvedValue([
      { id: 'a', price: 1500, promotions: [running] },
      { id: 'b', price: 800, promotions: [] },
    ]);
    const page = await service.findAllProducts({ page: 1, limit: 20 });
    expect(page.data).toEqual([
      {
        id: 'a',
        price: 1500,
        promotion: {
          id: 'promo1',
          price: 1200,
          original_price: 1500,
          discount_percent: 20,
          starts_at: running.starts_at,
          ends_at: running.ends_at,
        },
      },
      { id: 'b', price: 800, promotion: null },
    ]);
  });
});

describe('ProductService (pratos do dia no início)', () => {
  let service: ProductService;
  const prisma = { product: { findMany: jest.fn() } };

  beforeEach(async () => {
    jest.resetAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    service = module.get<ProductService>(ProductService);
  });

  // 2026-11-28 é sábado; em novembro Lisboa está em UTC+0
  const saturday = new Date('2026-11-28T13:00:00Z');
  const dinner = { open: '19:00', close: '23:00' };
  const allDay = { open: '10:00', close: '23:00' };
  const week = (range: { open: string; close: string }) =>
    Object.fromEntries(
      ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
        d,
        [range],
      ]),
    );
  const dish = (id: string, hours: Record<string, unknown> | null) => ({
    id,
    name: `Prato ${id}`,
    price: 1000,
    promotions: [],
    store: {
      id: `loja-${id}`,
      name: `Loja ${id}`,
      profile_image: null,
      cuisine: 'Angolana',
      daily_dish_tagline: 'Com sumo grátis',
      opening_hours: hours,
      closures: null,
      paused_until: null,
      temporarily_closed: false,
    },
  });

  it('só os pratos de hoje, à venda, dos restaurantes que os promovem', async () => {
    prisma.product.findMany.mockResolvedValue([]);
    await service.findDailyDishes(saturday);
    const [{ where }] = prisma.product.findMany.mock.calls[0] as [
      { where: Prisma.ProductWhereInput },
    ];
    expect(where).toMatchObject({
      is_active: true,
      available_days: { has: 'sat' },
      store: { promote_daily_dish: true },
    });
    expect(where.AND).toEqual([
      {
        OR: [{ sold_out_until: null }, { sold_out_until: { lte: saturday } }],
      },
      { OR: [{ track_stock: false }, { stock: { gt: 0 } }] },
    ]);
  });

  it('diz se cada restaurante está aberto, os abertos primeiro, sem o horário', async () => {
    prisma.product.findMany.mockResolvedValue([
      dish('fechado', week(dinner)),
      dish('aberto', week(allDay)),
    ]);
    const result = await service.findDailyDishes(saturday);
    expect(result.map((d) => [d.id, d.store.is_open])).toEqual([
      ['aberto', true],
      ['fechado', false],
    ]);
    expect(result[0].store).toEqual({
      id: 'loja-aberto',
      name: 'Loja aberto',
      profile_image: null,
      cuisine: 'Angolana',
      daily_dish_tagline: 'Com sumo grátis',
      is_open: true,
    });
  });
});
