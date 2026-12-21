import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { errorBody } from '../common/http-error';

/**
 * Login com Google (OpenID Connect, "authorization code" com PKCE).
 *
 * A web manda o utilizador à Google e recebe de volta um `code` de uso único.
 * Esse código chega aqui e é a API que o troca na Google pelo `id_token`, com
 * o client secret (que só a API conhece). Como o `id_token` vem diretamente da
 * Google, por HTTPS e autenticado com o secret, não é preciso verificar a
 * assinatura (OpenID Connect Core, 3.1.3.7): só as claims.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

export type GoogleProfile = {
  /** Identificador da conta Google (não muda, ao contrário do e-mail). */
  sub: string;
  email: string;
  first_name: string;
  last_name: string | null;
  avatar_url: string | null;
};

type ClaimsResult =
  { profile: GoogleProfile } | { error: 'invalid_token' | 'email_unverified' };

/** O payload de um JWT, sem verificar a assinatura. */
export function decodeJwtPayload(
  token: string,
): Record<string, unknown> | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = Buffer.from(payload, 'base64url').toString('utf8');
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * Confirma que o `id_token` é da Google, para esta app e ainda válido, e que o
 * e-mail foi confirmado pela Google. Devolve os dados para criar a conta.
 */
export function profileFromClaims(
  claims: Record<string, unknown>,
  clientId: string,
  nowMs: number,
): ClaimsResult {
  const audience = claims.aud;
  const forThisApp = Array.isArray(audience)
    ? audience.includes(clientId)
    : audience === clientId;
  const exp = claims.exp;
  const sub = text(claims.sub);
  const email = text(claims.email);

  if (
    !ISSUERS.includes(claims.iss as string) ||
    !forThisApp ||
    typeof exp !== 'number' ||
    exp * 1000 <= nowMs ||
    !sub ||
    !email
  ) {
    return { error: 'invalid_token' };
  }

  // Só se entra numa conta pelo e-mail se a Google garantir que é do utilizador
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    return { error: 'email_unverified' };
  }

  return {
    profile: {
      sub,
      email,
      first_name:
        text(claims.given_name) ?? text(claims.name) ?? email.split('@')[0],
      last_name: text(claims.family_name),
      avatar_url: text(claims.picture),
    },
  };
}

@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);

  constructor(private readonly config: ConfigService) {}

  /** Troca o código da Google pelos dados da conta (nome, e-mail, foto). */
  async profileFromCode(input: {
    code: string;
    code_verifier: string;
    redirect_uri: string;
  }): Promise<GoogleProfile> {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID');
    const clientSecret = this.config.get<string>('GOOGLE_CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException(
        errorBody(
          'google_not_configured',
          'O login com Google não está disponível.',
        ),
      );
    }

    let response: Response;
    try {
      response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: input.code,
          code_verifier: input.code_verifier,
          redirect_uri: input.redirect_uri,
          client_id: clientId,
          client_secret: clientSecret,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.error(
        'A Google não respondeu ao trocar o código',
        error instanceof Error ? error.message : error,
      );
      throw new ServiceUnavailableException(
        errorBody(
          'google_unavailable',
          'Não foi possível falar com a Google. Tente novamente.',
        ),
      );
    }

    if (!response.ok) {
      // Normalmente 400 "invalid_grant": o código expirou (dura poucos
      // minutos), já foi usado, ou o PKCE/redirect_uri não batem certo.
      const detail = await response.text().catch(() => '');
      this.logger.warn(
        `A Google recusou o código (${response.status}): ${detail.slice(0, 200)}`,
      );
      throw new UnauthorizedException(
        errorBody(
          'invalid_google_code',
          'O login com Google expirou. Tente novamente.',
        ),
      );
    }

    const body = (await response.json()) as { id_token?: unknown };
    const claims =
      typeof body.id_token === 'string'
        ? decodeJwtPayload(body.id_token)
        : null;
    const result: ClaimsResult = claims
      ? profileFromClaims(claims, clientId, Date.now())
      : { error: 'invalid_token' };

    if ('error' in result) {
      throw new UnauthorizedException(
        result.error === 'email_unverified'
          ? errorBody(
              'google_email_unverified',
              'O e-mail desta conta Google não está confirmado.',
            )
          : errorBody(
              'invalid_google_token',
              'Não foi possível entrar com Google. Tente novamente.',
            ),
      );
    }

    return result.profile;
  }
}
