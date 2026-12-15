import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import {
  ChangeReservationDto,
  CreateReservationDto,
  DecideReservationDto,
  StoreReservationDto,
  StoreReservationsQueryDto,
} from './dto/reservation';
import { ReservationsService } from './reservations.service';

// Reservas de mesa nos restaurantes (ver ReservationsService)
@UseGuards(AuthGuard)
@Controller('reservations')
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  // ---------- Cliente ----------

  /**
   * Para escolher a hora: as regras do restaurante e as pessoas já com mesa
   * em cada meia hora.
   */
  @Get('availability/:storeId')
  availability(@Param('storeId', ParseUUIDPipe) storeId: string) {
    return this.reservations.availability(storeId);
  }

  /** O cliente pede mesa; fica pendente até o restaurante responder. */
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() user: { sub: string },
    @Body() body: CreateReservationDto,
  ) {
    return this.reservations.create(user.sub, body);
  }

  /** As do cliente (as por vir e as dos últimos 30 dias). */
  @Get('mine')
  listMine(@CurrentUser() user: { sub: string }) {
    return this.reservations.listMine(user.sub);
  }

  /** O cliente altera uma por vir (hora, pessoas, pedido, telefone). */
  @Post(':id/change')
  @HttpCode(200)
  changeMine(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChangeReservationDto,
  ) {
    return this.reservations.changeMine(user.sub, id, body);
  }

  /** O cliente desiste (só das por vir, pendentes ou confirmadas). */
  @Post(':id/cancel')
  @HttpCode(200)
  cancelMine(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reservations.cancelMine(user.sub, id);
  }

  // ---------- Restaurante ----------

  /** As do restaurante de quem tem a sessão (?scope=upcoming|past). */
  @Get('store')
  listForStore(
    @CurrentUser() user: { sub: string },
    @Query() query: StoreReservationsQueryDto,
  ) {
    return this.reservations.listForStore(user.sub, query);
  }

  /** O restaurante regista uma reserva feita por telefone ou ao balcão. */
  @Post('store')
  @HttpCode(201)
  addForStore(
    @CurrentUser() user: { sub: string },
    @Body() body: StoreReservationDto,
  ) {
    return this.reservations.addForStore(user.sub, body);
  }

  /**
   * O restaurante confirma, recusa ou cancela (com motivo), ou marca depois
   * da hora se o cliente veio (COMPLETED) ou não (NO_SHOW).
   */
  @Patch(':id')
  decide(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideReservationDto,
  ) {
    return this.reservations.decide(user.sub, id, body);
  }
}
