import { Injectable, Logger } from '@nestjs/common';

/**
 * Envio de SMS.
 *
 * Ainda não há fornecedor configurado (Twilio, Vonage, ...): a mensagem é escrita no log do
 * servidor e `send` devolve `false`. Quando houver conta, é só implementar o envio aqui.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger('SMS');

  /** Devolve `true` se a mensagem foi entregue a um fornecedor real. */
  // eslint-disable-next-line @typescript-eslint/require-await
  async send(phone: string, message: string): Promise<boolean> {
    this.logger.warn(
      `Sem fornecedor de SMS configurado. Mensagem para ${phone}: ${message}`,
    );
    return false;
  }
}
