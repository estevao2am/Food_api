import { Module } from '@nestjs/common';

import { MailModule } from '../config/mail/mail.module';
import { ReservationNotifications } from './reservation-notifications';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';

// Reservas de mesa nos restaurantes (com avisos por email)
@Module({
  imports: [MailModule],
  controllers: [ReservationsController],
  providers: [ReservationsService, ReservationNotifications],
})
export class ReservationsModule {}
