import type { MailService } from '../config/mail/MailService';
import type { PrismaService } from '../prisma/prisma.service';
import type { VerificationService } from '../verification/verification.service';
import type { AuthTokensService } from './auth-tokens.service';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';

import type { GoogleAuthService, GoogleProfile } from './google-auth.service';
import type { GoogleLinkService } from './google-link.service';
import { UsersService } from './users.service';

const profile: GoogleProfile = {
  sub: 'google-123',
  email: 'Ana@Gmail.com',
  first_name: 'Ana',
  last_name: 'Silva',
  avatar_url: 'https://lh3.googleusercontent.com/a/foto',
};

const googleLogin = {
  code: 'codigo',
  code_verifier: 'v'.repeat(43),
  redirect_uri: 'http://localhost:3000/api/auth/google/callback',
};

const tokens = { access_token: 'access', refresh_token: 'refresh' };

type UserWrite = { where?: unknown; data: Record<string, unknown> };
/** O argumento da 1.ª chamada a prisma.user.create/update. */
const firstWrite = (fn: jest.Mock) => (fn.mock.calls as [UserWrite][])[0][0];

const account = (overrides: Record<string, unknown> = {}) => ({
  id: 'user_1',
  email: 'ana@gmail.com',
  first_name: 'Ana',
  email_verified_at: null as Date | null,
  ...overrides,
});

describe('UsersService', () => {
  const prisma = {
    $transaction: jest.fn(),
    user: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    refreshToken: { updateMany: jest.fn() },
  };
  const authTokens = { issue: jest.fn(), revokeAll: jest.fn() };
  const verification = { consume: jest.fn() };
  const mail = { sendWelcomeEmail: jest.fn() };
  const google = { profileFromCode: jest.fn() };
  const googleLink = { create: jest.fn(), read: jest.fn() };

  const service = new UsersService(
    prisma as unknown as PrismaService,
    authTokens as unknown as AuthTokensService,
    verification as unknown as VerificationService,
    mail as unknown as MailService,
    google as unknown as GoogleAuthService,
    googleLink as unknown as GoogleLinkService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    google.profileFromCode.mockResolvedValue(profile);
    googleLink.create.mockResolvedValue('prova');
    authTokens.issue.mockResolvedValue(tokens);
    prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) =>
      Promise.all(ops),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 2 });
  });

  describe('loginWithGoogle', () => {
    it('cria a conta, já com o e-mail confirmado, e diz que é nova', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.create.mockImplementation(({ data }: UserWrite) =>
        Promise.resolve({ id: 'user_new', ...data }),
      );

      const result = await service.loginWithGoogle(googleLogin);

      expect(firstWrite(prisma.user.create).data).toEqual(
        expect.objectContaining({
          email: 'ana@gmail.com',
          first_name: 'Ana',
          email_verified_at: expect.any(Date) as Date,
        }),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mail.sendWelcomeEmail).toHaveBeenCalledWith(
        'ana@gmail.com',
        'Ana',
      );
      expect(result).toEqual(
        expect.objectContaining({ ...tokens, created: true }),
      );
    });

    it('entra numa conta já confirmada sem lhe mexer', async () => {
      const verified = account({ email_verified_at: new Date('2026-12-01') });
      prisma.user.findFirst.mockResolvedValue(verified);

      const result = await service.loginWithGoogle(googleLogin);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mail.sendWelcomeEmail).not.toHaveBeenCalled();
      expect(result).toEqual({ ...tokens, user: verified, created: false });
    });

    it('numa conta registada com senha e nunca confirmada, não entra nem lhe mexe: pede a senha', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      const error = await service
        .loginWithGoogle(googleLogin)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'google_link_required',
        message: expect.any(String) as string,
        email: 'ana@gmail.com',
        link_token: 'prova',
      });
      expect(googleLink.create).toHaveBeenCalledWith({
        userId: 'user_1',
        email: 'ana@gmail.com',
      });
      // A senha e as sessões ficam como estavam
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(authTokens.issue).not.toHaveBeenCalled();
    });
  });

  describe('loginUser', () => {
    const password = 'senha-certa';
    const hash = bcrypt.hashSync(password, 4);
    const login = (overrides: Record<string, unknown> = {}) => ({
      email: 'Ana@Gmail.com',
      password,
      ...overrides,
    });

    beforeEach(() => {
      prisma.user.findFirst.mockResolvedValue(account({ password: hash }));
      googleLink.read.mockResolvedValue({
        userId: 'user_1',
        email: 'ana@gmail.com',
      });
      prisma.user.update.mockResolvedValue({ email_verified_at: new Date() });
    });

    it('entra sem prova da Google e não mexe na conta', async () => {
      const result = await service.loginUser(login());

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result.user).not.toHaveProperty('password');
      expect(result).toEqual(expect.objectContaining(tokens));
    });

    it('com a senha certa e a prova da Google, liga a conta (e a senha continua)', async () => {
      const result = await service.loginUser(
        login({ google_link_token: 'prova' }),
      );

      expect(googleLink.read).toHaveBeenCalledWith('prova');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user_1' },
        data: { email_verified_at: expect.any(Date) as Date },
        select: { email_verified_at: true },
      });
      expect(result.user.email_verified_at).toEqual(expect.any(Date));
      expect(result.user).not.toHaveProperty('password');
    });

    it('com a senha errada, não liga nem entra', async () => {
      await expect(
        service.loginUser(
          login({ password: 'outra', google_link_token: 'prova' }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(googleLink.read).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(authTokens.issue).not.toHaveBeenCalled();
    });

    it.each([
      ['inválida ou expirada', null],
      ['de outra conta', { userId: 'user_2', email: 'ana@gmail.com' }],
      ['de outro e-mail', { userId: 'user_1', email: 'antigo@gmail.com' }],
    ])('com uma prova %s, entra mas não liga', async (_, link) => {
      googleLink.read.mockResolvedValue(link);

      const result = await service.loginUser(
        login({ google_link_token: 'prova' }),
      );

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining(tokens));
    });

    it('numa conta já confirmada, a prova nem é lida', async () => {
      prisma.user.findFirst.mockResolvedValue(
        account({ password: hash, email_verified_at: new Date() }),
      );

      await service.loginUser(login({ google_link_token: 'prova' }));

      expect(googleLink.read).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    it('com o código do e-mail, dá o e-mail como confirmado', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      await service.resetPassword({
        email: 'ana@gmail.com',
        code: '123456',
        password: 'nova-senha-123',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user_1' },
        data: {
          password: expect.any(String) as string,
          email_verified_at: expect.any(Date) as Date,
        },
      });
    });
  });

  describe('updateUser', () => {
    const changes = (email: string) => ({
      first_name: 'Ana',
      last_name: 'Silva',
      email,
    });

    it('um e-mail novo deixa de estar confirmado', async () => {
      prisma.user.findUnique.mockResolvedValue(
        account({ email_verified_at: new Date() }),
      );

      await service.updateUser('user_1', changes('outra@gmail.com'));

      expect(firstWrite(prisma.user.update).data).toEqual({
        ...changes('outra@gmail.com'),
        email_verified_at: null,
      });
    });

    it('o mesmo e-mail (só com outras maiúsculas) continua confirmado', async () => {
      prisma.user.findUnique.mockResolvedValue(
        account({ email_verified_at: new Date() }),
      );

      await service.updateUser('user_1', changes(' Ana@Gmail.com '));

      expect(firstWrite(prisma.user.update).data).toEqual(
        changes(' Ana@Gmail.com '),
      );
    });
  });
});
