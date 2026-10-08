import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VerificationPurpose } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_INTERVAL_MS = 30 * 1000;
const MAX_ATTEMPTS = 5;

/**
 * Códigos de 6 dígitos de uso único (verificação do telemóvel, recuperação de password).
 * Na base de dados fica apenas um HMAC do código.
 */
@Injectable()
export class VerificationService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly config: ConfigService,
  ) {}

  static readonly CODE_TTL_SECONDS = CODE_TTL_MS / 1000;
  static readonly RESEND_INTERVAL_SECONDS = RESEND_INTERVAL_MS / 1000;

  private hash(code: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(code)
      .digest('hex');
  }

  /** Gera um código novo (invalida os anteriores) e devolve-o para ser enviado. */
  async create(purpose: VerificationPurpose, target: string): Promise<string> {
    const now = new Date();

    const last = await this.prismaService.verificationCode.findFirst({
      where: { purpose, target },
      orderBy: { created_at: 'desc' },
    });

    if (
      last &&
      now.getTime() - last.created_at.getTime() < RESEND_INTERVAL_MS
    ) {
      throw new HttpException(
        errorBody(
          'too_many_requests',
          'Aguarda uns segundos antes de pedires outro código.',
        ),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');

    await this.prismaService.$transaction([
      this.prismaService.verificationCode.updateMany({
        where: { purpose, target, consumed_at: null },
        data: { consumed_at: now },
      }),
      this.prismaService.verificationCode.create({
        data: {
          purpose,
          target,
          code_hash: this.hash(code),
          expires_at: new Date(now.getTime() + CODE_TTL_MS),
        },
      }),
    ]);

    return code;
  }

  /** Valida e consome o código. Lança `invalid_code` ou `too_many_attempts`. */
  async consume(
    purpose: VerificationPurpose,
    target: string,
    code: string,
  ): Promise<void> {
    const record = await this.prismaService.verificationCode.findFirst({
      where: { purpose, target, consumed_at: null },
      orderBy: { created_at: 'desc' },
    });

    if (!record || record.expires_at < new Date()) {
      throw new BadRequestException(
        errorBody('invalid_code', 'Código inválido ou expirado.'),
      );
    }

    if (record.attempts >= MAX_ATTEMPTS) {
      throw new BadRequestException(
        errorBody(
          'too_many_attempts',
          'Demasiadas tentativas. Pede um código novo.',
        ),
      );
    }

    const expected = Buffer.from(record.code_hash);
    const received = Buffer.from(this.hash(code));

    if (!timingSafeEqual(expected, received)) {
      await this.prismaService.verificationCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });

      throw new BadRequestException(
        errorBody('invalid_code', 'Código inválido. Tenta novamente.'),
      );
    }

    // O filtro por consumed_at evita que o mesmo código seja usado duas vezes em paralelo
    const consumed = await this.prismaService.verificationCode.updateMany({
      where: { id: record.id, consumed_at: null },
      data: { consumed_at: new Date() },
    });

    if (consumed.count === 0) {
      throw new BadRequestException(
        errorBody('invalid_code', 'Código inválido ou expirado.'),
      );
    }
  }
}
