import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { WalletService } from './wallet.service';
import { OrderModule } from '../order/order.module';
import { StripeModule } from '../stripe/stripe.module';

@Module({
  imports: [OrderModule, StripeModule],
  providers: [PaymentsService, WalletService],
  controllers: [PaymentsController],
  // O relatório de vendas lista os levantamentos da carteira
  exports: [WalletService],
})
export class PaymentsModule {}
