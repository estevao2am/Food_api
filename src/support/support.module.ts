import { Module } from '@nestjs/common';

import { MailModule } from '../config/mail/mail.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

// Pedidos de ajuda por email para SUPPORT_EMAIL (ver SupportService)
@Module({
  imports: [MailModule],
  controllers: [SupportController],
  providers: [SupportService],
})
export class SupportModule {}
