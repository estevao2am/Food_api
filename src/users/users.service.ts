import {
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import {
  CreateUserDto,
  ForgotPasswordDto,
  AddressDto,
  FavoriteIdsDto,
  GoogleLoginDto,
  LoginUserDto,
  ResetPasswordDto,
  UpdateUserDto,
  UpdateAddressDto,
  UserPreferencesDto,
} from './dto/user';

import { PrismaService } from '../prisma/prisma.service';

import * as bcrypt from 'bcrypt';
import { FavoriteType, Prisma, VerificationPurpose } from '@prisma/client';
import { MailService } from '../config/mail/MailService';
import { randomBytes } from 'node:crypto';
import { Readable } from 'stream';
import cloudinary from '../config/cloudinary ';
import { AuthTokensService } from './auth-tokens.service';
import { GoogleAuthService } from './google-auth.service';
import { GoogleLinkService } from './google-link.service';
import { VerificationService } from '../verification/verification.service';
import { errorBody } from '../common/http-error';
import { normalizeEmail } from '../common/validators';

/** Hash de uma senha aleatória que ninguém sabe: a conta entra pela Google. */
const unusablePasswordHash = () =>
  bcrypt.hash(randomBytes(32).toString('base64url'), 10);

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly authTokens: AuthTokensService,
    private readonly verification: VerificationService,
    private readonly mailService: MailService,
    private readonly googleAuth: GoogleAuthService,
    private readonly googleLink: GoogleLinkService,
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
        ...(data.username
          ? { username: data.username.trim().toLowerCase() }
          : {}),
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

    const { password, ...userWithoutPassword } = user;

    // Veio do "Continuar com Google" (ver loginWithGoogle): com a senha certa,
    // a conta fica ligada à Google
    if (data.google_link_token && !user.email_verified_at) {
      userWithoutPassword.email_verified_at = await this.linkGoogle(
        user,
        data.google_link_token,
      );
    }

    const tokens = await this.authTokens.issue(user.id);

    return {
      ...tokens,
      user: userWithoutPassword,
    };
  }

  /**
   * Liga a conta à Google se a prova é desta conta e deste e-mail (o e-mail
   * pode ter mudado entretanto). Só confirma o e-mail: a senha fica como está.
   * Devolve a data da confirmação, ou null se a prova não serve.
   */
  private async linkGoogle(
    user: { id: string; email: string },
    token: string,
  ): Promise<Date | null> {
    const link = await this.googleLink.read(token);
    if (link?.userId !== user.id || link.email !== normalizeEmail(user.email)) {
      return null;
    }
    const { email_verified_at } = await this.prismaService.user.update({
      where: { id: user.id },
      data: { email_verified_at: new Date() },
      select: { email_verified_at: true },
    });
    this.logger.log(`Conta ${user.id} ligada à Google (com a senha)`);
    return email_verified_at;
  }

  /**
   * Entra com Google. A conta é a do e-mail que a Google confirmou:
   *  - não existe: cria-a com o nome e a foto da Google (`created` diz à app
   *    para seguir para o onboarding, como depois de criar conta);
   *  - existe e o e-mail já está confirmado (criada com Google, ligada antes,
   *    ou com a senha recuperada por e-mail): entra nessa;
   *  - existe, criada com senha, e nunca confirmada: não entra nem lhe mexe
   *    (a senha continua a servir). Responde 409 `google_link_required` com
   *    uma prova da Google: a pessoa entra uma vez com a senha e manda-a junto
   *    (ver loginUser e GoogleLinkService), e a conta fica ligada. Quem não
   *    sabe a senha recupera-a com "Esqueceu-se da senha?".
   */
  async loginWithGoogle(data: GoogleLoginDto) {
    const profile = await this.googleAuth.profileFromCode(data);
    const email = normalizeEmail(profile.email);
    // Sem a senha: nem é precisa aqui, nem pode sair na resposta
    const findByEmail = () =>
      this.prismaService.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        omit: { password: true },
      });

    let user = await findByEmail();
    let created = false;

    if (!user) {
      try {
        user = await this.prismaService.user.create({
          data: {
            email,
            first_name: profile.first_name,
            last_name: profile.last_name,
            avatar_url: profile.avatar_url,
            email_verified_at: new Date(),
            // Sem senha que alguém saiba: entra-se pela Google. Para ter
            // também senha, usa-se o "Esqueceu-se da senha?".
            password: await unusablePasswordHash(),
          },
          omit: { password: true },
        });
        created = true;
      } catch (error) {
        // Dois pedidos ao mesmo tempo para o mesmo e-mail: o outro criou primeiro
        const duplicate =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        user = duplicate ? await findByEmail() : null;
        if (!user) throw error;
      }
    }

    if (!user.email_verified_at) {
      throw new ConflictException({
        ...errorBody(
          'google_link_required',
          'Já existe uma conta com este e-mail. Entre com a sua senha para a ligar à Google.',
        ),
        email: user.email,
        link_token: await this.googleLink.create({ userId: user.id, email }),
      });
    }

    if (created) {
      try {
        await this.mailService.sendWelcomeEmail(user.email, user.first_name);
      } catch (error) {
        // A conta já existe: um e-mail que falha não impede de entrar
        this.logger.error(
          'Não foi possível enviar o e-mail de boas-vindas',
          error instanceof Error ? error.message : error,
        );
      }
    }

    const tokens = await this.authTokens.issue(user.id);

    return { ...tokens, user, created };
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
      data: {
        password: await bcrypt.hash(password, 10),
        // O código chegou à caixa de correio: o e-mail é desta pessoa
        email_verified_at: new Date(),
      },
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

    // Um e-mail novo ainda não foi provado (ver loginWithGoogle)
    const emailChanged =
      normalizeEmail(data.email) !== normalizeEmail(findUser.email);

    return this.prismaService.user.update({
      where: { id },
      data: emailChanged ? { ...data, email_verified_at: null } : data,
      omit: { password: true },
    });
  }

  async getPreferences(userId: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: {
        username: true,
        city: true,
        origins: true,
        interests: true,
        wants_to_sell: true,
        onboarded: true,
      },
    });
    if (!user) throw new NotFoundException('Utilizador não encontrado');
    return user;
  }

  async updatePreferences(userId: string, data: UserPreferencesDto) {
    try {
      return await this.prismaService.user.update({
        where: { id: userId },
        data: {
          ...(data.username !== undefined
            ? { username: data.username.trim().toLowerCase() }
            : {}),
          ...(data.city !== undefined ? { city: data.city.trim() } : {}),
          ...(data.origins !== undefined
            ? { origins: [...new Set(data.origins)] }
            : {}),
          ...(data.interests !== undefined
            ? { interests: [...new Set(data.interests)] }
            : {}),
          ...(data.wants_to_sell !== undefined
            ? { wants_to_sell: data.wants_to_sell }
            : {}),
          ...(data.onboarded !== undefined
            ? { onboarded: data.onboarded }
            : {}),
        },
        select: {
          username: true,
          city: true,
          origins: true,
          interests: true,
          wants_to_sell: true,
          onboarded: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Este nome de utilizador já está em uso.');
      }
      throw error;
    }
  }

  listAddresses(userId: string) {
    return this.prismaService.userAddress.findMany({
      where: { user_id: userId },
      orderBy: [{ is_default: 'desc' }, { created_at: 'asc' }],
    });
  }

  async createAddress(userId: string, data: AddressDto) {
    return this.prismaService.$transaction(async (tx) => {
      await tx.userAddress.updateMany({
        where: { user_id: userId },
        data: { is_default: false },
      });
      return tx.userAddress.create({
        data: {
          user_id: userId,
          label: data.label,
          street: data.street.trim(),
          details: data.details?.trim() || null,
          postal_code: data.postal_code,
          city: data.city.trim(),
          is_default: true,
        },
      });
    });
  }

  async updateAddress(userId: string, id: string, data: UpdateAddressDto) {
    const existing = await this.prismaService.userAddress.findFirst({
      where: { id, user_id: userId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Morada não encontrada');

    return this.prismaService.userAddress.update({
      where: { id },
      data: {
        ...(data.label !== undefined ? { label: data.label } : {}),
        ...(data.street !== undefined ? { street: data.street.trim() } : {}),
        ...(data.details !== undefined
          ? { details: data.details.trim() || null }
          : {}),
        ...(data.postal_code !== undefined
          ? { postal_code: data.postal_code }
          : {}),
        ...(data.city !== undefined ? { city: data.city.trim() } : {}),
      },
    });
  }

  async deleteAddress(userId: string, id: string) {
    return this.prismaService.$transaction(async (tx) => {
      const existing = await tx.userAddress.findFirst({
        where: { id, user_id: userId },
      });
      if (!existing) throw new NotFoundException('Morada não encontrada');

      await tx.userAddress.delete({ where: { id } });
      if (existing.is_default) {
        const next = await tx.userAddress.findFirst({
          where: { user_id: userId },
          orderBy: { created_at: 'asc' },
        });
        if (next) {
          await tx.userAddress.update({
            where: { id: next.id },
            data: { is_default: true },
          });
        }
      }
      return { message: 'Morada eliminada.' };
    });
  }

  async setDefaultAddress(userId: string, id: string) {
    return this.prismaService.$transaction(async (tx) => {
      const address = await tx.userAddress.findFirst({
        where: { id, user_id: userId },
        select: { id: true },
      });
      if (!address) throw new NotFoundException('Morada não encontrada');

      await tx.userAddress.updateMany({
        where: { user_id: userId },
        data: { is_default: false },
      });
      return tx.userAddress.update({
        where: { id },
        data: { is_default: true },
      });
    });
  }

  async getFavorites(userId: string) {
    const rows = await this.prismaService.userFavorite.findMany({
      where: { user_id: userId },
      select: { target_type: true, target_id: true },
      orderBy: { created_at: 'asc' },
    });
    return {
      stores: rows
        .filter((item) => item.target_type === FavoriteType.STORE)
        .map((item) => item.target_id),
      products: rows
        .filter((item) => item.target_type === FavoriteType.PRODUCT)
        .map((item) => item.target_id),
    };
  }

  async setFavorites(userId: string, data: FavoriteIdsDto) {
    const stores = [...new Set(data.stores)];
    const products = [...new Set(data.products)];
    const [existingStores, existingProducts] = await Promise.all([
      this.prismaService.store.count({
        // As encerradas pelo dono já não se guardam
        where: { id: { in: stores }, deleted_at: null },
      }),
      this.prismaService.product.count({ where: { id: { in: products } } }),
    ]);
    if (
      existingStores !== stores.length ||
      existingProducts !== products.length
    ) {
      throw new BadRequestException('Um ou mais favoritos já não existem.');
    }

    await this.prismaService.$transaction(async (tx) => {
      await tx.userFavorite.deleteMany({ where: { user_id: userId } });
      const favorites = [
        ...stores.map((target_id) => ({
          user_id: userId,
          target_type: FavoriteType.STORE,
          target_id,
        })),
        ...products.map((target_id) => ({
          user_id: userId,
          target_type: FavoriteType.PRODUCT,
          target_id,
        })),
      ];
      if (favorites.length)
        await tx.userFavorite.createMany({ data: favorites });
    });
    return { stores, products };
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
