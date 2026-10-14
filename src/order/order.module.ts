import { Module } from '@nestjs/common';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';
import { CartService } from './cart.service';

@Module({
  controllers: [OrderController],
  providers: [OrderService, CartService],
  // O módulo de pagamentos usa markAsPaid, cancelUnpaid, getPayableOrder…
  exports: [OrderService],
})
export class OrderModule {}
