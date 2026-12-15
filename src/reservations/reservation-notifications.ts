import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MailService, type ReservationMail } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { STORE_TIME_ZONE } from '../store/opening-hours';

/** O que aconteceu à reserva, e por isso quem é avisado. */
export type ReservationEvent =
  // Ao restaurante
  | 'requested'
  | 'booked' // confirmada sozinha (confirmação automática)
  | 'changed' // o cliente mudou a hora, as pessoas ou o pedido
  | 'cancelled_by_customer'
  // Ao cliente
  | 'confirmed'
  | 'declined'
  | 'cancelled_by_store'
  | 'expired' // passou a hora sem o restaurante responder
  | 'reminder'; // umas horas antes

const TO_STORE = new Set<ReservationEvent>([
  'requested',
  'booked',
  'changed',
  'cancelled_by_customer',
]);

const DECISIONS = {
  confirmed: 'CONFIRMED',
  declined: 'DECLINED',
  cancelled_by_store: 'CANCELLED',
} as const;

const dateFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: STORE_TIME_ZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const timeFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: STORE_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
});

/** "terça-feira, 24 de novembro, às 20:00" (hora de Lisboa, a dos restaurantes). */
export const reservationWhen = (date: Date) =>
  `${dateFormat.format(date)}, às ${timeFormat.format(date)}`;

/** "20:00" (hora de Lisboa). */
export const reservationTime = (date: Date) => timeFormat.format(date);

/**
 * Avisos por email das reservas de mesa: ao restaurante quando chega um
 * pedido (ou uma reserva confirmada sozinha), o cliente altera ou desiste; ao
 * cliente quando o restaurante responde, quando o pedido fica sem resposta e
 * um lembrete umas horas antes. As reservas registadas pelo restaurante não
 * têm conta: não há email para o cliente.
 */
@Injectable()
export class ReservationNotifications {
  private readonly logger = new Logger(ReservationNotifications.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Envia em segundo plano: a reserva já ficou gravada, e um email que falhe
   * (ou um servidor de email lento) não deve desfazer nem atrasar o pedido.
   */
  notify(reservationId: string, event: ReservationEvent): void {
    this.send(reservationId, event).catch((error: unknown) => {
      // Sem o endereço de email no registo
      this.logger.warn(
        `Aviso da reserva ${reservationId} (${event}) não enviado: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  async send(reservationId: string, event: ReservationEvent): Promise<void> {
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: reservationId },
      select: {
        starts_at: true,
        party_size: true,
        notes: true,
        status_note: true,
        guest_name: true,
        contact_phone: true,
        store: {
          select: {
            name: true,
            address: true,
            phone: true,
            owner: { select: { email: true, first_name: true } },
          },
        },
        user: { select: { email: true, first_name: true, last_name: true } },
      },
    });
    if (!reservation) return;

    const { store, user } = reservation;
    const toStore = TO_STORE.has(event);
    // Sem conta (registada pelo restaurante): não há a quem escrever
    if (!toStore && !user) return;
    // Loja encerrada (sem dono): também não
    if (toStore && !store.owner) return;

    const customerName = user
      ? [user.first_name, user.last_name].filter(Boolean).join(' ')
      : (reservation.guest_name ?? 'Cliente');
    const mail: ReservationMail = {
      to: toStore ? store.owner!.email : user!.email,
      recipientName: toStore ? store.owner!.first_name : user!.first_name,
      storeName: store.name,
      storeAddress: store.address,
      storePhone: store.phone,
      customerName,
      // O telefone de quem reservou só vai para o restaurante
      contactPhone: toStore ? reservation.contact_phone : null,
      when: reservationWhen(reservation.starts_at),
      time: reservationTime(reservation.starts_at),
      partySize: reservation.party_size,
      notes: reservation.notes,
      link: this.link(
        toStore
          ? '/dashboard/store-profile/reservations'
          : '/dashboard/reservations',
      ),
    };

    switch (event) {
      case 'requested':
        return this.mail.sendReservationRequest(mail);
      case 'booked':
        return this.mail.sendReservationBooked(mail);
      case 'changed':
        return this.mail.sendReservationChanged(mail);
      case 'cancelled_by_customer':
        return this.mail.sendReservationCancelledByCustomer(mail);
      case 'expired':
        return this.mail.sendReservationExpired(mail);
      case 'reminder':
        return this.mail.sendReservationReminder(mail);
      default:
        return this.mail.sendReservationDecision({
          ...mail,
          decision: DECISIONS[event],
          reason: reservation.status_note,
        });
    }
  }

  private link(path: string) {
    const base = (
      this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3000'
    ).replace(/\/$/, '');
    return `${base}${path}`;
  }
}
