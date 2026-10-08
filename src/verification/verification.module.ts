import { Module } from '@nestjs/common';

import { SmsService } from './sms.service';
import { VerificationService } from './verification.service';

@Module({
  providers: [VerificationService, SmsService],
  exports: [VerificationService, SmsService],
})
export class VerificationModule {}
