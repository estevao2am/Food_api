import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';

export type AuthTokens = {
  access_token: string;
  refresh_token: string;
};

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Access token (JWT de curta duração) + refresh token (aleatório, guardado só como hash).
 * Cada login/dispositivo tem o seu refresh token; ao renovar, o antigo deixa de servir.
 */
@Injectable()
export class AuthTokensService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  private get refreshTtlMs() {
    const days = Number(this.config.get('REFRESH_TOKEN_TTL_DAYS') ?? 30);
    return days * 24 * 60 * 60 * 1000;
  }

  async issue(userId: string): Promise<AuthTokens> {
    const access_token = await this.jwtService.signAsync({ sub: userId });
    const refresh_token = randomBytes(48).toString('base64url');
    const now = new Date();

    await this.prismaService.$transaction([
      // Limpa sessões que já não servem para nada
      this.prismaService.refreshToken.deleteMany({
        where: {
          userId,
          OR: [{ isRevoked: true }, { expiresIn: { lt: now } }],
        },
      }),
      this.prismaService.refreshToken.create({
        data: {
          userId,
          tokenHash: sha256(refresh_token),
          expiresIn: new Date(now.getTime() + this.refreshTtlMs),
        },
      }),
    ]);

    return { access_token, refresh_token };
  }

  async rotate(refreshToken: string): Promise<AuthTokens> {
    const invalid = () =>
      new UnauthorizedException(
        errorBody(
          'invalid_refresh_token',
          'A sessão expirou. Inicia sessão novamente.',
        ),
      );

    const record = await this.prismaService.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
    });

    if (!record || record.isRevoked || record.expiresIn < new Date()) {
      throw invalid();
    }

    // Só um pedido consegue revogar o token: evita duas renovações com o mesmo refresh token
    const revoked = await this.prismaService.refreshToken.updateMany({
      where: { id: record.id, isRevoked: false },
      data: { isRevoked: true },
    });

    if (revoked.count === 0) {
      throw invalid();
    }

    return this.issue(record.userId);
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.prismaService.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken) },
      data: { isRevoked: true },
    });
  }

  /** Termina todas as sessões (ex.: depois de alterar a password). */
  async revokeAll(userId: string): Promise<void> {
    await this.prismaService.refreshToken.updateMany({
      where: { userId, isRevoked: false },
      data: { isRevoked: true },
    });
  }
}
