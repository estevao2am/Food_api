import { Module } from '@nestjs/common';
import { AdminWalletsController } from './admin-wallets.controller';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { WalletService } from './wallet.service';
import { WalletStatusService } from './wallet-status.service';
import { MailModule } from '../config/mail/mail.module';
import { OrderModule } from '../order/order.module';
import { StripeModule } from '../stripe/stripe.module';

@Module({
  imports: [OrderModule, StripeModule, MailModule],
  providers: [PaymentsService, WalletService, WalletStatusService],
  controllers: [PaymentsController, AdminWalletsController],
  // O relatório de vendas lista os levantamentos da carteira
  exports: [WalletService],
})
export class PaymentsModule {}
