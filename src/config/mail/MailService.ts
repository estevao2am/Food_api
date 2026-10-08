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
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] ?? c,
  );
