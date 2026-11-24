import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { SupportRequestDto } from './dto/support';
import { SupportService } from './support.service';

@UseGuards(AuthGuard)
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  /** Pedido de ajuda à equipa da Coentros. Devolve { reference }. */
  @Post('requests')
  @HttpCode(201)
  createRequest(
    @CurrentUser() user: { sub: string },
    @Body() body: SupportRequestDto,
  ) {
    return this.support.createRequest(user.sub, body);
  }
}
