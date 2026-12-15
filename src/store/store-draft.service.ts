import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { errorBody } from '../common/http-error';
import { MailService } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { SaveStoreDraftDto } from './dto/store';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Quanto tempo sem mexer até ao lembrete. */
export const DRAFT_REMINDER_DELAY_MS = 24 * HOUR_MS;
const SWEEP_INTERVAL_MS = 10 * MINUTE_MS;
const SWEEP_BATCH = 50;

/**
 * Quem começou a criar uma loja ou restaurante na web e não acabou recebe um
 * lembrete ("Ainda pretende criar a sua loja?"), uma só vez, um dia depois
 * da última alteração. O rascunho apaga-se quando a loja é criada.
 */
@Injectable()
export class StoreDraftService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoreDraftService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  /** O rascunho de quem ainda não tem loja (ou null). */
  async find(userId: string) {
    const draft = await this.prisma.storeDraft.findUnique({
      where: { user_id: userId },
      select: { email: true, kind: true, name: true },
    });
    return draft ?? null;
  }

  /** Guarda (ou atualiza) o rascunho. Mexer adia o lembrete. */
  async save(userId: string, data: SaveStoreDraftDto) {
    const store = await this.prisma.store.findUnique({
      where: { owner_id: userId },
      select: { id: true },
    });
    if (store) {
      throw new ConflictException(
        errorBody('store_exists', 'Já tem uma loja na Coentros.'),
      );
    }
    const values = {
      email: data.email.toLowerCase(),
      kind: data.kind,
      name: data.name || null,
    };
    return this.prisma.storeDraft.upsert({
      where: { user_id: userId },
      create: { user_id: userId, ...values },
      update: values,
      select: { email: true, kind: true, name: true },
    });
  }

  async sweep(now = new Date()) {
    try {
      await this.sendReminders(now);
    } catch (error) {
      this.logger.error('Falha nos lembretes de criar loja', error);
    }
  }

  /** Os rascunhos parados há um dia: um lembrete a cada um, uma só vez. */
  async sendReminders(now = new Date()) {
    const due = await this.prisma.storeDraft.findMany({
      where: {
        reminder_sent_at: null,
        updated_at: { lte: new Date(now.getTime() - DRAFT_REMINDER_DELAY_MS) },
      },
      select: {
        user_id: true,
        email: true,
        kind: true,
        name: true,
        user: { select: { first_name: true, store: { select: { id: true } } } },
      },
      orderBy: { updated_at: 'asc' },
      take: SWEEP_BATCH,
    });

    let sent = 0;
    for (const draft of due) {
      // Criou a loja por outro lado (ex.: na app): o rascunho já não serve
      if (draft.user.store) {
        await this.prisma.storeDraft.deleteMany({
          where: { user_id: draft.user_id },
        });
        continue;
      }
      // Só quem marca envia (com mais de uma instância da API, só uma ganha)
      const { count } = await this.prisma.storeDraft.updateMany({
        where: { user_id: draft.user_id, reminder_sent_at: null },
        data: { reminder_sent_at: now },
      });
      if (!count) continue;
      try {
        await this.mailService.sendStoreDraftReminder({
          to: draft.email,
          recipientName: draft.user.first_name || null,
          kind: draft.kind === 'restaurant' ? 'restaurant' : 'store',
          storeName: draft.name,
          link: this.createLink(draft.kind),
        });
        sent++;
      } catch (error) {
        // Fica marcado: um lembrete a mais incomoda mais do que um a menos
        this.logger.error(
          `Lembrete de criar loja por enviar (utilizador ${draft.user_id}): ${(error as Error).message}`,
        );
      }
    }
    return sent;
  }

  private createLink(kind: string) {
    const url = new URL(
      '/dashboard/create-store',
      this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:3000',
    );
    url.searchParams.set(
      'tipo',
      kind === 'restaurant' ? 'restaurante' : 'loja',
    );
    return url.toString();
  }
}
