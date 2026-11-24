import {
  Body,
  DefaultValuePipe,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { multerConfig } from '../config/multer';
import { StoresService } from './store.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import {
  CreateStoreDto,
  UpdateStoreAvailabilityDto,
  UpdateStoreDto,
  UpdateStoreHoursDto,
} from './dto/store';

// Logótipo e capa da loja (multipart), na criação e na edição
const storeImages = () =>
  FileFieldsInterceptor(
    [
      { name: 'profile_image', maxCount: 1 },
      { name: 'cover_image', maxCount: 1 },
    ],
    multerConfig,
  );

@Controller('store')
export class StoresController {
  constructor(private readonly storesService: StoresService) {}

  /**
   * Criar loja para o usuário autenticado
   */
  @UseGuards(AuthGuard)
  @Post()
  @UseInterceptors(storeImages())
  async createStore(
    @Body() data: CreateStoreDto,
    @UploadedFiles()
    files: {
      profile_image?: Express.Multer.File[];
      cover_image?: Express.Multer.File[];
    },
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.createStore(data, user.sub, files);
  }

  /**
   * Buscar a loja do usuário autenticado
   */
  @UseGuards(AuthGuard)
  @Get('me')
  async myStore(@CurrentUser() user: { sub: string }) {
    return this.storesService.findMyStore(user.sub);
  }

  /**
   * Editar a loja do usuário autenticado (cada usuário tem uma só loja).
   * Multipart como no POST; só muda o que vier.
   */
  @UseGuards(AuthGuard)
  @Patch()
  @UseInterceptors(storeImages())
  async updateMyStore(
    @Body() data: UpdateStoreDto,
    @UploadedFiles()
    files: {
      profile_image?: Express.Multer.File[];
      cover_image?: Express.Multer.File[];
    },
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.updateMyStore(user.sub, data, files);
  }

  /**
   * Horário semanal e encerramentos (JSON). `opening_hours: null` = sem horário.
   */
  @UseGuards(AuthGuard)
  @Put('hours')
  async updateHours(
    @Body() data: UpdateStoreHoursDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.updateHours(user.sub, data);
  }

  /**
   * Pausar os pedidos (`paused_until`) ou fechar até reabrir (`temporarily_closed`).
   */
  @UseGuards(AuthGuard)
  @Patch('availability')
  async updateAvailability(
    @Body() data: UpdateStoreAvailabilityDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.updateAvailability(user.sub, data);
  }

  @Get()
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(30), ParseIntPipe) limit: number,
  ) {
    return this.storesService.findAllStores(page, limit);
  }

  /**
   * Buscar uma loja pelo ID
   */
  @UseGuards(AuthGuard)
  @Get(':id')
  async findById(@Param('id') id: string) {
    return this.storesService.findById(id);
  }
}
