import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';

import { PaymentsService } from './payments.service';
import { type SellerDocument, WalletService } from './wallet.service';
import { WalletStatusService } from './wallet-status.service';
import type { TermsConsent } from './connect-account';
import { ActivateWalletDto, BankAccountDto } from './dto/connect';
import { ConfirmPaymentDto } from './dto/payment';
import { CreatePayoutDto } from './dto/payout';
import { errorBody } from '../common/http-error';
import { identityDocumentMulterConfig } from '../config/multer';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';

// Quem aceitou os termos da carteira: atrás do proxy da web, o IP do browser
// vem em x-forwarded-for
const termsConsent = (req: Request): TermsConsent => {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    ?.split(',')[0]
    ?.trim();
  return {
    ip: (first || req.ip || '').replace(/^::ffff:/, ''),
    userAgent: req.headers['user-agent'],
  };
};

type DocumentFiles = {
  front?: Express.Multer.File[];
  back?: Express.Multer.File[];
};

// Os dois lados (ou páginas) de um documento, em memória: vão direto para o Stripe
const DOCUMENT_FILES = FileFieldsInterceptor(
  [
    { name: 'front', maxCount: 1 },
    { name: 'back', maxCount: 1 },
  ],
  identityDocumentMulterConfig,
);

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly walletService: WalletService,
    private readonly walletStatusService: WalletStatusService,
  ) {}

  /**
   * Inicia (ou retoma) o pagamento de um pedido AWAITING_PAYMENT.
   * Devolve o client_secret do PaymentIntent.
   */
  @UseGuards(AuthGuard)
  @Post('orders/:orderId')
  async createPayment(
    @CurrentUser() user: { sub: string },
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.paymentsService.createPayment(user.sub, orderId);
  }

  // ---------- Carteira da loja (ver WalletService) ----------

  /** Para o checkout: se a loja já aceita pagamentos online. */
  @UseGuards(AuthGuard)
  @Get('stores/:storeId/online-payments')
  async getStoreOnlinePayments(
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    return this.walletService.storeAcceptsOnlinePayments(storeId);
  }

  @UseGuards(AuthGuard)
  @Get('connect/account')
  async getConnectAccount(@CurrentUser() user: { sub: string }) {
    return this.walletService.getAccount(user.sub);
  }

  /**
   * Ativa a carteira com os dados preenchidos na Coentros (o vendedor não vai
   * ao Stripe). Regista a aceitação dos termos com o IP e o browser.
   */
  @UseGuards(AuthGuard)
  @Post('connect/activate')
  @HttpCode(HttpStatus.OK)
  async activateWallet(
    @CurrentUser() user: { sub: string },
    @Body() data: ActivateWalletDto,
    @Req() req: Request,
  ) {
    return this.walletService.activateWallet(user.sub, data, termsConsent(req));
  }

  /** Muda o IBAN dos levantamentos. */
  @UseGuards(AuthGuard)
  @Put('connect/bank-account')
  async updateBankAccount(
    @CurrentUser() user: { sub: string },
    @Body() data: BankAccountDto,
  ) {
    return this.walletService.updateBankAccount(user.sub, data);
  }

  /** Documento de identificação (multipart: "front" e, opcional, "back"). */
  @UseGuards(AuthGuard)
  @Post('connect/identity-document')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(DOCUMENT_FILES)
  async uploadIdentityDocument(
    @CurrentUser() user: { sub: string },
    @UploadedFiles() files: DocumentFiles = {},
  ) {
    return this.uploadDocument(user.sub, 'identity', files);
  }

  /** Comprovativo de morada (multipart: "front" e, se tiver 2 páginas, "back"). */
  @UseGuards(AuthGuard)
  @Post('connect/address-document')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(DOCUMENT_FILES)
  async uploadAddressDocument(
    @CurrentUser() user: { sub: string },
    @UploadedFiles() files: DocumentFiles = {},
  ) {
    return this.uploadDocument(user.sub, 'address', files);
  }

  private uploadDocument(
    userId: string,
    document: SellerDocument,
    files: DocumentFiles,
  ) {
    const front = files.front?.[0];
    if (!front) {
      throw new BadRequestException(
        errorBody(
          'document_front_missing',
          document === 'identity'
            ? 'Envie a foto da frente do documento.'
            : 'Envie a foto ou o PDF do comprovativo de morada.',
        ),
      );
    }
    return this.walletService.uploadDocument(
      userId,
      document,
      front,
      files.back?.[0],
    );
  }

  @UseGuards(AuthGuard)
  @Get('connect/wallet')
  async getConnectWallet(@CurrentUser() user: { sub: string }) {
    return this.walletService.getWallet(user.sub);
  }

  @UseGuards(AuthGuard)
  @Post('connect/payout')
  async createConnectPayout(
    @CurrentUser() user: { sub: string },
    @Body() data: CreatePayoutDto,
  ) {
    return this.walletService.createPayout(user.sub, data);
  }

  /**
   * Finaliza o pagamento no backend, sem esperar pelo webhook.
   * Com `payment_method` (pm_…) confirma-o aqui; com `mb_way_phone` manda o
   * pedido para a app MB WAY do cliente; sem corpo, vai buscar o estado ao
   * Stripe (serve para ir vendo se o MB WAY já foi aprovado). Pago → pedido PENDING.
   */
  @UseGuards(AuthGuard)
  @Post('orders/:orderId/confirm')
  @HttpCode(HttpStatus.OK)
  async confirmPayment(
    @CurrentUser() user: { sub: string },
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() data: ConfirmPaymentDto,
  ) {
    return this.paymentsService.confirmPayment(user.sub, orderId, data);
  }

  /**
   * Eventos v2 das contas das lojas (verificação, documentos pedidos,
   * carteira suspensa). Outro destino de eventos no Stripe, com outro segredo
   * (STRIPE_CONNECT_WEBHOOK_SECRET) e eventos "thin". Sem sessão: a assinatura
   * prova que vem do Stripe.
   */
  @Post('webhook/connect')
  @HttpCode(HttpStatus.OK)
  async connectWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.walletStatusService.handleEventNotification(
      req.rawBody,
      signature,
    );
  }

  // Chamado pelo Stripe, sem sessão: a assinatura prova que vem dele
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.paymentsService.handleWebhook(req.rawBody, signature);
  }
}
