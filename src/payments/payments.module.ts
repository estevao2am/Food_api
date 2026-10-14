import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { OrderModule } from '../order/order.module';
import { StripeModule } from '../stripe/stripe.module';

@Module({
  imports: [OrderModule, StripeModule],
  providers: [PaymentsService],
  controllers: [PaymentsController],
})
export class PaymentsModule {}
