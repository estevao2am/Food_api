import { existsSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';

import type { ReportService } from './report.service';

export type SalesReport = Awaited<ReturnType<ReportService['getSalesReport']>>;
type Store = { name: string; address: string | null };

/**
 * Relatório de vendas em PDF (A4), para a loja guardar ou enviar à
 * contabilidade, só com o que está na Stripe. Por esta ordem: o cabeçalho
 * com a marca Coentros (logomarca + logotipo), a loja e o período; 1. o
 * resumo; 2. por método; 3. por dia; 4. cada pagamento; 5. a carteira
 * (saldo e levantamentos); e as notas. As datas são as de Portugal, seja
 * qual for o fuso do servidor.
 */

const TIME_ZONE = 'Europe/Lisbon';
const MARGIN = 48;
// Espaço por cima do rodapé
const FOOTER_SPACE = 16;
const CELL_PADDING = 4;
// Uma tabela até esta altura não se parte entre páginas
const KEEP_TOGETHER = 300;

// As cores do logótipo Coentros
const BRAND = '#14532D';
const LEAF = '#4C9A2A';
const CREAM = '#FAF7F0';
const ON_BRAND = '#C9E6B8';
const TEXT = '#1D2A22';
const MUTED = '#6A776F';
const LINE = '#DCE5DE';
const HEADER_FILL = '#EEF5EF';
const TOTAL_FILL = '#F5F8F5';
const SOFT_FILL = '#F3F7F3';

// ---------- Marca ----------

// O ícone (logomarca) e o nome (logotipo), em src/report/assets. O build
// copia-os para junto deste ficheiro (nest-cli.json); com o `start:dev` que
// já corria antes, ainda se leem de src.
const ASSET_DIRS = [
  join(__dirname, 'assets'),
  join(process.cwd(), 'src', 'report', 'assets'),
];
const WORDMARK_RATIO = 583 / 160;

/**
 * O caminho da imagem (ou null). Pelo caminho, e não pelo conteúdo, o PDFKit
 * guarda cada imagem uma só vez por documento, mesmo usada em todas as páginas.
 */
function assetPath(name: string): string | null {
  const dir = ASSET_DIRS.find((d) => existsSync(join(d, name)));
  return dir ? join(dir, name) : null;
}

const BRAND_IMAGES = {
  icon: assetPath('coentro-icon.png'),
  wordmark: assetPath('coentro-wordmark.png'),
};

const PAYMENT_STATUS = {
  paid: 'Pago',
  refunded: 'Reembolsado',
  partially_refunded: 'Reemb. parcial',
} as const;

const WITHDRAWAL_STATUS: Record<string, string> = {
  pending: 'Em processamento',
  in_transit: 'A caminho do banco',
  paid: 'Na conta',
  canceled: 'Cancelado',
  failed: 'Falhou',
};

// Igual ao formatEuro da app: "€10,00"
const euros = (cents: number) =>
  `€${(Math.abs(cents) / 100).toFixed(2).replace('.', ',')}`;
const minus = (cents: number) => (cents > 0 ? `-${euros(cents)}` : '—');
const percent = (part: number, total: number) =>
  total > 0 ? `${Math.round((part / total) * 100)}%` : '—';
const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const longDate = new Intl.DateTimeFormat('pt-PT', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const shortDate = new Intl.DateTimeFormat('pt-PT', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const time = new Intl.DateTimeFormat('pt-PT', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
});
// Os dias do relatório já vêm em "AAAA-MM-DD" (Lisboa)
const weekday = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'UTC',
  weekday: 'short',
});
const dayLabel = (date: string) => {
  const [year, month, dayOfMonth] = date.split('-');
  return `${weekday.format(new Date(`${date}T00:00:00Z`))} ${dayOfMonth}/${month}/${year}`;
};

