import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { GoogleLinkService } from './google-link.service';

const JWT_SECRET = 's'.repeat(40);

describe('GoogleLinkService', () => {
  // Como no UsersModule: o JwtService já vem com a chave dos tokens de acesso
  const jwt = new JwtService({ secret: JWT_SECRET });
  const config = new ConfigService({ JWT_SECRET });
  const service = new GoogleLinkService(jwt, config);
  const link = { userId: 'user_1', email: 'ana@gmail.com' };

  afterEach(() => jest.restoreAllMocks());

  it('lê a conta e o e-mail da prova que criou', async () => {
    const token = await service.create(link);
    await expect(service.read(token)).resolves.toEqual(link);
  });

  it('não serve como token de acesso (o AuthGuard verifica com o JWT_SECRET)', async () => {
    const token = await service.create(link);
    await expect(
      jwt.verifyAsync(token, { secret: JWT_SECRET }),
    ).rejects.toThrow();
  });

  it('um token de acesso não serve como prova', async () => {
    const access = await jwt.signAsync({ sub: 'user_1' });
    await expect(service.read(access)).resolves.toBeNull();
  });

  it('expira ao fim de 10 minutos', async () => {
    // Só o relógio (com timers falsos o jsonwebtoken nunca responde)
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(Date.parse('2026-12-21T10:00:00Z'));
    const token = await service.create(link);

    now.mockReturnValue(Date.parse('2026-12-21T10:09:00Z'));
    await expect(service.read(token)).resolves.toEqual(link);

    now.mockReturnValue(Date.parse('2026-12-21T10:11:00Z'));
    await expect(service.read(token)).resolves.toBeNull();
  });

  it('recusa uma prova alterada', async () => {
    const [header, , signature] = (await service.create(link)).split('.');
    const forged = Buffer.from(
      JSON.stringify({ sub: 'user_2', email: 'ana@gmail.com' }),
    ).toString('base64url');
    await expect(
      service.read(`${header}.${forged}.${signature}`),
    ).resolves.toBeNull();
  });
});
