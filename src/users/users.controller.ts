import {
  Body,
  Controller,
  Get,
  HttpCode,
  Delete,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  CreateUserDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  LoginUserDto,
  RefreshTokenDto,
  ResetPasswordDto,
  AddressDto,
  FavoriteIdsDto,
  UpdateUserDto,
  UpdateAddressDto,
  UserPreferencesDto,
} from './dto/user';
import { UsersService } from './users.service';
import { AuthGuard } from './auth.guard';
import { CurrentUser } from './decorator/current-user.decorator';
import { isAdminEmail } from './admin.guard';
import { multerConfig } from '../config/multer';

@Controller('users')
export class UsersController {
  constructor(
    private usersServices: UsersService,
    private configService: ConfigService,
  ) {}

  @Post('/')
  async createUser(@Body() body: CreateUserDto) {
    return await this.usersServices.createUser(body);
  }

  @Post('/login')
  async loginUser(@Body() body: LoginUserDto) {
    return await this.usersServices.loginUser(body);
  }

  /**
   * Entra (ou cria conta) com Google: recebe o código que a Google deu à web,
   * troca-o na Google e devolve os mesmos tokens do login, mais `created`.
   * Se o e-mail já tem conta com senha, ainda não ligada à Google: 409
   * `google_link_required` com `email` e `link_token` (ver loginWithGoogle).
   */
  @Post('/google')
  @HttpCode(200)
  async loginWithGoogle(@Body() body: GoogleLoginDto) {
    return await this.usersServices.loginWithGoogle(body);
  }

  /**
   * Troca um refresh token por um par novo (o antigo deixa de servir)
   */
  @Post('/refresh')
  @HttpCode(200)
  async refresh(@Body() body: RefreshTokenDto) {
    return await this.usersServices.refreshSession(body.refresh_token);
  }

  @Post('/logout')
  @HttpCode(204)
  async logout(@Body() body: RefreshTokenDto) {
    await this.usersServices.logout(body.refresh_token);
  }

  @Post('/password/forgot')
  @HttpCode(200)
  async forgotPassword(@Body() body: ForgotPasswordDto) {
    return await this.usersServices.requestPasswordReset(body);
  }

  @Post('/password/reset')
  @HttpCode(200)
  async resetPassword(@Body() body: ResetPasswordDto) {
    return await this.usersServices.resetPassword(body);
  }

  // Endpoint to get the current authenticated user's information
  @UseGuards(AuthGuard)
  @Get('/me')
  async me(@CurrentUser() user: { sub: string }) {
    const me = await this.usersServices.findById(user.sub);
    // Só diz à web se mostra o painel de administração: quem decide o acesso
    // é o AdminGuard, em cada pedido aos endpoints /admin
    return { ...me, is_admin: isAdminEmail(this.configService, me.email) };
  }

  // Endpoint to get the other user's information

  @UseGuards(AuthGuard)
  @Get(':id')
  async findUsersById(@Param('id') id: string) {
    return await this.usersServices.findById(id);
  }

  // @UseGuards(AuthGuard)
  // @Patch('/:id')
  // async updateUser(
  //   @Param('id', ParseIntPipe) id: string,
  //   @CurrentUser() user: { sub: string },
  //   @Body() body: UpdateUserDto,
  // ) {
  //   if (id !== user.sub) {
  //     throw new ForbiddenException('You can only update your own profile');
  //   }

  //   return await this.usersServices.updateUser(id, body);
  // }

  @UseGuards(AuthGuard)
  @Patch('/me')
  async updateMe(
    @CurrentUser() user: { sub: string },
    @Body() body: UpdateUserDto,
  ) {
    return await this.usersServices.updateUser(user.sub, body);
  }

  @UseGuards(AuthGuard)
  @Post('/me/avatar')
  @UseInterceptors(FileInterceptor('avatar', multerConfig))
  async uploadAvatar(
    @CurrentUser() user: { sub: string },
    @UploadedFile() file: Express.Multer.File,
  ) {
    return await this.usersServices.uploadAvatar(user.sub, file);
  }

  @UseGuards(AuthGuard)
  @Get('/me/preferences')
  async getMyPreferences(@CurrentUser() user: { sub: string }) {
    return this.usersServices.getPreferences(user.sub);
  }

  @UseGuards(AuthGuard)
  @Patch('/me/preferences')
  async updateMyPreferences(
    @CurrentUser() user: { sub: string },
    @Body() body: UserPreferencesDto,
  ) {
    return this.usersServices.updatePreferences(user.sub, body);
  }

  @UseGuards(AuthGuard)
  @Get('/me/addresses')
  async getMyAddresses(@CurrentUser() user: { sub: string }) {
    return this.usersServices.listAddresses(user.sub);
  }

  @UseGuards(AuthGuard)
  @Post('/me/addresses')
  async createAddress(
    @CurrentUser() user: { sub: string },
    @Body() body: AddressDto,
  ) {
    return this.usersServices.createAddress(user.sub, body);
  }

  @UseGuards(AuthGuard)
  @Patch('/me/addresses/:id')
  async updateAddress(
    @CurrentUser() user: { sub: string },
    @Param('id') id: string,
    @Body() body: UpdateAddressDto,
  ) {
    return this.usersServices.updateAddress(user.sub, id, body);
  }

  @UseGuards(AuthGuard)
  @Delete('/me/addresses/:id')
  async deleteAddress(
    @CurrentUser() user: { sub: string },
    @Param('id') id: string,
  ) {
    return this.usersServices.deleteAddress(user.sub, id);
  }

  @UseGuards(AuthGuard)
  @Post('/me/addresses/:id/default')
  async selectDefaultAddress(
    @CurrentUser() user: { sub: string },
    @Param('id') id: string,
  ) {
    return this.usersServices.setDefaultAddress(user.sub, id);
  }

  @UseGuards(AuthGuard)
  @Get('/me/favorites')
  async getMyFavorites(@CurrentUser() user: { sub: string }) {
    return this.usersServices.getFavorites(user.sub);
  }

  @UseGuards(AuthGuard)
  @Put('/me/favorites')
  async setMyFavorites(
    @CurrentUser() user: { sub: string },
    @Body() body: FavoriteIdsDto,
  ) {
    return this.usersServices.setFavorites(user.sub, body);
  }
}