// A Helvetica do PDF só tem o alfabeto latino (WinAnsi): o resto (emojis,
// outros alfabetos) sairia trocado, por isso não se escreve
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ' + '‘’“”•–—˜™š›œžŸ');
const printable = (text: string) =>
  [...text]
    .filter((char) => char.charCodeAt(0) <= 0xff || WIN_ANSI_EXTRA.has(char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

/** "coentros-vendas-2026-10.pdf": o mês em que o período começa. */
export function salesReportFilename(from: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(from);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `coentros-vendas-${part('year')}-${part('month')}.pdf`;
}

const lisbonParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const monthYear = new Intl.DateTimeFormat('pt-PT', {
  timeZone: TIME_ZONE,
  month: 'long',
  year: 'numeric',
});

/** Meia-noite do dia 1 em Lisboa: "AAAA-MM", senão null. */
function monthStartOf(date: Date) {
  const parts = Object.fromEntries(
    lisbonParts.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return parts.day === '01' && parts.hour === '00' && parts.minute === '00'
    ? `${parts.year}-${parts.month}`
    : null;
}

/**
 * "Outubro de 2026" quando o período é um mês certo (o caso da app);
 * senão "01/10/2026 – 15/10/2026".
 */
export function periodTitle(report: Pick<SalesReport, 'from' | 'to'>) {
  const from = new Date(report.from);
  const to = new Date(report.to);
  const first = monthStartOf(from);
  const next = monthStartOf(to);
  if (first && next) {
    const [year, month] = first.split('-').map(Number);
    const expected = `${month === 12 ? year + 1 : year}-${String((month % 12) + 1).padStart(2, '0')}`;
    if (next === expected) {
      const label = monthYear.format(from);
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
  }
  return `${shortDate.format(from)} – ${shortDate.format(lastDay(report))}`;
}

/** `to` não entra: o último dia é o anterior. */
const lastDay = (report: Pick<SalesReport, 'to'>) =>
  new Date(new Date(report.to).getTime() - 1);

export function renderSalesReportPdf(
  report: SalesReport,
  store: Store,
  issuedAt = new Date(),
): Promise<Buffer> {
  const period = periodTitle(report);
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    // Para numerar as páginas no fim
    bufferPages: true,
    info: {
      Title: `Relatório de vendas - ${store.name} - ${period}`,
      Author: 'Coentros',
      Creator: 'Coentros',
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // As secções numeram-se pela ordem em que aparecem
  let section = 0;
  const next = () => ++section;

  header(doc, report, store, period, issuedAt);
  summary(doc, report, next());
  if (report.payments.length > 0) {
    methodsTable(doc, report, next());
    daysTable(doc, report, next());
    paymentsTable(doc, report, next());
  }
  walletSection(doc, report, next());
  notes(doc);
  footers(doc, store, period);

  doc.end();
  return done;
}

// ---------- Secções ----------

/**
 * A marca (logomarca + logotipo) à esquerda e o título do documento à
 * direita; por baixo, a loja e o período em dois blocos.
 */
function header(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  store: Store,
  period: string,
  issuedAt: Date,
) {
  const top = MARGIN;
  const logoHeight = 34;
  brandLockup(doc, MARGIN, top, logoHeight);

  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(LEAF);
  doc.text('RELATÓRIO DE VENDAS', MARGIN, top + 2, {
    width: contentWidth(doc),
    align: 'right',
    characterSpacing: 1.2,
  });
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BRAND);
  doc.text(period, MARGIN, top + 14, {
    width: contentWidth(doc),
    align: 'right',
  });

  // Linha da marca: verde-escuro, com o início na cor da folha
  const ruleY = top + logoHeight + 12;
  doc.rect(MARGIN, ruleY, contentWidth(doc), 2).fill(BRAND);
  doc.rect(MARGIN, ruleY, 56, 2).fill(LEAF);

  infoBoxes(doc, ruleY + 14, [
    {
      label: 'LOJA',
      lines: [
        { text: printable(store.name), bold: true },
        ...(store.address
          ? [{ text: printable(store.address), muted: true }]
          : []),
      ],
    },
    {
      label: 'PERÍODO',
      lines: [
        {
          text: `${longDate.format(new Date(report.from))} a ${longDate.format(lastDay(report))}`,
          bold: true,
        },
        {
          text: `Emitido a ${longDate.format(issuedAt)}, às ${time.format(issuedAt)}`,
          muted: true,
        },
        {
          text: 'Pagamentos online processados pela Stripe',
          muted: true,
        },
      ],
    },
  ]);
  doc.moveDown(1.4);
}

function summary(doc: PDFKit.PDFDocument, report: SalesReport, number: number) {
  const s = report.summary;
  sectionTitle(doc, 'Resumo', number);

  if (s.payments.count === 0) {
    doc.font('Helvetica').fontSize(10).fillColor(MUTED);
    doc.text('Sem pagamentos online neste período.', MARGIN, doc.y);
    doc.moveDown(1);
    return;
  }

  kpiTiles(doc, [
    {
      label: 'Pagamentos recebidos',
      value: euros(s.payments.total_cents),
      note: plural(s.payments.count, 'pagamento', 'pagamentos'),
    },
    {
      label: 'Retido pela Coentros',
      value: minus(s.retained_cents),
      note: 'Comissão e portes',
    },
    {
      label: 'Líquido para a loja',
      value: euros(s.net_cents),
      note:
        s.refunds.count > 0
          ? `Já sem ${plural(s.refunds.count, 'reembolso', 'reembolsos')}`
          : 'Depois da comissão e dos portes',
      highlight: true,
    },
  ]);

  // As contas por extenso, do que o cliente pagou ao que fica para a loja
  doc.font('Helvetica-Bold').fontSize(7).fillColor(LEAF);
  doc.text('DETALHE', MARGIN, doc.y, { characterSpacing: 1 });
  doc.moveDown(0.4);
  amountRow(
    doc,
    `Pagamentos recebidos (${s.payments.count})`,
    euros(s.payments.total_cents),
    { bold: true },
  );
  amountRow(
    doc,
    'Comissão e portes (retidos pela Coentros)',
    minus(s.retained_cents),
  );
  amountRow(doc, 'Transferido para a loja', euros(s.store_cents));
  amountRow(
    doc,
    `Reembolsos (${s.refunds.count}), parte da loja`,
    minus(s.refunds.store_cents),
  );
  rule(doc);
  doc.moveDown(0.3);
  amountRow(doc, 'Líquido para a loja', euros(s.net_cents), { bold: true });
  doc.moveDown(0.5);
  amountRow(doc, 'Valor médio por pagamento', euros(s.average_cents));
  if (s.refunds.count > 0) {
    amountRow(
      doc,
      'Total devolvido aos clientes',
      euros(s.refunds.total_cents),
      { muted: true },
    );
  }
  doc.moveDown(1.4);
}

/** Como ler os números (no fim, depois de todas as secções). */
function notes(doc: PDFKit.PDFDocument) {
  const lines = [
    'Só entram os pagamentos online da loja na Stripe, na data do pagamento. Os pedidos pagos na loja não passam pela Stripe e não aparecem aqui.',
    'Comissão e portes: o que a Coentros retém de cada pagamento (os portes são pagos à transportadora). O resto é transferido para a conta da loja na Stripe.',
    'Reembolsos: pagamentos deste período devolvidos ao cliente; a transferência para a loja é revertida na mesma proporção.',
    'Os levantamentos de um período podem incluir pagamentos de períodos anteriores.',
  ];
  sectionTitle(doc, 'Notas');
  doc.font('Helvetica').fontSize(8).fillColor(MUTED);
  for (const line of lines) {
    if (doc.y + 24 > pageBottom(doc)) {
      doc.addPage();
    }
    const y = doc.y;
    doc.fillColor(LEAF).text('•', MARGIN, y);
    doc.fillColor(MUTED).text(line, MARGIN + 10, y, {
      width: contentWidth(doc) - 10,
    });
    doc.moveDown(0.3);
  }
}

function methodsTable(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  number: number,
) {
  const total = report.summary.payments.total_cents;
  table(
    doc,
    [
      { title: 'Método de pagamento', width: 259 },
      { title: 'Pagamentos', width: 80, align: 'right' },
      { title: 'Valor', width: 90, align: 'right' },
      { title: '%', width: 70, align: 'right' },
    ],
    report.by_method.map((row) => ({
      cells: [
        row.method,
        String(row.count),
        euros(row.total_cents),
        percent(row.total_cents, total),
      ],
    })),
    { title: 'Por método de pagamento', number },
  );
}

function daysTable(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  number: number,
) {
  const s = report.summary;
  table(
    doc,
    [
      { title: 'Dia', width: 199 },
      { title: 'Pagamentos', width: 90, align: 'right' },
      { title: 'Valor', width: 105, align: 'right' },
      { title: 'Líquido p/ loja', width: 105, align: 'right' },
    ],
    [
      ...report.days.map((day) => ({
        cells: [
          dayLabel(day.date),
          String(day.count),
          euros(day.total_cents),
          euros(day.net_cents),
        ],
      })),
      {
        cells: [
          'Total',
          String(s.payments.count),
          euros(s.payments.total_cents),
          euros(s.net_cents),
        ],
        bold: true,
        fill: TOTAL_FILL,
      },
    ],
    { title: 'Pagamentos por dia', number },
  );
}

function paymentsTable(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  number: number,
) {
  const s = report.summary;
  table(
    doc,
    [
      { title: 'Data', width: 50 },
      { title: 'Referência', width: 128 },
      { title: 'Método', width: 72 },
      { title: 'Estado', width: 58 },
      { title: 'Valor', width: 46, align: 'right' },
      { title: 'Coentros', width: 48, align: 'right' },
      { title: 'Reemb.', width: 46, align: 'right' },
      { title: 'Loja', width: 51, align: 'right' },
    ],
    [
      // Do mais antigo para o mais recente, como num extrato
      ...[...report.payments].reverse().map((payment) => {
        const paidAt = new Date(payment.paid_at);
        return {
          cells: [
            `${shortDate.format(paidAt)}\n${time.format(paidAt)}`,
            [
              payment.order_id && `Pedido #${payment.order_id.slice(0, 8)}`,
              payment.id,
            ]
              .filter(Boolean)
              .join('\n'),
            printable(payment.method_label),
            PAYMENT_STATUS[payment.status],
            euros(payment.amount_cents),
            minus(payment.retained_cents),
            minus(payment.store_refunded_cents),
            euros(payment.net_cents),
          ],
          color: payment.status === 'refunded' ? MUTED : TEXT,
        };
      }),
      {
        cells: [
          'Total',
          plural(s.payments.count, 'pagamento', 'pagamentos'),
          '',
          '',
          euros(s.payments.total_cents),
          minus(s.retained_cents),
          minus(s.refunds.store_cents),
          euros(s.net_cents),
        ],
        bold: true,
        fill: TOTAL_FILL,
      },
    ],
    {
      title: `Pagamentos (${report.payments.length})`,
      number,
      fontSize: 7.5,
    },
  );
}

function walletSection(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  number: number,
) {
  const wallet = report.wallet;

  // O saldo, o resumo e os primeiros levantamentos ficam na mesma página
  if (doc.y + 220 > pageBottom(doc)) {
    doc.addPage();
  }
  sectionTitle(doc, 'Carteira na Stripe', number);
  kpiTiles(doc, [
    {
      label: 'Disponível para levantar',
      value: euros(wallet.available_cents),
      note: 'Saldo agora',
    },
    {
      label: 'Pendente na Stripe',
      value: euros(wallet.pending_cents),
      note: 'Saldo agora, ainda a libertar',
    },
    {
      label: 'Levantado no período',
      value: euros(wallet.paid_cents + wallet.in_progress_cents),
      note: plural(wallet.count, 'levantamento', 'levantamentos'),
    },
  ]);
  if (wallet.in_progress_cents > 0) {
    amountRow(
      doc,
      'Dos quais a caminho do banco',
      euros(wallet.in_progress_cents),
      { indent: true },
    );
  }
  if (wallet.failed_count > 0) {
    amountRow(
      doc,
      `Falhados ou cancelados (${wallet.failed_count}): o dinheiro voltou à carteira`,
      '',
      { muted: true },
    );
  }
  doc.moveDown(0.8);

  if (wallet.withdrawals.length === 0) {
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED);
    doc.text('Sem levantamentos neste período.', MARGIN, doc.y);
    doc.moveDown(1);
    return;
  }

  table(
    doc,
    [
      { title: 'Data', width: 90 },
      { title: 'Levantamento', width: 170 },
      { title: 'Estado', width: 100 },
      { title: 'Chegada', width: 69 },
      { title: 'Valor', width: 70, align: 'right' },
    ],
    [...wallet.withdrawals].reverse().map((withdrawal) => {
      const failed =
        withdrawal.status === 'failed' || withdrawal.status === 'canceled';
      return {
        cells: [
          `${shortDate.format(new Date(withdrawal.created_at))} ${time.format(new Date(withdrawal.created_at))}`,
          [
            withdrawal.method === 'instant'
              ? 'Instantâneo'
              : 'Normal (transferência)',
            withdrawal.reference && `Ref. ${printable(withdrawal.reference)}`,
            withdrawal.id,
          ]
            .filter(Boolean)
            .join('\n'),
          WITHDRAWAL_STATUS[withdrawal.status] ?? withdrawal.status,
          shortDate.format(new Date(withdrawal.arrival_date)),
          euros(withdrawal.amount_cents),
        ],
        color: failed ? MUTED : TEXT,
      };
    }),
  );
}

/**
 * Em todas as páginas: a logomarca, de que relatório se trata (loja e
 * período, para as folhas soltas), o aviso e "Página 1 de 3".
 */
function footers(doc: PDFKit.PDFDocument, store: Store, period: string) {
  const { start, count } = doc.bufferedPageRange();
  // Um nome muito comprido não pode empurrar o número da página
  const name = printable(store.name);
  const storeName = name.length > 40 ? `${name.slice(0, 39)}…` : name;
  const pageWidth = 70;
  for (let index = start; index < start + count; index++) {
    doc.switchToPage(index);
    // Escrever na margem de baixo sem o PDFKit abrir outra página
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - MARGIN + 4;
    doc
      .moveTo(MARGIN, y)
      .lineTo(MARGIN + contentWidth(doc), y)
      .lineWidth(0.5)
      .strokeColor(LINE)
      .stroke();

    const iconSize = 16;
    let textX = MARGIN;
    if (BRAND_IMAGES.icon) {
      doc.image(BRAND_IMAGES.icon, MARGIN, y + 7, {
        width: iconSize,
        height: iconSize,
      });
      textX += iconSize + 6;
    }
    const textWidth = contentWidth(doc) - (textX - MARGIN) - pageWidth;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(TEXT);
    doc.text(`Relatório de vendas · ${storeName} · ${period}`, textX, y + 7, {
      width: textWidth,
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(7).fillColor(MUTED);
    doc.text(
      'Coentros · Documento informativo. Não substitui fatura.',
      textX,
      y + 17,
      { width: textWidth, lineBreak: false },
    );
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED);
    doc.text(
      `Página ${index - start + 1} de ${count}`,
      MARGIN + contentWidth(doc) - pageWidth,
      y + 11,
      { width: pageWidth, align: 'right', lineBreak: false },
    );
    doc.page.margins.bottom = bottom;
  }
}

// ---------- Auxiliares ----------

const contentWidth = (doc: PDFKit.PDFDocument) => doc.page.width - MARGIN * 2;

const pageBottom = (doc: PDFKit.PDFDocument) =>
  doc.page.height - doc.page.margins.bottom - FOOTER_SPACE;

function rule(doc: PDFKit.PDFDocument) {
  doc
    .moveTo(MARGIN, doc.y)
    .lineTo(MARGIN + contentWidth(doc), doc.y)
    .lineWidth(0.75)
    .strokeColor(LINE)
    .stroke();
}

/** Título de secção ("2  Por método"); não fica sozinho no fim da página. */
function sectionTitle(doc: PDFKit.PDFDocument, title: string, number?: number) {
  if (doc.y + 70 > pageBottom(doc)) {
    doc.addPage();
  }
  const y = doc.y;
  let x = MARGIN;
  if (number !== undefined) {
    // O número num quadrado com a cor da marca
    const size = 15;
    doc.roundedRect(MARGIN, y - 1, size, size, 3).fill(BRAND);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(CREAM);
    doc.text(String(number), MARGIN, y + 2.5, {
      width: size,
      align: 'center',
      lineBreak: false,
    });
    x += size + 7;
  }
  doc.font('Helvetica-Bold').fontSize(12).fillColor(BRAND);
  doc.text(title, x, y, { width: contentWidth(doc) - (x - MARGIN) });
  doc.x = MARGIN;
  doc.moveDown(0.5);
}

/**
 * Logomarca (o ícone) + logotipo (o nome), lado a lado, com `height` de
 * altura. Sem as imagens, escreve "Coentros".
 */
function brandLockup(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  height: number,
) {
  const { icon, wordmark } = BRAND_IMAGES;
  if (!icon || !wordmark) {
    doc.font('Helvetica-Bold').fontSize(20).fillColor(BRAND);
    doc.text('Coentros', x, y + height / 2 - 10, { lineBreak: false });
    return;
  }
  doc.image(icon, x, y, { width: height, height });
  // O nome um pouco mais baixo que o ícone, ao centro
  const wordHeight = height * 0.74;
  doc.image(wordmark, x + height + 9, y + (height - wordHeight) / 2, {
    width: wordHeight * WORDMARK_RATIO,
    height: wordHeight,
  });
}

type InfoBox = {
  label: string;
  lines: { text: string; bold?: boolean; muted?: boolean }[];
};

/** Blocos lado a lado (ex.: a loja e o período), com a mesma altura. */
function infoBoxes(doc: PDFKit.PDFDocument, y: number, boxes: InfoBox[]) {
  const gap = 12;
  const pad = 10;
  const width = (contentWidth(doc) - gap * (boxes.length - 1)) / boxes.length;
  const inner = width - pad * 2;
  const style = (line: InfoBox['lines'][number]) =>
    doc
      .font(line.bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(line.bold ? 10 : 8.5);

  const labelHeight = 13;
  const heightOf = (box: InfoBox) =>
    box.lines.reduce(
      (total, line) =>
        total + style(line).heightOfString(line.text, { width: inner }) + 1.5,
      pad * 2 + labelHeight,
    );
  const height = Math.max(...boxes.map(heightOf));

  boxes.forEach((box, index) => {
    const x = MARGIN + index * (width + gap);
    doc.roundedRect(x, y, width, height, 6).fill(SOFT_FILL);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(LEAF);
    doc.text(box.label, x + pad, y + pad, {
      width: inner,
      characterSpacing: 1,
    });
    let lineY = y + pad + labelHeight;
    for (const line of box.lines) {
      style(line).fillColor(line.muted ? MUTED : TEXT);
      doc.text(line.text, x + pad, lineY, { width: inner });
      lineY = doc.y + 1.5;
    }
  });
  doc.x = MARGIN;
  doc.y = y + height;
}

type Kpi = { label: string; value: string; note: string; highlight?: boolean };

/** Os números principais em destaque (o último a verde, o que fica para a loja). */
function kpiTiles(doc: PDFKit.PDFDocument, tiles: Kpi[]) {
  const gap = 10;
  const pad = 10;
  const height = 60;
  const width = (contentWidth(doc) - gap * (tiles.length - 1)) / tiles.length;
  if (doc.y + height > pageBottom(doc)) {
    doc.addPage();
  }
  const y = doc.y;
  tiles.forEach((tile, index) => {
    const x = MARGIN + index * (width + gap);
    doc
      .roundedRect(x, y, width, height, 6)
      .fill(tile.highlight ? BRAND : SOFT_FILL);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(tile.highlight ? ON_BRAND : MUTED);
    doc.text(tile.label, x + pad, y + pad, {
      width: width - pad * 2,
      lineBreak: false,
    });
    doc
      .font('Helvetica-Bold')
      .fontSize(16)
      .fillColor(tile.highlight ? CREAM : TEXT);
    doc.text(tile.value, x + pad, y + pad + 12, {
      width: width - pad * 2,
      lineBreak: false,
    });
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(tile.highlight ? ON_BRAND : MUTED);
    doc.text(tile.note, x + pad, y + pad + 32, {
      width: width - pad * 2,
      lineBreak: false,
    });
  });
  doc.x = MARGIN;
  doc.y = y + height + 12;
}

/** Descrição à esquerda e valor à direita, na mesma linha. */
function amountRow(
  doc: PDFKit.PDFDocument,
  label: string,
  value: string,
  {
    bold = false,
    indent = false,
    muted = false,
  }: { bold?: boolean; indent?: boolean; muted?: boolean } = {},
) {
  const valueWidth = 120;
  const x = MARGIN + (indent ? 14 : 0);
  if (doc.y + 16 > pageBottom(doc)) {
    doc.addPage();
  }
  const y = doc.y;
  doc
    .font(bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(10)
    .fillColor(bold ? TEXT : MUTED);
  doc.text(label, x, y, {
    width: contentWidth(doc) - valueWidth - (x - MARGIN),
  });
  const below = doc.y;
  doc.fillColor(muted ? MUTED : TEXT);
  doc.text(value, MARGIN + contentWidth(doc) - valueWidth, y, {
    width: valueWidth,
    align: 'right',
  });
  doc.x = MARGIN;
  doc.y = Math.max(below, doc.y) + 3;
}

type Column = { title: string; width: number; align?: 'right' };
type Row = { cells: string[]; color?: string; bold?: boolean; fill?: string };

/**
 * Tabela com título e cabeçalho. Uma tabela pequena que não cabe no resto
 * da página passa toda para a seguinte; uma grande parte-se, e o cabeçalho
 * repete-se em cada página.
 */
function table(
  doc: PDFKit.PDFDocument,
  columns: Column[],
  rows: Row[],
  {
    title,
    number,
    fontSize = 8.5,
  }: { title?: string; number?: number; fontSize?: number } = {},
) {
  const header: Row = {
    cells: columns.map((column) => column.title),
    color: MUTED,
    bold: true,
    fill: HEADER_FILL,
  };
  const heightOf = (row: Row) => rowHeight(doc, columns, row, fontSize);

  const titleHeight = title ? 24 : 0;
  const whole = [header, ...rows].reduce(
    (total, row) => total + heightOf(row),
    0,
  );
  const start = whole <= KEEP_TOGETHER ? whole : heightOf(header) + 60;
  if (doc.y + titleHeight + start > pageBottom(doc)) {
    doc.addPage();
  }
  if (title) {
    sectionTitle(doc, title, number);
  }
  drawRow(doc, columns, header, fontSize);
  for (const row of rows) {
    if (doc.y + heightOf(row) > pageBottom(doc)) {
      doc.addPage();
      drawRow(doc, columns, header, fontSize);
    }
    drawRow(doc, columns, row, fontSize);
  }
  doc.moveDown(1.2);
}

function rowHeight(
  doc: PDFKit.PDFDocument,
  columns: Column[],
  row: Row,
  fontSize: number,
) {
  doc.font(row.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
  const tallest = Math.max(
    ...columns.map((column, index) =>
      doc.heightOfString(row.cells[index] || ' ', {
        width: column.width - CELL_PADDING * 2,
      }),
    ),
  );
  return tallest + CELL_PADDING * 2 + 2;
}

function drawRow(
  doc: PDFKit.PDFDocument,
  columns: Column[],
  row: Row,
  fontSize: number,
) {
  const height = rowHeight(doc, columns, row, fontSize);
  const y = doc.y;
  if (row.fill) {
    doc.rect(MARGIN, y, contentWidth(doc), height).fill(row.fill);
  }
  doc
    .font(row.bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(fontSize)
    .fillColor(row.color ?? TEXT);
  let x = MARGIN;
  columns.forEach((column, index) => {
    doc.text(row.cells[index] ?? '', x + CELL_PADDING, y + CELL_PADDING + 1, {
      width: column.width - CELL_PADDING * 2,
      align: column.align ?? 'left',
    });
    x += column.width;
  });
  doc
    .moveTo(MARGIN, y + height)
    .lineTo(MARGIN + contentWidth(doc), y + height)
    .lineWidth(0.5)
    .strokeColor(LINE)
    .stroke();
  doc.x = MARGIN;
  doc.y = y + height;
}
