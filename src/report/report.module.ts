import { Module } from '@nestjs/common';

import { ReportController } from './report.controller';
import { ReportService } from './report.service';
import { PaymentsModule } from '../payments/payments.module';
import { StripeModule } from '../stripe/stripe.module';

@Module({
  imports: [PaymentsModule, StripeModule],
  controllers: [ReportController],
  providers: [ReportService],
})
export class ReportModule {}
