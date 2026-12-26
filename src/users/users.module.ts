import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';

import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AuthTokensService } from './auth-tokens.service';
import { GoogleAuthService } from './google-auth.service';
import { GoogleLinkService } from './google-link.service';
import { MailModule } from 'src/config/mail/mail.module';
import { VerificationModule } from '../verification/verification.module';

/**
 * Quem souber o JWT_SECRET consegue criar uma sessão de qualquer utilizador.
 * Sem ele, ou se for curto, a API não arranca.
 * Gerar um: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
 */
export function requireStrongSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32) {
    throw new Error(
      'JWT_SECRET em falta ou demasiado curto (mínimo 32 caracteres). Gere um aleatório e ponha-o no .env.',
    );
  }
  return secret;
}

@Module({
  imports: [
    MailModule,
    VerificationModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      global: true,

      useFactory: (configService: ConfigService): JwtModuleOptions => ({
        secret: requireStrongSecret(configService.get<string>('JWT_SECRET')),
        signOptions: {
          // cast to any to satisfy JwtModuleOptions typing for expiresIn
          expiresIn: (configService.get<string>('JWT_EXPIRES_IN') ??
            '1h') as any,
        },
      }),
    }),
  ],
  controllers: [UsersController],
  providers: [
    UsersService,
    AuthTokensService,
    GoogleAuthService,
    GoogleLinkService,
  ],
})
export class UsersModule {}
