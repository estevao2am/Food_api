import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'node:crypto';

/**
 * Ligar a Google a uma conta que já existe com senha.
 *
 * A Google prova que o e-mail é de quem está a entrar, mas não que foi essa
 * pessoa a criar a conta: alguém pode tê-la registado antes com o e-mail de
 * outra pessoa. Por isso a conta não se abre só com a Google: a pessoa entra
 * uma vez com a senha e manda junto esta prova (válida 10 minutos). Com as
 * duas, a conta fica ligada (e-mail confirmado) e a senha continua a servir.
 *
 * É um JWT com uma chave só sua, tirada do JWT_SECRET: com a chave dos tokens
 * de acesso, o AuthGuard aceitava-o como sessão.
 */

const PURPOSE = 'google_link';
const TTL_SECONDS = 10 * 60;

export type GoogleLink = { userId: string; email: string };

@Injectable()
export class GoogleLinkService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private get secret() {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(PURPOSE)
      .digest('hex');
  }

  /** A prova para esta conta e este e-mail (já normalizado). */
  create({ userId, email }: GoogleLink): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId, email, purpose: PURPOSE },
      { secret: this.secret, expiresIn: TTL_SECONDS },
    );
  }

  /** A conta e o e-mail da prova, ou null se não é válida ou expirou. */
  async read(token: string): Promise<GoogleLink | null> {
    try {
      const payload = await this.jwt.verifyAsync<Record<string, unknown>>(
        token,
        { secret: this.secret },
      );
      const { sub, email, purpose } = payload;
      if (
        purpose !== PURPOSE ||
        typeof sub !== 'string' ||
        typeof email !== 'string'
      ) {
        return null;
      }
      return { userId: sub, email };
    } catch {
      return null;
    }
  }
}
