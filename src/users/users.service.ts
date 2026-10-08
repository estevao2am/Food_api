import {
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';

import {
  CreateUserDto,
  ForgotPasswordDto,
  LoginUserDto,
  ResetPasswordDto,
  UpdateUserDto,
} from './dto/user';

import { PrismaService } from '../prisma/prisma.service';

import * as bcrypt from 'bcrypt';
import { VerificationPurpose } from '@prisma/client';
import { MailService } from '../config/mail/MailService';
import { Readable } from 'stream';
import cloudinary from '../config/cloudinary ';
import { AuthTokensService } from './auth-tokens.service';
import { VerificationService } from '../verification/verification.service';
import { errorBody } from '../common/http-error';
import { normalizeEmail } from '../common/validators';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly authTokens: AuthTokensService,
    private readonly verification: VerificationService,
    private readonly mailService: MailService,
  ) {}

  async createUser(data: CreateUserDto) {
    const userAlreadyExists = await this.prismaService.user.findUnique({
      where: {
        email: data.email,
      },
    });

    if (userAlreadyExists) {
      throw new UnauthorizedException('User already exists');
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);

    const user = await this.prismaService.user.create({
      data: {
        ...data,
        password: hashedPassword,
      },
    });

    // Enviar email depois de criar o utilizador
    await this.mailService.sendWelcomeEmail(user.email, user.first_name);

    // Nunca retornar a password
    const { password, ...userWithoutPassword } = user;

    return userWithoutPassword;
  }

  async loginUser(data: LoginUserDto) {
    const user = await this.prismaService.user.findFirst({
      where: {
        email: { equals: data.email.trim(), mode: 'insensitive' },
      },
    });

    if (!user) {
      throw new UnauthorizedException(
        errorBody('invalid_credentials', 'Email ou password incorretos.'),
      );
    }

    const isPasswordValid = await bcrypt.compare(data.password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException(
        errorBody('invalid_credentials', 'Email ou password incorretos.'),
      );
    }

    const tokens = await this.authTokens.issue(user.id);

    const { password, ...userWithoutPassword } = user;

    return {
      ...tokens,
      user: userWithoutPassword,
    };
  }

  async refreshSession(refreshToken: string) {
    return this.authTokens.rotate(refreshToken);
  }

  async logout(refreshToken: string) {
    await this.authTokens.revoke(refreshToken);
  }

  /**
   * Envia um código por email. Responde sempre da mesma forma, exista ou não a conta,
   * para não revelar que emails estão registados.
   */
  async requestPasswordReset({ email }: ForgotPasswordDto) {
    const user = await this.prismaService.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: { email: true, first_name: true },
    });

    if (user) {
      const code = await this.verification.create(
        VerificationPurpose.PASSWORD_RESET,
        normalizeEmail(user.email),
      );

      try {
        await this.mailService.sendPasswordResetCode(
          user.email,
          user.first_name,
          code,
          VerificationService.CODE_TTL_SECONDS / 60,
        );
      } catch (error) {
        this.logger.error('Falha ao enviar o código de recuperação', error);
      }
    }

    return {
      message: 'Se existir uma conta com este email, enviámos um código.',
    };
  }

  async resetPassword({ email, code, password }: ResetPasswordDto) {
    const user = await this.prismaService.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: { id: true, email: true },
    });

    if (!user) {
      throw new BadRequestException(
        errorBody('invalid_code', 'Código inválido ou expirado.'),
      );
    }

    await this.verification.consume(
      VerificationPurpose.PASSWORD_RESET,
      normalizeEmail(user.email),
      code,
    );

    await this.prismaService.user.update({
      where: { id: user.id },
      data: { password: await bcrypt.hash(password, 10) },
    });

    // Quem tinha a password antiga deixa de ter sessão ativa
    await this.authTokens.revokeAll(user.id);

    return { message: 'Password alterada.' };
  }

  async findById(id: string) {
    const user = await this.prismaService.user.findUnique({
      where: {
        id,
      },

      omit: {
        password: true,
      },

      include: {
        store: {
          select: {
            id: true,
            name: true,
            profile_image: true,
            origin_country: true,
            address: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Usuário não encontrado');
    }

    return user;
  }

  async updateUser(id: string, data: UpdateUserDto) {
    const findUser = await this.prismaService.user.findUnique({
      where: {
        id,
      },
    });

    if (!findUser) {
      throw new NotFoundException('User not found');
    }

    return this.prismaService.user.update({
      where: {
        id,
      },
      data,
      omit: { password: true },
    });
  }

  async uploadAvatar(id: string, file: Express.Multer.File) {
    const findUser = await this.prismaService.user.findUnique({
      where: {
        id,
      },
    });

    if (!findUser) {
      throw new NotFoundException('User not found');
    }

    if (!file) {
      throw new BadRequestException('No file provided');
    }

    try {
      // Upload to Cloudinary using stream
      const cloudinaryUpload = await new Promise<{
        secure_url: string;
        [key: string]: any;
      }>((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: 'user_avatars',
            resource_type: 'auto',
          },
          (error: any, result: any) => {
            if (error) reject(error);
            else resolve(result);
          },
        );

        // Convert buffer to stream and pipe to Cloudinary
        const stream = Readable.from(file.buffer);
        stream.pipe(uploadStream);
      });

      // Update user with the avatar URL from Cloudinary
      return this.prismaService.user.update({
        where: {
          id,
        },
        data: {
          avatar_url: cloudinaryUpload.secure_url,
        },
        omit: { password: true },
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      throw new BadRequestException(`Failed to upload avatar: ${errorMessage}`);
    }
  }
}
