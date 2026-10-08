import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

/**
 * Protege as rotas de back-office (ex.: aprovar estafetas) com uma chave partilhada no
 * cabeçalho `x-admin-key`. Enquanto não existirem papéis de utilizador, é a forma mais simples
 * de separar estas rotas das da app.
 *
 * Sem ADMIN_API_KEY definida, todas as chamadas são recusadas.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('ADMIN_API_KEY');
    const request = context.switchToHttp().getRequest<Request>();
    const received = request.headers['x-admin-key'];

    if (!expected || typeof received !== 'string') {
      throw new UnauthorizedException('Chave de administração inválida');
    }

    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Chave de administração inválida');
    }

    return true;
  }
}
