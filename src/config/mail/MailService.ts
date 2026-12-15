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

  // ---------- Reservas de mesa ----------

  /** Ao restaurante: um cliente pediu mesa e espera pela resposta. */
  async sendReservationRequest(mail: ReservationMail): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `Pedido de mesa: ${mail.customerName}, ${partyLabel(mail.partySize)}, ${mail.when}`,
      intro: `${mail.customerName} pediu mesa em ${mail.storeName}. O cliente fica à espera da sua resposta.`,
      rows: storeRows(mail),
      action: 'Confirme ou recuse aqui',
    });
  }

  /** Ao restaurante: uma reserva nova, já confirmada (confirmação automática). */
  async sendReservationBooked(mail: ReservationMail): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `Nova reserva: ${mail.customerName}, ${partyLabel(mail.partySize)}, ${mail.when}`,
      intro: `${mail.customerName} reservou mesa em ${mail.storeName}. Ficou confirmada sozinha (havia lugar e a confirmação automática está ligada).`,
      rows: storeRows(mail),
      action: 'Ver as reservas',
    });
  }

  /** Ao restaurante: o cliente mudou a reserva (hora, pessoas ou pedido). */
  async sendReservationChanged(mail: ReservationMail): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `Reserva alterada: ${mail.customerName}, ${partyLabel(mail.partySize)}, ${mail.when}`,
      intro: `${mail.customerName} alterou a reserva em ${mail.storeName}. Estes são os dados novos.`,
      rows: storeRows(mail),
      action: 'Ver as reservas',
    });
  }

  /** Ao cliente: passou a hora sem o restaurante responder. */
  async sendReservationExpired(mail: ReservationMail): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `${mail.storeName} não respondeu ao seu pedido de mesa`,
      intro: `${mail.storeName} não respondeu a tempo ao pedido de mesa, por isso a reserva não ficou marcada. Pode pedir outra hora ou ligar ao restaurante.`,
      rows: [
        ['Quando', mail.when],
        ['Pessoas', String(mail.partySize)],
        ...(mail.storePhone
          ? ([['Telefone', mail.storePhone]] as [string, string][])
          : []),
      ],
      action: 'Ver as minhas reservas',
    });
  }

  /** Ao cliente: lembrete da mesa confirmada, umas horas antes. */
  async sendReservationReminder(mail: ReservationMail): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `Hoje às ${mail.time}: mesa em ${mail.storeName}`,
      intro: `Lembrete: tem mesa em ${mail.storeName}. Se já não puder ir, cancele para a mesa ficar livre.`,
      rows: [
        ['Quando', mail.when],
        ['Pessoas', String(mail.partySize)],
        ...(mail.storeAddress
          ? ([['Morada', mail.storeAddress]] as [string, string][])
          : []),
        ...(mail.storePhone
          ? ([['Telefone', mail.storePhone]] as [string, string][])
          : []),
      ],
      action: 'Ver a reserva',
    });
  }

  /** Ao restaurante: o cliente desistiu da reserva. */
  async sendReservationCancelledByCustomer(
    mail: ReservationMail,
  ): Promise<void> {
    await this.sendReservationMail(mail, {
      subject: `Reserva cancelada: ${mail.customerName}, ${mail.when}`,
      intro: `${mail.customerName} cancelou a reserva em ${mail.storeName}. A mesa fica livre.`,
      rows: [
        ['Quando', mail.when],
        ['Pessoas', String(mail.partySize)],
      ],
      action: 'Ver as reservas',
    });
  }

  /** Ao cliente: o restaurante confirmou, recusou ou cancelou a reserva. */
  async sendReservationDecision(
    mail: ReservationMail & {
      decision: 'CONFIRMED' | 'DECLINED' | 'CANCELLED';
      reason: string | null;
    },
  ): Promise<void> {
    const where: [string, string][] = mail.storeAddress
      ? [['Morada', mail.storeAddress]]
      : [];
    const reason: [string, string][] = mail.reason
      ? [['Motivo', mail.reason]]
      : [];
    const content = {
      CONFIRMED: {
        subject: `Mesa confirmada em ${mail.storeName}: ${mail.when}`,
        intro: `${mail.storeName} confirmou a sua reserva. Se não puder ir, cancele-a para a mesa ficar livre.`,
        rows: [
          ['Quando', mail.when],
          ['Pessoas', String(mail.partySize)],
          ...where,
        ] as [string, string][],
        action: 'Ver as minhas reservas',
      },
      DECLINED: {
        subject: `${mail.storeName} não pode receber a sua reserva`,
        intro: `${mail.storeName} não pode receber a reserva que pediu. Pode escolher outra hora ou outro restaurante.`,
        rows: [
          ['Quando', mail.when],
          ['Pessoas', String(mail.partySize)],
          ...reason,
        ] as [string, string][],
        action: 'Ver as minhas reservas',
      },
      CANCELLED: {
        subject: `${mail.storeName} cancelou a sua reserva`,
        intro: `${mail.storeName} cancelou a reserva que estava confirmada. Pedimos desculpa pelo incómodo.`,
        rows: [
          ['Quando', mail.when],
          ['Pessoas', String(mail.partySize)],
          ...reason,
        ] as [string, string][],
        action: 'Ver as minhas reservas',
      },
    }[mail.decision];
    await this.sendReservationMail(mail, content);
  }

  /**
   * A carteira da loja mudou de estado no Stripe: faltam dados ou documentos,
   * ficou ativa, ou foi suspensa.
   */
  async sendWalletUpdate(mail: WalletMail): Promise<void> {
    const name = mail.recipientName ?? 'Utilizador';
    const content = {
      action_required: {
        subject: `A carteira de ${mail.storeName} precisa de dados`,
        intro: `Para continuar a receber os pagamentos online e a levantar o saldo de ${mail.storeName}, o nosso parceiro de pagamentos (Stripe) precisa que:`,
        action: 'Abrir a carteira',
      },
      verified: {
        subject: `A carteira de ${mail.storeName} está ativa`,
        intro:
          'Os seus dados foram verificados. Já pode receber os pagamentos online e levantar o saldo para a sua conta bancária.',
        action: 'Ver a carteira',
      },
      restricted: {
        subject: `A carteira de ${mail.storeName} está suspensa`,
        intro:
          'O nosso parceiro de pagamentos (Stripe) suspendeu os pagamentos desta carteira. O saldo continua guardado. Contacte o suporte da Coentros para resolvermos.',
        action: 'Ver a carteira',
      },
    }[mail.kind];

    await this.mailerService.sendMail({
      to: mail.to,
      subject: content.subject,
      text: [
        `Olá ${name},`,
        '',
        content.intro,
        ...mail.items.map((item) => `- ${item}`),
        '',
        `${content.action}: ${mail.link}`,
      ].join('\n'),
      html: `
        <p>Olá ${escapeHtml(name)},</p>

        <p>${escapeHtml(content.intro)}</p>

        ${
          mail.items.length > 0
            ? `<ul>${mail.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
            : ''
        }

        <p><a href="${escapeHtml(mail.link)}">${escapeHtml(content.action)}</a></p>
      `,
    });
  }

  /**
   * A conta bancária dos levantamentos mudou. Se não foi o vendedor (conta
   * roubada), é por aqui que ele sabe a tempo de travar os levantamentos.
   */
  async sendBankAccountChanged(mail: BankAccountMail): Promise<void> {
    const name = mail.recipientName ?? 'Utilizador';
    const when = new Intl.DateTimeFormat('pt-PT', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: 'Europe/Lisbon',
    }).format(mail.changedAt);
    const intro = `A conta bancária onde recebe os levantamentos de ${mail.storeName} foi alterada em ${when}. A nova conta termina em ${mail.last4}.`;
    const warning =
      'Se foi você, não precisa de fazer nada. Se não foi, mude já a palavra-passe da Coentros e contacte o suporte: não peça levantamentos até falarmos consigo.';

    await this.mailerService.sendMail({
      to: mail.to,
      subject: `A conta bancária da carteira de ${mail.storeName} foi alterada`,
      text: [
        `Olá ${name},`,
        '',
        intro,
        '',
        warning,
        '',
        `Ver a carteira: ${mail.link}`,
      ].join('\n'),
      html: `
        <p>Olá ${escapeHtml(name)},</p>

        <p>${escapeHtml(intro)}</p>

        <p><strong>${escapeHtml(warning)}</strong></p>

        <p><a href="${escapeHtml(mail.link)}">Ver a carteira</a></p>
      `,
    });
  }

  /**
   * Começou a criar a loja ou o restaurante e não acabou: um lembrete, com a
   * ligação para continuar. Só se envia uma vez.
   */
  async sendStoreDraftReminder(mail: StoreDraftMail): Promise<void> {
    const greeting = mail.recipientName ? `Olá ${mail.recipientName}` : 'Olá';
    const restaurant = mail.kind === 'restaurant';
    const what = mail.storeName
      ? `${restaurant ? 'o restaurante' : 'a loja'} «${mail.storeName}»`
      : restaurant
        ? 'o seu restaurante'
        : 'a sua loja';
    const subject = restaurant
      ? 'Ainda pretende criar o seu restaurante?'
      : 'Ainda pretende criar a sua loja?';
    const intro = `Começou a criar ${what} na Coentros, mas não chegou a terminar. Faltam só alguns passos e é grátis.`;
    const action = restaurant
      ? 'Continuar a criar o restaurante'
      : 'Continuar a criar a loja';
    const footer =
      'Se já não pretende, pode ignorar este email: não voltamos a enviá-lo.';

    await this.mailerService.sendMail({
      to: mail.to,
      subject,
      text: [
        `${greeting},`,
        '',
        intro,
        '',
        `${action}: ${mail.link}`,
        '',
        footer,
      ].join('\n'),
      html: `
        <p>${escapeHtml(greeting)},</p>

        <p>${escapeHtml(intro)}</p>

        <p><a href="${escapeHtml(mail.link)}">${escapeHtml(action)}</a></p>

        <p style="color: #666;">${escapeHtml(footer)}</p>
      `,
    });
  }

  private async sendReservationMail(
    mail: ReservationMail,
    content: {
      subject: string;
      intro: string;
      rows: [string, string][];
      action: string;
    },
  ): Promise<void> {
    const name = mail.recipientName ?? 'Utilizador';
    await this.mailerService.sendMail({
      to: mail.to,
      subject: content.subject,
      text: [
        `Olá ${name},`,
        '',
        content.intro,
        '',
        ...content.rows.map(([label, value]) => `${label}: ${value}`),
        '',
        `${content.action}: ${mail.link}`,
      ].join('\n'),
      html: `
        <p>Olá ${escapeHtml(name)},</p>

        <p>${escapeHtml(content.intro)}</p>

        <table style="font-size: 15px; border-collapse: collapse;">
          ${content.rows
            .map(
              ([label, value]) =>
                `<tr><td style="padding: 2px 12px 2px 0; color: #666;">${escapeHtml(label)}</td><td style="white-space: pre-wrap;">${escapeHtml(value)}</td></tr>`,
            )
            .join('')}
        </table>

        <p><a href="${escapeHtml(mail.link)}">${escapeHtml(content.action)}</a></p>
      `,
    });
  }
}

/** O que os emails das reservas mostram (a hora já escrita, em Lisboa). */
export type ReservationMail = {
  to: string;
  /** Primeiro nome de quem recebe o email. */
  recipientName: string | null;
  storeName: string;
  storeAddress: string | null;
  storePhone?: string | null;
  customerName: string;
  /** Telefone de quem reservou (só nos emails ao restaurante). */
  contactPhone?: string | null;
  /** "terça-feira, 24 de novembro, às 20:00" */
  when: string;
  /** "20:00" */
  time?: string;
  partySize: number;
  notes: string | null;
  /** A página das reservas (do restaurante ou do cliente). */
  link: string;
};

const partyLabel = (size: number) =>
  `${size} ${size === 1 ? 'pessoa' : 'pessoas'}`;

/** O que o restaurante precisa de saber de uma reserva. */
const storeRows = (mail: ReservationMail): [string, string][] => [
  ['Quando', mail.when],
  ['Pessoas', String(mail.partySize)],
  ...(mail.contactPhone
    ? ([['Telefone', mail.contactPhone]] as [string, string][])
    : []),
  ...(mail.notes ? ([['Pedido', mail.notes]] as [string, string][]) : []),
];

/** Aviso ao vendedor sobre a carteira da loja. */
export type WalletMail = {
  to: string;
  recipientName: string | null;
  storeName: string;
  kind: 'action_required' | 'verified' | 'restricted';
  /** O que falta, já escrito para o vendedor (só em "action_required"). */
  items: string[];
  /** A carteira na Coentros. */
  link: string;
};

export type BankAccountMail = {
  to: string;
  recipientName: string | null;
  storeName: string;
  /** Os últimos 4 dígitos do novo IBAN (nunca o IBAN inteiro). */
  last4: string;
  changedAt: Date;
  /** A carteira na Coentros. */
  link: string;
};

/** Lembrete a quem começou a criar a loja e não acabou. */
export type StoreDraftMail = {
  to: string;
  recipientName: string | null;
  kind: 'store' | 'restaurant';
  /** O nome que chegou a escrever (se escreveu). */
  storeName: string | null;
  /** O "Criar loja ou restaurante" na Coentros. */
  link: string;
};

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
