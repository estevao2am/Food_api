import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CourierDocumentType, CourierStatus } from '@prisma/client';

import { CourierService } from './courier.service';
import { courierDocumentMulter } from './courier-documents.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import {
  CreateCourierDto,
  EarningsQueryDto,
  UpdateCourierDto,
  UpdateCourierStatusDto,
} from './dto/courier';

@UseGuards(AuthGuard)
@Controller('courier')
export class CourierController {
  constructor(private readonly courierService: CourierService) {}

  /**
   * Registar o usuário autenticado como estafeta
   */
  @Post()
  async createCourier(
    @Body() data: CreateCourierDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.courierService.createCourier(data, user.sub);
  }

  /**
   * Listar estafetas (filtro opcional por estado)
   */
  @Get()
  async findAllCouriers(
    @Query('page') page = '1',
    @Query('status', new ParseEnumPipe(CourierStatus, { optional: true }))
    status?: CourierStatus,
  ) {
    return this.courierService.findAllCouriers(Number(page), status);
  }

  /**
   * Buscar o perfil de estafeta do usuário autenticado
   */
  @Get('me')
  async myCourier(@CurrentUser() user: { sub: string }) {
    return this.courierService.getMyProfile(user.sub);
  }

  @Patch('me')
  async updateMe(
    @CurrentUser() user: { sub: string },
    @Body() data: UpdateCourierDto,
  ) {
    return this.courierService.updateMyCourier(user.sub, data);
  }

  /**
   * Ficar disponível ou offline (só estafetas aprovados podem ficar disponíveis)
   */
  @Patch('me/status')
  async updateMyStatus(
    @CurrentUser() user: { sub: string },
    @Body() data: UpdateCourierStatusDto,
  ) {
    return this.courierService.updateMyStatus(user.sub, data);
  }

  /**
   * Enviar a fotografia de um documento (campo multipart "file", JPG ou PNG)
   */
  @Post('me/documents/:type')
  @UseInterceptors(FileInterceptor('file', courierDocumentMulter))
  async uploadDocument(
    @CurrentUser() user: { sub: string },
    @Param('type', new ParseEnumPipe(CourierDocumentType))
    type: CourierDocumentType,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.courierService.uploadMyDocument(user.sub, type, file);
  }

  // ============================================
  // ENTREGAS
  // ============================================

  /**
   * Pedidos prontos que ainda não têm estafeta
   */
  @Get('deliveries/available')
  async findAvailableDeliveries(
    @CurrentUser() user: { sub: string },
    @Query('page') page = '1',
  ) {
    return this.courierService.findAvailableDeliveries(user.sub, Number(page));
  }

  /**
   * Histórico de entregas do estafeta autenticado
   */
  @Get('me/deliveries')
  async myDeliveries(
    @CurrentUser() user: { sub: string },
    @Query('page') page = '1',
  ) {
    return this.courierService.findMyDeliveries(user.sub, Number(page));
  }

  /**
   * Entrega em curso ({ data: null } se não houver)
   */
  @Get('me/active-delivery')
  async myActiveDelivery(@CurrentUser() user: { sub: string }) {
    return this.courierService.findMyActiveDelivery(user.sub);
  }

  /**
   * Total ganho e entregas concluídas entre `from` e `to` (ISO 8601)
   */
  @Get('me/earnings')
  async myEarnings(
    @CurrentUser() user: { sub: string },
    @Query() query: EarningsQueryDto,
  ) {
    return this.courierService.getMyEarnings(user.sub, query);
  }

  @Patch('deliveries/:orderId/accept')
  async acceptDelivery(
    @CurrentUser() user: { sub: string },
    @Param('orderId') orderId: string,
  ) {
    return this.courierService.acceptDelivery(user.sub, orderId);
  }

  @Patch('deliveries/:orderId/pickup')
  async pickupDelivery(
    @CurrentUser() user: { sub: string },
    @Param('orderId') orderId: string,
  ) {
    return this.courierService.pickupDelivery(user.sub, orderId);
  }

  @Patch('deliveries/:orderId/complete')
  async completeDelivery(
    @CurrentUser() user: { sub: string },
    @Param('orderId') orderId: string,
  ) {
    return this.courierService.completeDelivery(user.sub, orderId);
  }

  /**
   * Buscar um estafeta pelo ID
   */
  @Get(':id')
  async findById(@Param('id') id: string) {
    return this.courierService.findById(id);
  }
}
