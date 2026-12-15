import {
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { WalletVerification } from '@prisma/client';

import { AdminGuard } from '../users/admin.guard';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { WalletStatusService } from './wallet-status.service';

/**
 * Administração das carteiras das lojas (KYC): em que estado está cada uma,
 * o que o Stripe pede, o histórico e sincronizar à mão. Não mostra dados
 * pessoais (NIF, IBAN, documentos): esses ficam só no Stripe.
 */
@Controller('admin/wallets')
@UseGuards(AuthGuard, AdminGuard)
export class AdminWalletsController {
  constructor(private readonly walletStatusService: WalletStatusService) {}

  /** ?status=ACTION_REQUIRED&page=2 */
  @Get()
  list(
    @Query('status', new ParseEnumPipe(WalletVerification, { optional: true }))
    status?: WalletVerification,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
  ) {
    return this.walletStatusService.adminList(status, page);
  }

  @Get(':storeId')
  detail(
    @CurrentUser() admin: { sub: string },
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    return this.walletStatusService.adminDetail(storeId, admin.sub);
  }

  @Post(':storeId/sync')
  @HttpCode(HttpStatus.OK)
  sync(
    @CurrentUser() admin: { sub: string },
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    return this.walletStatusService.adminSync(storeId, admin.sub);
  }
}
