import { ConfigService } from '@nestjs/config';

import { GeocodingService } from './geocoding.service';

describe('GeocodingService', () => {
  const fetchMock = jest.fn();
  const config = { get: jest.fn() };
  let service: GeocodingService;

  const respond = (body: unknown, status = 200) =>
    fetchMock.mockResolvedValueOnce({
      ok: status < 400,
      status,
      json: () => Promise.resolve(body),
    });

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock;
    service = new GeocodingService(config as unknown as ConfigService);
  });

  it('procura em Portugal, com o User-Agent da configuração', async () => {
    config.get.mockReturnValue('app-teste/1.0');
    respond([{ lat: '38.71', lon: '-9.13' }]);

    await expect(
      service.geocode('  Rua Augusta,   25, Lisboa '),
    ).resolves.toEqual({ latitude: 38.71, longitude: -9.13 });
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.searchParams.get('q')).toBe('Rua Augusta, 25, Lisboa');
    expect(url.searchParams.get('countrycodes')).toBe('pt');
    expect(init.headers).toMatchObject({ 'User-Agent': 'app-teste/1.0' });
  });

  it('guarda as respostas: a mesma morada não volta a ser pedida', async () => {
    respond([{ lat: '38.71', lon: '-9.13' }]);
    await service.geocode('Rua Augusta, 25, Lisboa');
    await service.geocode('rua augusta, 25, lisboa');

    respond([]);
    await expect(service.geocode('Rua Que Não Existe')).resolves.toBeNull();
    await expect(service.geocode('Rua Que Não Existe')).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falha se o serviço não responder bem (e não guarda nada)', async () => {
    respond({}, 503);
    await expect(service.geocode('Lisboa')).rejects.toThrow('503');
  });
});
