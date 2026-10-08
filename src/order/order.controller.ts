import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Param,
  Query,
} from '@nestjs/common';

import { OrderService } from './order.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { AddOrderItemDto } from './dto/add-order-item.dto';
import { CheckoutDto } from './dto/order';

@Controller('order')
export class OrderController {
  constructor(private readonly orderService: OrderService) {}

  @UseGuards(AuthGuard)
  @Post()
  async createOrder(@CurrentUser() user: { sub: string }) {
    return this.orderService.createOrder(user.sub);
  }

  @Get()
  async getAllOrders(@Query('page') page = '1') {
    return this.orderService.getAllOrders(Number(page));
  }

  @UseGuards(AuthGuard)
  @Get('cart')
  async getMyCart(@CurrentUser() user: { sub: string }) {
    return this.orderService.getMyCart(user.sub);
  }

  /**
   * Fechar o carrinho com a morada de entrega (fica PENDING até a loja confirmar)
   */
  @UseGuards(AuthGuard)
  @Post('checkout')
  async checkout(
    @CurrentUser() user: { sub: string },
    @Body() data: CheckoutDto,
  ) {
    return this.orderService.checkout(user.sub, data);
  }

  // ============================================
  // ADICIONAR PRODUTO AO CARRINHO
  // ============================================

  @UseGuards(AuthGuard)
  @Post('cart/item')
  async addProductToCart(
    @CurrentUser() user: { sub: string },
    @Body() data: AddOrderItemDto,
  ) {
    return this.orderService.addItem(user.sub, data.product_id, data.quantity);
  }

  @Get(':id')
  async getOrderById(@Param('id') id: string) {
    return this.orderService.findOrderById(id);
  }
}
