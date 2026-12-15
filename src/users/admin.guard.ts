import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../prisma/prisma.service';

/** Os emails da administração, a partir de ADMIN_EMAILS ("a@x.pt, b@y.pt"). */
export const adminEmails = (value?: string) =>
  new Set(
    (value ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );

/** Este email é da administração (ADMIN_EMAILS)? */
export const isAdminEmail = (configService: ConfigService, email: string) =>
  adminEmails(configService.get<string>('ADMIN_EMAILS')).has(
    email.trim().toLowerCase(),
  );

/**
 * Só a administração da Coentros (os emails em ADMIN_EMAILS). Vem depois do
 * AuthGuard: `@UseGuards(AuthGuard, AdminGuard)`. O email vai-se buscar à base
 * de dados em cada pedido, por isso tirar alguém da lista tem efeito logo.
 * Sem ADMIN_EMAILS, ninguém entra.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<{ user?: { sub?: string } }>();
    const userId = request.user?.sub;
    if (!userId) {
      throw new UnauthorizedException('Token não informado');
    }

    const admins = adminEmails(this.configService.get<string>('ADMIN_EMAILS'));
    const user = admins.size
      ? await this.prismaService.user.findUnique({
          where: { id: userId },
          select: { email: true },
        })
      : null;
    if (!user || !admins.has(user.email.toLowerCase())) {
      throw new ForbiddenException('Sem acesso à administração.');
    }
    return true;
  }
}
