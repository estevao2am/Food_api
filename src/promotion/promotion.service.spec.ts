import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { PrismaService } from '../prisma/prisma.service';
import { PromotionService, promotionStatus } from './promotion.service';

describe('PromotionService', () => {
  let service: PromotionService;

  const now = new Date('2026-12-07T12:00:00Z');
  const tomorrow = '2026-12-08T12:00:00.000Z';
  const nextWeek = '2026-12-14T12:00:00.000Z';
  const product = { id: 'p1', name: 'Bitoque', price: 1200, image_url: null };

  const prisma = {
    store: { findUnique: jest.fn() },
    product: { findMany: jest.fn() },
    promotion: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };

  const saved = (data: Record<string, unknown>) => ({
    id: 'promo1',
    store_id: 's1',
    product_id: 'p1',
    created_at: now,
    updated_at: now,
    product,
    ...data,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.store.findUnique.mockResolvedValue({ id: 's1' });
    prisma.product.findMany.mockResolvedValue([product]);
    prisma.promotion.findFirst.mockResolvedValue(null);
    prisma.promotion.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(saved(data)),
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PromotionService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(PromotionService);
  });

  it('o estado: a decorrer, agendada, desligada ou acabada', () => {
    const base = {
      starts_at: now,
      ends_at: new Date(nextWeek),
      is_active: true,
    };
    expect(promotionStatus(base, now)).toBe('active');
    expect(
      promotionStatus({ ...base, starts_at: new Date(tomorrow) }, now),
    ).toBe('scheduled');
    expect(promotionStatus({ ...base, is_active: false }, now)).toBe('paused');
    expect(
      promotionStatus({ ...base, is_active: false, ends_at: now }, now),
    ).toBe('ended');
  });

  it('cria uma promoção por produto, a começar já', async () => {
    const [created] = await service.create(
      'u1',
      { product_ids: ['p1'], discount_percent: 25, ends_at: nextWeek },
      now,
    );

    expect(prisma.promotion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          discount_percent: 25,
          promo_price: null,
          starts_at: now,
          ends_at: new Date(nextWeek),
          is_active: true,
          product_id: 'p1',
          store_id: 's1',
        },
      }),
    );
    expect(created).toMatchObject({
      status: 'active',
      price: 900,
      lowers_price: true,
    });
  });

  it('só produtos ativos da própria loja', async () => {
    prisma.product.findMany.mockResolvedValue([]);
    await expect(
      service.create(
        'u1',
        { product_ids: ['p9'], discount_percent: 10, ends_at: nextWeek },
        now,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['p9'] }, store_id: 's1', is_active: true },
      }),
    );
  });

  it('recusa um preço promocional que não baixa o preço', async () => {
    await expect(
      service.create(
        'u1',
        { product_ids: ['p1'], promo_price: 1200, ends_at: nextWeek },
        now,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recusa percentagem e preço ao mesmo tempo, e datas ao contrário', async () => {
    await expect(
      service.create(
        'u1',
        {
          product_ids: ['p1'],
          discount_percent: 10,
          promo_price: 900,
          ends_at: nextWeek,
        },
        now,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(
        'u1',
        {
          product_ids: ['p1'],
          discount_percent: 10,
          starts_at: nextWeek,
          ends_at: tomorrow,
        },
        now,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('um produto não tem duas promoções ligadas nas mesmas datas', async () => {
    prisma.promotion.findFirst.mockResolvedValue({ product_id: 'p1' });
    await expect(
      service.create(
        'u1',
        { product_ids: ['p1'], discount_percent: 10, ends_at: nextWeek },
        now,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.promotion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          product_id: { in: ['p1'] },
          is_active: true,
          starts_at: { lt: new Date(nextWeek) },
          ends_at: { gt: now },
        },
      }),
    );
  });

  it('desligada não choca com as outras', async () => {
    await service.create(
      'u1',
      {
        product_ids: ['p1'],
        discount_percent: 10,
        ends_at: nextWeek,
        is_active: false,
      },
      now,
    );
    expect(prisma.promotion.findFirst).not.toHaveBeenCalled();
  });

  it('passar para preço promocional tira a percentagem', async () => {
    const current = saved({
      discount_percent: 20,
      promo_price: null,
      starts_at: now,
      ends_at: new Date(nextWeek),
      is_active: true,
    });
    prisma.promotion.findFirst
      .mockResolvedValueOnce(current) // a promoção do dono
      .mockResolvedValueOnce(null); // sem outras nas mesmas datas
    prisma.promotion.update.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...current, ...data }),
    );

    const updated = await service.update(
      'u1',
      'promo1',
      { promo_price: 999 },
      now,
    );

    expect(prisma.promotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          discount_percent: null,
          promo_price: 999,
        }) as Record<string, unknown>,
      }),
    );
    expect(updated.price).toBe(999);
    // A própria promoção não conta como sobreposta
    expect(prisma.promotion.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { not: 'promo1' },
        }) as Record<string, unknown>,
      }),
    );
  });

  it('só o dono mexe na promoção', async () => {
    prisma.promotion.findFirst.mockResolvedValue(null);
    await expect(service.remove('u2', 'promo1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.promotion.delete).not.toHaveBeenCalled();
  });

  it('a lista: as que estão a decorrer primeiro, as que acabaram no fim', async () => {
    prisma.promotion.findMany.mockResolvedValue([
      saved({
        id: 'ended',
        discount_percent: 10,
        promo_price: null,
        starts_at: new Date('2026-11-01T00:00:00Z'),
        ends_at: new Date('2026-11-30T00:00:00Z'),
        is_active: true,
      }),
      saved({
        id: 'scheduled',
        discount_percent: 10,
        promo_price: null,
        starts_at: new Date(tomorrow),
        ends_at: new Date(nextWeek),
        is_active: true,
      }),
      saved({
        id: 'active',
        discount_percent: 10,
        promo_price: null,
        starts_at: now,
        ends_at: new Date(nextWeek),
        is_active: true,
      }),
    ]);

    const list = await service.listMine('u1', now);
    expect(list.map((p) => p.id)).toEqual(['active', 'scheduled', 'ended']);
  });
});
