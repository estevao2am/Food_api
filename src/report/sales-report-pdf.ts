import PDFDocument from 'pdfkit';

import type { ReportService } from './report.service';

export type SalesReport = Awaited<ReturnType<ReportService['getSalesReport']>>;
type Store = { name: string; address: string | null };

/**
 * Relatório de vendas em PDF (A4), para a loja guardar ou enviar à
 * contabilidade, só com o que está na Stripe: o resumo, os pagamentos por
 * método e por dia, cada pagamento, o saldo e os levantamentos. As datas
 * são as de Portugal, seja qual for o fuso do servidor.
 */

const TIME_ZONE = 'Europe/Lisbon';
const MARGIN = 48;
// Espaço por cima do rodapé (número da página)
const FOOTER_SPACE = 16;
const CELL_PADDING = 4;
// Uma tabela até esta altura não se parte entre páginas
const KEEP_TOGETHER = 300;

const BRAND = '#074C4E';
const TEXT = '#1C2B2B';
const MUTED = '#6B7A7A';
const LINE = '#DCE3E3';
const HEADER_FILL = '#EEF4F4';
const TOTAL_FILL = '#F6F8F8';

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

export function renderSalesReportPdf(
  report: SalesReport,
  store: Store,
  issuedAt = new Date(),
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    // Para numerar as páginas no fim
    bufferPages: true,
    info: {
      Title: `Relatório de vendas - ${store.name}`,
      Author: 'Coentros',
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  header(doc, report, store, issuedAt);
  summary(doc, report);
  notes(doc);
  if (report.payments.length > 0) {
    methodsTable(doc, report);
    daysTable(doc, report);
    paymentsTable(doc, report);
  }
  walletSection(doc, report);
  footers(doc);

  doc.end();
  return done;
}

// ---------- Secções ----------

function header(
  doc: PDFKit.PDFDocument,
  report: SalesReport,
  store: Store,
  issuedAt: Date,
) {
  doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND);
  doc.text('Coentros', MARGIN, MARGIN);
  doc.font('Helvetica-Bold').fontSize(14).fillColor(TEXT);
  doc.text('Relatório de vendas');
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  doc.text('Pagamentos online processados pela Stripe');
  doc.moveDown(0.6);

  doc.font('Helvetica-Bold').fontSize(10).fillColor(TEXT);
  doc.text(printable(store.name));
  doc.font('Helvetica').fillColor(MUTED);
  if (store.address) {
    doc.text(printable(store.address));
  }
  doc.moveDown(0.4);

  // `to` não entra: o último dia é o anterior
  const last = new Date(new Date(report.to).getTime() - 1);
  doc.fillColor(TEXT);
  doc.text(
    `Período: ${longDate.format(new Date(report.from))} a ${longDate.format(last)}`,
  );
  doc.fillColor(MUTED);
  doc.text(
    `Emitido a ${longDate.format(issuedAt)}, às ${time.format(issuedAt)}`,
  );
  doc.moveDown(0.8);
  rule(doc);
  doc.moveDown(0.8);
}

function summary(doc: PDFKit.PDFDocument, report: SalesReport) {
  const s = report.summary;
  sectionTitle(doc, 'Resumo');

  if (s.payments.count === 0) {
    doc.font('Helvetica').fontSize(10).fillColor(MUTED);
    doc.text('Sem pagamentos online neste período.', MARGIN, doc.y);
    doc.moveDown(1);
    return;
  }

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
  doc.moveDown(0.8);
}

/** Como ler os números (logo a seguir ao resumo). */
function notes(doc: PDFKit.PDFDocument) {
  const lines = [
    'Só entram os pagamentos online da loja na Stripe, na data do pagamento. Os pedidos pagos na loja não passam pela Stripe e não aparecem aqui.',
    'Comissão e portes: o que a Coentros retém de cada pagamento (os portes são pagos à transportadora). O resto é transferido para a conta da loja na Stripe.',
    'Reembolsos: pagamentos deste período devolvidos ao cliente; a transferência para a loja é revertida na mesma proporção.',
  ];
  doc.font('Helvetica').fontSize(8).fillColor(MUTED);
  for (const line of lines) {
    doc.text(line, MARGIN, doc.y, { width: contentWidth(doc) });
    doc.moveDown(0.2);
  }
  doc.moveDown(1);
}

function methodsTable(doc: PDFKit.PDFDocument, report: SalesReport) {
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
    { title: 'Por método de pagamento' },
  );
}

function daysTable(doc: PDFKit.PDFDocument, report: SalesReport) {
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
    { title: 'Pagamentos por dia' },
  );
}

function paymentsTable(doc: PDFKit.PDFDocument, report: SalesReport) {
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
    { title: `Pagamentos (${report.payments.length})`, fontSize: 7.5 },
  );
}

function walletSection(doc: PDFKit.PDFDocument, report: SalesReport) {
  const wallet = report.wallet;

  // O saldo, o resumo e os primeiros levantamentos ficam na mesma página
  if (doc.y + 220 > pageBottom(doc)) {
    doc.addPage();
  }
  sectionTitle(doc, 'Carteira na Stripe');
  amountRow(
    doc,
    'Saldo disponível para levantar (agora)',
    euros(wallet.available_cents),
  );
  amountRow(
    doc,
    'Saldo pendente, a libertar pela Stripe (agora)',
    euros(wallet.pending_cents),
  );
  doc.moveDown(0.4);
  amountRow(
    doc,
    `Levantado para o banco no período (${plural(wallet.count, 'levantamento', 'levantamentos')})`,
    euros(wallet.paid_cents + wallet.in_progress_cents),
    { bold: true },
  );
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
  doc.font('Helvetica').fontSize(8).fillColor(MUTED);
  doc.text(
    'Os levantamentos de um período podem incluir pagamentos de períodos anteriores.',
    MARGIN,
    doc.y,
  );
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

/** "Página 1 de 3" e o aviso, em todas as páginas. */
function footers(doc: PDFKit.PDFDocument) {
  const { start, count } = doc.bufferedPageRange();
  for (let index = start; index < start + count; index++) {
    doc.switchToPage(index);
    // Escrever na margem de baixo sem o PDFKit abrir outra página
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - MARGIN + 12;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    doc.text(
      'Coentros · Documento informativo. Não substitui fatura.',
      MARGIN,
      y,
      { lineBreak: false },
    );
    doc.text(`Página ${index - start + 1} de ${count}`, MARGIN, y, {
      width: contentWidth(doc),
      align: 'right',
      lineBreak: false,
    });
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

/** Título de secção; não fica sozinho no fim da página. */
function sectionTitle(doc: PDFKit.PDFDocument, title: string) {
  if (doc.y + 70 > pageBottom(doc)) {
    doc.addPage();
  }
  doc.font('Helvetica-Bold').fontSize(12).fillColor(BRAND);
  doc.text(title, MARGIN, doc.y);
  doc.moveDown(0.4);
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
  { title, fontSize = 8.5 }: { title?: string; fontSize?: number } = {},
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
    sectionTitle(doc, title);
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
