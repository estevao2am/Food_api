import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CartService } from './cart.service';
import { OrderService } from './order.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { AddOrderItemDto, UpdateCartItemDto } from './dto/add-order-item.dto';
import {
  CancelOrderDto,
  CheckoutDto,
  ListOrdersQueryDto,
  ReviewOrderDto,
  ShippingQuoteQueryDto,
  UpdateOrderStatusDto,
} from './dto/order';

// Todas as rotas precisam de sessão.
// As rotas fixas (cart, checkout, store) vêm antes das que têm :id.
@UseGuards(AuthGuard)
@Controller('order')
export class OrderController {
  constructor(
    private readonly cartService: CartService,
    private readonly orderService: OrderService,
  ) {}

  // ============================================
  // CARRINHO
  // ============================================

  // Abre o carrinho (ou devolve o que já existe)
  @Post()
  async createOrder(@CurrentUser() user: { sub: string }) {
    return this.cartService.getMyCart(user.sub);
  }

  @Get('cart')
  async getMyCart(@CurrentUser() user: { sub: string }) {
    return this.cartService.getMyCart(user.sub);
  }

  // Os portes mais baixos (pequeno, no continente): o "envio desde" das lojas.
  // Os de cada encomenda dependem do tamanho e da rota: ver shipping-quote.
  @Get('shipping-fee')
  getShippingFee() {
    return { delivery_fee: this.cartService.lowestDeliveryFee() };
  }

  // Os portes do carrinho desta loja para este código postal (ver order/shipping.ts)
  @Get('shipping-quote')
  async getShippingQuote(
    @CurrentUser() user: { sub: string },
    @Query() query: ShippingQuoteQueryDto,
  ) {
    return this.cartService.shippingQuote(
      user.sub,
      query.store_id,
      query.postal_code,
    );
  }

  @Delete('cart')
  async clearCart(@CurrentUser() user: { sub: string }) {
    return this.cartService.clearCart(user.sub);
  }

  @Post('cart/item')
  async addProductToCart(
    @CurrentUser() user: { sub: string },
    @Body() data: AddOrderItemDto,
  ) {
    return this.cartService.addItem(user.sub, data.product_id, data.quantity);
  }

  @Patch('cart/item/:productId')
  async updateCartItem(
    @CurrentUser() user: { sub: string },
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() data: UpdateCartItemDto,
  ) {
    return this.cartService.updateItem(user.sub, productId, data.quantity);
  }

  @Delete('cart/item/:productId')
  async removeCartItem(
    @CurrentUser() user: { sub: string },
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.cartService.removeItem(user.sub, productId);
  }

  /**
   * Fecha a parte de uma loja do carrinho num pedido e reserva o stock.
   * ONLINE fica AWAITING_PAYMENT; AT_STORE (levantamento) vai logo para a loja.
   */
  @Post('checkout')
  async checkout(
    @CurrentUser() user: { sub: string },
    @Body() data: CheckoutDto,
  ) {
    return this.cartService.checkout(user.sub, data);
  }

  // ============================================
  // VENDAS (DONO DA LOJA)
  // ============================================

  @Get('store')
  async getStoreOrders(
    @CurrentUser() user: { sub: string },
    @Query() query: ListOrdersQueryDto,
  ) {
    return this.orderService.listStoreOrders(user.sub, query);
  }

  // Aceitar, marcar pronto/enviado/entregue/levantado ou recusar
  @Patch(':id/status')
  async updateStatus(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() data: UpdateOrderStatusDto,
  ) {
    return this.orderService.updateStatusByStore(user.sub, id, data);
  }

  // ============================================
  // PEDIDOS DO CLIENTE
  // ============================================

  @Get()
  async getMyOrders(
    @CurrentUser() user: { sub: string },
    @Query() query: ListOrdersQueryDto,
  ) {
    return this.orderService.listMyOrders(user.sub, query);
  }

  @Get(':id')
  async getOrderById(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orderService.findOrder(user.sub, id);
  }

  @Post(':id/cancel')
  async cancelOrder(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() data: CancelOrderDto,
  ) {
    return this.orderService.cancelByCustomer(user.sub, id, data.reason);
  }

  // "Está tudo bem": o cliente recebeu o envio
  @Post(':id/confirm')
  async confirmOrder(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orderService.confirmReceived(user.sub, id);
  }

  @Post(':id/review')
  async reviewOrder(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() data: ReviewOrderDto,
  ) {
    return this.orderService.reviewCompletedOrder(user.sub, id, data);
  }
}
