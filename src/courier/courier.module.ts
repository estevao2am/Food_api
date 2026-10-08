import { Module } from '@nestjs/common';

import { CourierService } from './courier.service';
import { CourierController } from './courier.controller';
import { CourierSignupController } from './courier-signup.controller';
import { CourierSignupService } from './courier-signup.service';
import { CourierAdminController } from './courier-admin.controller';
import { CourierDocumentsService } from './courier-documents.service';
import { UsersModule } from '../users/users.module';
import { VerificationModule } from '../verification/verification.module';
import { MailModule } from '../config/mail/mail.module';

@Module({
  imports: [UsersModule, VerificationModule, MailModule],
  providers: [CourierService, CourierSignupService, CourierDocumentsService],
  // A ordem importa: /courier/signup tem de vir antes das rotas protegidas de /courier
  controllers: [
    CourierSignupController,
    CourierController,
    CourierAdminController,
  ],
})
export class CourierModule {}
