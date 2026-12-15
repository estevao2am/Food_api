import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import { GeocodingService } from './geocoding.service';
import { localityOf, StoreLocationService } from './store-location.service';
import { PrismaService } from '../prisma/prisma.service';

const ALMADA = { latitude: 38.679, longitude: -9.1569 };

describe('StoreLocationService', () => {
  const prisma = {
    store: { findFirst: jest.fn(), update: jest.fn() },
  };
  const geocoding = { geocode: jest.fn() };
  const service = new StoreLocationService(
    prisma as unknown as PrismaService,
    geocoding as unknown as GeocodingService,
  );
  const store = (fields: Record<string, unknown>) => ({
    id: 'store_1',
    address: 'Rua Capitão Leitão, 10, Almada',
    latitude: null,
    longitude: null,
    ...fields,
  });

  beforeEach(() => jest.clearAllMocks());

  it('usa as coordenadas já guardadas, sem procurar a morada', async () => {
    prisma.store.findFirst.mockResolvedValue(store(ALMADA));

    await expect(service.findLocation('store_1')).resolves.toEqual({
      ...ALMADA,
      approximate: false,
    });
    expect(geocoding.geocode).not.toHaveBeenCalled();
  });

  it('procura a morada uma vez e guarda as coordenadas na loja', async () => {
    prisma.store.findFirst.mockResolvedValue(store({}));
    geocoding.geocode.mockResolvedValue(ALMADA);

    await expect(service.findLocation('store_1')).resolves.toEqual({
      ...ALMADA,
      approximate: false,
    });
    expect(geocoding.geocode).toHaveBeenCalledWith(
      'Rua Capitão Leitão, 10, Almada',
    );
    expect(prisma.store.update).toHaveBeenCalledWith({
      where: { id: 'store_1' },
      data: ALMADA,
    });
  });

  it('sem a morada exata, mostra a localidade como aproximada (sem a guardar)', async () => {
    prisma.store.findFirst.mockResolvedValue(store({}));
    geocoding.geocode.mockResolvedValueOnce(null).mockResolvedValueOnce(ALMADA);

    await expect(service.findLocation('store_1')).resolves.toEqual({
      ...ALMADA,
      approximate: true,
    });
    expect(geocoding.geocode).toHaveBeenLastCalledWith('Almada');
    expect(prisma.store.update).not.toHaveBeenCalled();
  });

  it('responde 404 sem loja, sem morada ou se a morada não existe', async () => {
    prisma.store.findFirst.mockResolvedValueOnce(null);
    await expect(service.findLocation('x')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.store.findFirst.mockResolvedValueOnce(store({ address: '  ' }));
    await expect(service.findLocation('store_1')).rejects.toMatchObject({
      response: { code: 'store_has_no_address' },
    });

    prisma.store.findFirst.mockResolvedValueOnce(store({}));
    geocoding.geocode.mockResolvedValue(null);
    await expect(service.findLocation('store_1')).rejects.toMatchObject({
      response: { code: 'address_not_found' },
    });
  });

  it('responde 503 se o mapa não responder', async () => {
    prisma.store.findFirst.mockResolvedValue(store({}));
    geocoding.geocode.mockRejectedValue(new Error('timeout'));

    await expect(service.findLocation('store_1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('localityOf: o que vem depois da última vírgula', () => {
    expect(localityOf('Rua Augusta, 25, Lisboa')).toBe('Lisboa');
    expect(localityOf('Lisboa')).toBe('');
  });
});
