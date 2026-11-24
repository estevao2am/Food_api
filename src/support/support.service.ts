import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';

import { errorBody } from '../common/http-error';
import { MailService } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { SupportRequestDto, SupportTopic } from './dto/support';

const HOUR_MS = 60 * 60 * 1000;
/** Pedidos de ajuda por pessoa e por hora (evita encher a caixa do suporte). */
const MAX_REQUESTS_PER_HOUR = 5;

export const SUPPORT_TOPIC_LABEL: Record<SupportTopic, string> = {
  order: 'Um pedido',
  payment: 'Pagamentos e reembolsos',
  account: 'A minha conta',
  selling: 'Vender na Coentros',
  other: 'Outro assunto',
};

/**
 * "Contactar a Coentros": envia o pedido de ajuda por email para a caixa do
 * suporte (SUPPORT_EMAIL), com resposta direta para o email de quem escreveu,
 * e manda a essa pessoa a confirmação com a referência.
 */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);
  /** Quando cada pessoa escreveu na última hora (só nesta instância da API). */
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  async createRequest(userId: string, dto: SupportRequestDto) {
    const supportEmail = this.config.get<string>('SUPPORT_EMAIL')?.trim();
    if (!supportEmail) {
      this.logger.error(
        'SUPPORT_EMAIL não está definido: o pedido de ajuda não foi enviado.',
      );
      throw new ServiceUnavailableException(
        errorBody(
          'support_unavailable',
          'Não foi possível enviar a mensagem agora. Tente mais tarde.',
        ),
      );
    }

    this.checkRateLimit(userId);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        email: true,
        store: { select: { id: true, name: true } },
      },
    });
    if (!user) {
      throw new NotFoundException(
        errorBody('user_not_found', 'Conta não encontrada.'),
      );
    }

    // Só pedidos da própria pessoa: os que fez, ou os que a sua loja recebeu
    const order = dto.order_id
      ? await this.prisma.order.findFirst({
          where: {
            id: dto.order_id,
            OR: [
              { user_id: userId },
              { order_stores: { some: { store: { owner_id: userId } } } },
            ],
          },
          select: {
            id: true,
            status: true,
            total: true,
            created_at: true,
            order_stores: { select: { store: { select: { name: true } } } },
          },
        })
      : null;
    if (dto.order_id && !order) {
      throw new NotFoundException(
        errorBody(
          'order_not_found',
          'Não encontrámos esse pedido na sua conta.',
        ),
      );
    }

    const reference = `SUP-${randomBytes(3).toString('hex').toUpperCase()}`;
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');

    await this.mail.sendSupportRequest({
      to: supportEmail,
      reference,
      topic: SUPPORT_TOPIC_LABEL[dto.topic],
      message: dto.message,
      side: dto.side === 'store' ? 'loja' : 'cliente',
      user: { id: user.id, name, email: user.email },
      store: user.store,
      order: order
        ? {
            id: order.id,
            status: order.status,
            total_cents: order.total,
            created_at: order.created_at,
            store_name: order.order_stores[0]?.store.name ?? null,
          }
        : null,
    });
    this.remember(userId);

    // A confirmação é um extra: se falhar, o pedido já chegou ao suporte
    try {
      await this.mail.sendSupportConfirmation(
        user.email,
        user.first_name,
        reference,
        dto.message,
      );
    } catch (error) {
      this.logger.warn(
        `Confirmação do pedido ${reference} não enviada: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return { reference };
  }

  private checkRateLimit(userId: string) {
    const since = Date.now() - HOUR_MS;
    const times = (this.recent.get(userId) ?? []).filter((t) => t > since);
    this.recent.set(userId, times);
    if (times.length >= MAX_REQUESTS_PER_HOUR) {
      throw new HttpException(
        errorBody(
          'support_rate_limited',
          'Já nos enviou várias mensagens na última hora. Respondemos assim que possível.',
        ),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private remember(userId: string) {
    this.recent.set(userId, [...(this.recent.get(userId) ?? []), Date.now()]);
  }
}
