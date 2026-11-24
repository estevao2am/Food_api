import { Injectable } from '@nestjs/common';
import { MailerService } from '@nestjs-modules/mailer';

@Injectable()
export class MailService {
  constructor(private readonly mailerService: MailerService) {}

  async sendWelcomeEmail(email: string, name?: string | null): Promise<void> {
    console.log('Enviando email para:', email);

    await this.mailerService.sendMail({
      to: email,
      subject: 'Bem-vindo ao Mister Pizza 🍕',

      text: `Olá ${name ?? 'Utilizador'}, bem-vindo ao Mister Pizza!`,

      html: `
        <h1>Olá ${name ?? 'Utilizador'}! 🍕</h1>

        <p>
          Bem-vindo ao <strong>Mister Pizza</strong>.
        </p>

        <p>
          A tua conta foi criada com sucesso.
        </p>
      `,
    });

    console.log('Email enviado com sucesso!');
  }

  async sendPasswordResetCode(
    email: string,
    name: string | null,
    code: string,
    expiresInMinutes: number,
  ): Promise<void> {
    const greeting = `Olá ${escapeHtml(name ?? 'Utilizador')}`;

    await this.mailerService.sendMail({
      to: email,
      subject: `${code} é o teu código para recuperar a password`,

      text: `${greeting}, o teu código para criar uma password nova é ${code}. Expira em ${expiresInMinutes} minutos. Se não foste tu a pedir, ignora este email.`,

      html: `
        <p>${greeting},</p>

        <p>O teu código para criar uma password nova é:</p>

        <p style="font-size: 28px; font-weight: bold; letter-spacing: 6px;">${code}</p>

        <p>Expira em ${expiresInMinutes} minutos. Se não foste tu a pedir, ignora este email.</p>
      `,
    });
  }

  /** Pedido de ajuda para a caixa do suporte; "Responder" vai direto para quem escreveu. */
  async sendSupportRequest(request: SupportRequestMail): Promise<void> {
    const { reference, topic, message, side, user, store, order } = request;
    const rows: [string, string][] = [
      ['Referência', reference],
      ['Assunto', topic],
      ['De', `${user.name} <${user.email}> (id ${user.id})`],
      ['Escreve como', side],
      ...(store
        ? ([['Loja da pessoa', `${store.name} (id ${store.id})`]] as [
            string,
            string,
          ][])
        : []),
      ...(order
        ? ([
            ['Pedido', order.id],
            ['Estado', order.status],
            ['Loja do pedido', order.store_name ?? '—'],
            ['Total', `€${(order.total_cents / 100).toFixed(2)}`],
            ['Feito em', order.created_at.toISOString()],
          ] as [string, string][])
        : []),
    ];

    await this.mailerService.sendMail({
      to: request.to,
      replyTo: user.email,
      subject: `[${reference}] ${topic} · ${user.name}`,
      text: `${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\n${message}`,
      html: `
        <table style="font-size: 14px; border-collapse: collapse;">
          ${rows
            .map(
              ([label, value]) =>
                `<tr><td style="padding: 2px 12px 2px 0; color: #666;">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`,
            )
            .join('')}
        </table>
        <p style="white-space: pre-wrap; font-size: 15px;">${escapeHtml(message)}</p>
      `,
    });
  }

  /** Confirmação para quem pediu ajuda, com a referência e a mensagem enviada. */
  async sendSupportConfirmation(
    email: string,
    name: string | null,
    reference: string,
    message: string,
  ): Promise<void> {
    const greeting = `Olá ${escapeHtml(name ?? 'Utilizador')}`;

    await this.mailerService.sendMail({
      to: email,
      subject: `Recebemos o seu pedido de ajuda (${reference})`,
      text: `Olá ${name ?? 'Utilizador'}, recebemos a sua mensagem e vamos responder para este email. A referência é ${reference}.\n\nA sua mensagem:\n${message}`,
      html: `
        <p>${greeting},</p>

        <p>Recebemos a sua mensagem e vamos responder para este email. A referência é <strong>${reference}</strong>.</p>

        <p style="color: #666;">A sua mensagem:</p>
        <p style="white-space: pre-wrap; border-left: 3px solid #ddd; padding-left: 12px;">${escapeHtml(message)}</p>
      `,
    });
  }
}

export type SupportRequestMail = {
  to: string;
  reference: string;
  topic: string;
  message: string;
  side: 'cliente' | 'loja';
  user: { id: string; name: string; email: string };
  store: { id: string; name: string } | null;
  order: {
    id: string;
    status: string;
    total_cents: number;
    created_at: Date;
    store_name: string | null;
  } | null;
};

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] ?? c,
  );
