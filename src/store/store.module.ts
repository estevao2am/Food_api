import { Module } from '@nestjs/common';
import { MailModule } from '../config/mail/mail.module';
import { StripeModule } from '../stripe/stripe.module';
import { GeocodingService } from './geocoding.service';
import { StoreClosingService } from './store-closing.service';
import { StoreDraftService } from './store-draft.service';
import { StoreLocationService } from './store-location.service';
import { StoresService } from './store.service';
import { StoresController } from './store.controller';

@Module({
  imports: [MailModule, StripeModule],
  providers: [
    StoresService,
    StoreDraftService,
    StoreClosingService,
    GeocodingService,
    StoreLocationService,
  ],
  controllers: [StoresController],
})
export class StoreModule {}
