import type { MailService } from '../config/mail/MailService';
import type { PrismaService } from '../prisma/prisma.service';
import type { VerificationService } from '../verification/verification.service';
import type { AuthTokensService } from './auth-tokens.service';
import type { GoogleAuthService, GoogleProfile } from './google-auth.service';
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

  const service = new UsersService(
    prisma as unknown as PrismaService,
    authTokens as unknown as AuthTokensService,
    verification as unknown as VerificationService,
    mail as unknown as MailService,
    google as unknown as GoogleAuthService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    google.profileFromCode.mockResolvedValue(profile);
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

    it('numa conta registada com senha e nunca confirmada, anula a senha e as sessões antes de entrar', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      const claimed = account({ email_verified_at: new Date() });
      prisma.user.update.mockResolvedValue(claimed);

      const result = await service.loginWithGoogle(googleLogin);

      const update = firstWrite(prisma.user.update);
      expect(update.where).toEqual({ id: 'user_1' });
      expect(update.data.email_verified_at).toEqual(expect.any(Date));
      expect(update.data.password).toMatch(/^\$2[aby]\$10\$/);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user_1', isRevoked: false },
        data: { isRevoked: true },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // A sessão nova só é criada depois de anular as antigas
      expect(prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
        authTokens.issue.mock.invocationCallOrder[0],
      );
      expect(result).toEqual({ ...tokens, user: claimed, created: false });
    });

    it('se a transação falha, não entra (e a conta fica por confirmar)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      prisma.$transaction.mockRejectedValue(new Error('ligação perdida'));

      await expect(service.loginWithGoogle(googleLogin)).rejects.toThrow(
        'ligação perdida',
      );
      expect(authTokens.issue).not.toHaveBeenCalled();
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
