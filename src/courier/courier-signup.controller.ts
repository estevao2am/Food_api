import { Body, Controller, HttpCode, Post } from '@nestjs/common';

import { CourierSignupService } from './courier-signup.service';
import {
  CreateCourierAccountDto,
  StartCourierSignupDto,
  VerifyCourierPhoneDto,
} from './dto/courier';

/**
 * Registo de novos estafetas pela app (rotas públicas).
 */
@Controller('courier/signup')
export class CourierSignupController {
  constructor(private readonly signupService: CourierSignupService) {}

  /**
   * Confirma que email e telemóvel estão livres e envia o código por SMS.
   * Chamar de novo serve para reenviar (no máximo uma vez a cada 30 s).
   */
  @Post('start')
  @HttpCode(200)
  async start(@Body() data: StartCourierSignupDto) {
    return this.signupService.start(data);
  }

  @Post('verify-phone')
  @HttpCode(200)
  async verifyPhone(@Body() data: VerifyCourierPhoneDto) {
    return this.signupService.verifyPhone(data);
  }

  /**
   * Cria a conta (fica em análise) e devolve os tokens de sessão.
   * Os documentos são enviados a seguir para POST /courier/me/documents/:type.
   */
  @Post()
  async createAccount(@Body() data: CreateCourierAccountDto) {
    return this.signupService.createAccount(data);
  }
}
