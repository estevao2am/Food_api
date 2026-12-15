import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { CreatePromotionDto, UpdatePromotionDto } from './dto/promotion';
import { PromotionService } from './promotion.service';

// As promoções da loja de quem tem a sessão. Os clientes veem os produtos em
// promoção em GET /product?on_sale=true (e `promotion` em cada produto).
@UseGuards(AuthGuard)
@Controller('promotion')
export class PromotionController {
  constructor(private readonly promotionService: PromotionService) {}

  // Todas: a decorrer, agendadas, desligadas e as que acabaram
  @Get('me')
  async listMine(@CurrentUser() user: { sub: string }) {
    return this.promotionService.listMine(user.sub);
  }

  // Um ou vários produtos, com uma percentagem ou um preço promocional
  @Post()
  async create(
    @Body() body: CreatePromotionDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.promotionService.create(user.sub, body);
  }

  // Muda o desconto ou as datas, liga ou desliga
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePromotionDto,
    @CurrentUser() user: { sub: string },
  ) {
    return this.promotionService.update(user.sub, id, body);
  }

  // Tira o produto da promoção
  @Delete(':id')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { sub: string },
  ) {
    return this.promotionService.remove(user.sub, id);
  }
}
