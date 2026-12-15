import {
  Body,
  DefaultValuePipe,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FilesInterceptor,
} from '@nestjs/platform-express';
import { multerConfig } from '../config/multer';
import { MAX_GALLERY_UPLOAD } from './restaurant';
import { StoresService } from './store.service';
import { StoreDraftService } from './store-draft.service';
import { StoreClosingService } from './store-closing.service';
import { StoreLocationService } from './store-location.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import {
  CloseStoreDto,
  CreateStoreDto,
  ReplaceMenuSectionsDto,
  SaveStoreDraftDto,
  UpdateRestaurantDto,
  UpdateStoreAvailabilityDto,
  UpdateStoreDto,
  UpdateStoreHoursDto,
  UpdateStoreShippingDto,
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
  constructor(
    private readonly storesService: StoresService,
    private readonly storeDraftService: StoreDraftService,
    private readonly storeClosingService: StoreClosingService,
    private readonly storeLocationService: StoreLocationService,
  ) {}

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
   * Apagar a loja do usuário autenticado (`{ confirm_name }`: o nome da loja,
   * para confirmar). Com pedidos em curso, reembolsos por fazer, reservas por
   * vir ou dinheiro na carteira, responde 409 com o que falta. Ver
   * StoreClosingService.
   */
  @UseGuards(AuthGuard)
  @Delete('me')
  async closeMyStore(
    @Body() data: CloseStoreDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storeClosingService.closeStore(user.sub, data.confirm_name);
  }

  /**
   * As transportadoras com que a loja envia (`{ carriers: ["dhl", "ctt"] }`).
   * A predefinida (DHL) fica sempre.
   */
  @UseGuards(AuthGuard)
  @Put('shipping')
  async updateShipping(
    @Body() data: UpdateStoreShippingDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.updateShipping(user.sub, data);
  }

  /**
   * O que já tinha preenchido ao criar a loja (email, tipo e nome), para
   * continuar onde ficou: { draft } (null se não houver; um null sozinho
   * seguia como resposta vazia).
   */
  @UseGuards(AuthGuard)
  @Get('draft')
  async myDraft(@CurrentUser() user: { sub: string }) {
    return { draft: await this.storeDraftService.find(user.sub) };
  }

  /**
   * Começou a criar a loja: guarda o email para o lembrete, se não acabar
   * (ver StoreDraftService).
   */
  @UseGuards(AuthGuard)
  @Put('draft')
  async saveDraft(
    @Body() data: SaveStoreDraftDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storeDraftService.save(user.sub, data);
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

  /**
   * Restaurantes: cozinha, preço médio, tempo de preparação e reservas (JSON).
   */
  @UseGuards(AuthGuard)
  @Put('restaurant')
  async updateRestaurant(
    @Body() data: UpdateRestaurantDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.updateRestaurant(user.sub, data);
  }

  /**
   * Restaurantes: fotos do espaço (multipart, campo `photos`, até 6 de cada
   * vez). Juntam-se ao fim da galeria.
   */
  @UseGuards(AuthGuard)
  @Post('gallery')
  @UseInterceptors(FilesInterceptor('photos', MAX_GALLERY_UPLOAD, multerConfig))
  async addGalleryPhotos(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.addGalleryPhotos(user.sub, files ?? []);
  }

  /**
   * Restaurantes: a ementa toda, pela ordem (`{ sections: [{ id?, name }] }`).
   */
  @UseGuards(AuthGuard)
  @Put('menu-sections')
  async replaceMenuSections(
    @Body() data: ReplaceMenuSectionsDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.storesService.replaceMenuSections(user.sub, data);
  }

  /** As secções da ementa de uma loja, pela ordem (público). */
  @Get(':id/menu-sections')
  async findMenuSections(@Param('id', ParseUUIDPipe) id: string) {
    return this.storesService.findMenuSections(id);
  }

  /**
   * As avaliações de uma loja (público): a média, quantas de cada nota e as
   * mais recentes, com o texto.
   */
  @Get(':id/reviews')
  async findReviews(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.storesService.findReviews(id, page, limit);
  }

  /**
   * O perfil público de uma loja (a casa, contactos, serviços, fotos…), sem
   * os dados do dono. Público, como a lista de lojas.
   */
  @Get(':id/profile')
  async findPublicProfile(@Param('id', ParseUUIDPipe) id: string) {
    return this.storesService.findPublicProfile(id);
  }

  /**
   * Onde fica a loja, para o mapa (público, como a morada): as coordenadas e
   * se são só da localidade (`approximate`).
   */
  @Get(':id/location')
  async findLocation(@Param('id', ParseUUIDPipe) id: string) {
    return this.storeLocationService.findLocation(id);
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
