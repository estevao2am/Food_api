import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../prisma/prisma.service';
import { AdminGuard, adminEmails, isAdminEmail } from './admin.guard';

const contextFor = (user?: { sub?: string }) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe('adminEmails', () => {
  it('lê a lista sem espaços, em minúsculas e sem entradas vazias', () => {
    expect([...adminEmails(' Ana@Coentros.pt, ,ops@coentros.pt ,')]).toEqual([
      'ana@coentros.pt',
      'ops@coentros.pt',
    ]);
    expect(adminEmails(undefined).size).toBe(0);
  });
});

describe('isAdminEmail', () => {
  const config = (value?: string) =>
    ({ get: () => value }) as unknown as ConfigService;

  it('compara sem maiúsculas nem espaços', () => {
    expect(isAdminEmail(config('ana@coentros.pt'), ' Ana@Coentros.PT ')).toBe(
      true,
    );
    expect(isAdminEmail(config('ana@coentros.pt'), 'loja@example.pt')).toBe(
      false,
    );
    expect(isAdminEmail(config(undefined), 'ana@coentros.pt')).toBe(false);
  });
});

describe('AdminGuard', () => {
  const prisma = { user: { findUnique: jest.fn() } };
  let admins: string | undefined;
  const guard = new AdminGuard(
    prisma as unknown as PrismaService,
    { get: () => admins } as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    admins = 'ana@coentros.pt';
  });

  it('deixa entrar quem está em ADMIN_EMAILS (sem olhar a maiúsculas)', async () => {
    prisma.user.findUnique.mockResolvedValue({ email: 'Ana@Coentros.PT' });
    await expect(
      guard.canActivate(contextFor({ sub: 'user_1' })),
    ).resolves.toBe(true);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'user_1' },
      select: { email: true },
    });
  });

  it('recusa quem não está na lista', async () => {
    prisma.user.findUnique.mockResolvedValue({ email: 'loja@example.pt' });
    await expect(
      guard.canActivate(contextFor({ sub: 'user_2' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('recusa quem já não existe', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      guard.canActivate(contextFor({ sub: 'user_gone' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('sem ADMIN_EMAILS ninguém entra (nem se consulta a base de dados)', async () => {
    admins = '';
    await expect(
      guard.canActivate(contextFor({ sub: 'user_1' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('sem sessão responde 401', async () => {
    await expect(guard.canActivate(contextFor())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
