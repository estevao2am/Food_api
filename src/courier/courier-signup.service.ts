import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, VehicleType, VerificationPurpose } from '@prisma/client';
import * as bcrypt from 'bcrypt';

import { errorBody } from '../common/http-error';
import {
  ageOn,
  isValidIban,
  isValidNif,
  normalizeEmail,
  normalizeIban,
  onlyDigits,
} from '../common/validators';
import { MailService } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { AuthTokensService } from '../users/auth-tokens.service';
import { SmsService } from '../verification/sms.service';
import { VerificationService } from '../verification/verification.service';
import {
  COURIER_PROFILE_INCLUDE,
  toCourierProfile,
} from './courier.serializer';
import {
  CreateCourierAccountDto,
  StartCourierSignupDto,
  VerifyCourierPhoneDto,
} from './dto/courier';

const PHONE_TOKEN_PURPOSE = 'courier_phone';
const PHONE_TOKEN_TTL = '30m';

const MOTORIZED: VehicleType[] = [VehicleType.MOTORCYCLE, VehicleType.CAR];

const emailTaken = () =>
  new ConflictException(
    errorBody('email_taken', 'Já existe uma conta com este email.'),
  );

const phoneTaken = () =>
  new ConflictException(
    errorBody('phone_taken', 'Já existe uma conta com este telemóvel.'),
  );

/**
 * Registo de estafetas na app, em três passos:
 * 1. `start`: email/telemóvel livres → envia código por SMS
 * 2. `verifyPhone`: código certo → devolve um `phone_token` (válido 30 min)
 * 3. `createAccount`: com o `phone_token`, cria utilizador + estafeta e inicia sessão
 */
@Injectable()
export class CourierSignupService {
  private readonly logger = new Logger(CourierSignupService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly verification: VerificationService,
    private readonly sms: SmsService,
    private readonly authTokens: AuthTokensService,
    private readonly mailService: MailService,
  ) {}

  // Segredo próprio: um phone_token nunca é aceite como token de sessão (e vice-versa)
  private get phoneTokenSecret() {
    return `${this.config.getOrThrow<string>('JWT_SECRET')}:${PHONE_TOKEN_PURPOSE}`;
  }

  private async assertAvailable(email: string, phone: string) {
    const [user, courier] = await Promise.all([
      this.prismaService.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true },
      }),
      this.prismaService.courier.findUnique({
        where: { phone },
        select: { id: true },
      }),
    ]);

    if (user) throw emailTaken();
    if (courier) throw phoneTaken();
  }

  async start(data: StartCourierSignupDto) {
    const email = normalizeEmail(data.email);
    const phone = onlyDigits(data.phone);

    await this.assertAvailable(email, phone);

    const code = await this.verification.create(
      VerificationPurpose.PHONE_VERIFICATION,
      phone,
    );

    const sent = await this.sms.send(
      phone,
      `Kiksi: o teu código de verificação é ${code}. Expira em ${VerificationService.CODE_TTL_SECONDS / 60} minutos.`,
    );

    const production = this.config.get<string>('NODE_ENV') === 'production';

    // Em produção sem fornecedor de SMS não há forma de concluir o registo
    if (!sent && production) {
      throw new ServiceUnavailableException(
        errorBody(
          'sms_unavailable',
          'Não foi possível enviar o SMS. Tenta mais tarde.',
        ),
      );
    }

    return {
      expires_in_seconds: VerificationService.CODE_TTL_SECONDS,
      resend_after_seconds: VerificationService.RESEND_INTERVAL_SECONDS,
      // Só em desenvolvimento, enquanto não há fornecedor de SMS
      ...(!sent && !production ? { dev_code: code } : {}),
    };
  }

  async verifyPhone(data: VerifyCourierPhoneDto) {
    const phone = onlyDigits(data.phone);

    await this.verification.consume(
      VerificationPurpose.PHONE_VERIFICATION,
      phone,
      data.code,
    );

    const phone_token = await this.jwtService.signAsync(
      { purpose: PHONE_TOKEN_PURPOSE, phone },
      { secret: this.phoneTokenSecret, expiresIn: PHONE_TOKEN_TTL },
    );

    return { phone_token };
  }

  private async assertPhoneToken(token: string, phone: string) {
    try {
      const payload = await this.jwtService.verifyAsync<{
        purpose?: string;
        phone?: string;
      }>(token, { secret: this.phoneTokenSecret });

      if (payload.purpose === PHONE_TOKEN_PURPOSE && payload.phone === phone) {
        return;
      }
    } catch {
      // cai no erro abaixo
    }

    throw new BadRequestException(
      errorBody(
        'phone_not_verified',
        'A verificação do telemóvel expirou. Pede um código novo.',
      ),
    );
  }

  async createAccount(data: CreateCourierAccountDto) {
    const email = normalizeEmail(data.email);
    const phone = onlyDigits(data.phone);

    await this.assertPhoneToken(data.phone_token, phone);

    const birthDate = new Date(`${data.birth_date.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(birthDate.getTime()) || ageOn(birthDate) < 18) {
      throw new BadRequestException(
        errorBody('underage', 'Tens de ter pelo menos 18 anos.'),
      );
    }

    if (!isValidNif(data.nif)) {
      throw new BadRequestException(errorBody('invalid_nif', 'NIF inválido.'));
    }

    if (!isValidIban(data.iban)) {
      throw new BadRequestException(
        errorBody('invalid_iban', 'IBAN inválido.'),
      );
    }

    const plate = data.vehicle_plate?.trim().toUpperCase();
    if (MOTORIZED.includes(data.vehicle_type) && !plate) {
      throw new BadRequestException(
        errorBody('plate_required', 'A matrícula é obrigatória.'),
      );
    }

    await this.assertAvailable(email, phone);

    const user = await this.prismaService.user
      .create({
        data: {
          first_name: data.first_name.trim(),
          last_name: data.last_name.trim(),
          email,
          password: await bcrypt.hash(data.password, 10),

          courier: {
            create: {
              phone,
              phone_verified_at: new Date(),
              document_number: data.document_number?.trim() || null,
              vehicle_type: data.vehicle_type,
              vehicle_plate: MOTORIZED.includes(data.vehicle_type)
                ? plate
                : null,
              birth_date: birthDate,
              nif: onlyDigits(data.nif),
              address: data.address.trim(),
              postal_code: data.postal_code,
              city: data.city.trim(),
              iban: normalizeIban(data.iban),
              iban_holder: data.iban_holder.trim(),
            },
          },
        },

        omit: { password: true },
        include: { courier: { include: COURIER_PROFILE_INCLUDE } },
      })
      .catch((error: unknown) => {
        // Dois registos em simultâneo com o mesmo email/telemóvel
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          throw new ConflictException(
            errorBody(
              'account_exists',
              'Já existe uma conta com este email ou telemóvel.',
            ),
          );
        }
        throw error;
      });

    // O email de boas-vindas não pode impedir o registo
    this.mailService
      .sendWelcomeEmail(user.email, user.first_name)
      .catch((error) =>
        this.logger.warn('Falha ao enviar o email de boas-vindas', error),
      );

    const tokens = await this.authTokens.issue(user.id);
    const { courier, ...safeUser } = user;

    return {
      ...tokens,
      user: safeUser,
      courier: courier ? toCourierProfile(courier) : null,
    };
  }
}
