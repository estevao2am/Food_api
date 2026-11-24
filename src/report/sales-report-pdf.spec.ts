import { inflateSync } from 'node:zlib';

import {
  type SalesReport,
  periodTitle,
  renderSalesReportPdf,
  salesReportFilename,
} from './sales-report-pdf';

/** Relatório de outubro de 2026 com `count` pagamentos MB WAY de 13 €. */
const report = (count: number): SalesReport => {
  const payments = Array.from({ length: count }, (_, index) => ({
    id: `pi_3Q${String(index).padStart(22, '0')}`,
    order_id: `order-${index}`,
    paid_at: '2026-10-10T10:00:00.000Z',
    method: 'MB WAY',
    method_label: 'MB WAY',
    status: 'paid' as const,
    amount_cents: 1_300,
    retained_cents: 350,
    store_cents: 950,
    refunded_cents: 0,
    store_refunded_cents: 0,
    net_cents: 950,
  }));
  return {
    from: '2026-09-30T23:00:00.000Z',
    to: '2026-11-01T00:00:00.000Z',
    account_created_at: '2026-08-03T09:00:00.000Z',
    summary: {
      payments: { count, total_cents: count * 1_300 },
      retained_cents: count * 350,
      store_cents: count * 950,
      refunds: { count: 0, total_cents: 0, store_cents: 0 },
      net_cents: count * 950,
      average_cents: count ? 1_300 : 0,
    },
    by_method: count
      ? [{ method: 'MB WAY', count, total_cents: count * 1_300 }]
      : [],
    days: count
      ? [
          {
            date: '2026-10-10',
            count,
            total_cents: count * 1_300,
            net_cents: count * 950,
          },
        ]
      : [],
    payments,
    wallet: {
      available_cents: 0,
      pending_cents: 0,
      count: 0,
      paid_cents: 0,
      in_progress_cents: 0,
      failed_count: 0,
      withdrawals: [],
    },
  };
};

const pages = (pdf: Buffer) =>
  pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;

/** Imagens guardadas no PDF (cada uma uma vez, mesmo usada em várias páginas). */
const images = (pdf: Buffer) =>
  pdf.toString('latin1').match(/\/Subtype \/Image\b/g)?.length ?? 0;

/** O conteúdo das páginas (os streams do PDF vêm comprimidos). */
function pageContents(pdf: Buffer) {
  const text = pdf.toString('latin1');
  const parts: string[] = [];
  const start = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = start.exec(text))) {
    const from = match.index + match[0].length;
    const to = text.indexOf('endstream', from);
    try {
      parts.push(
        inflateSync(pdf.subarray(from, to).subarray(0, -1)).toString('latin1'),
      );
    } catch {
      // Não comprimido (ou não é texto): não interessa aqui
    }
  }
  return parts.join('\n');
}

/** Quantas vezes se desenha a imagem `name` (ex.: o ícone em cada rodapé). */
const drawsOf = (pdf: Buffer, name: string) =>
  pageContents(pdf).match(new RegExp(`/${name} Do\\b`, 'g'))?.length ?? 0;

describe('Relatório de vendas em PDF', () => {
  it('dá ao ficheiro o nome do mês, na hora de Lisboa', () => {
    // 1 de outubro à meia-noite em Lisboa ainda é 30 de setembro em UTC
    expect(salesReportFilename(new Date('2026-09-30T23:00:00.000Z'))).toBe(
      'coentros-vendas-2026-10.pdf',
    );
  });

  it('gera o PDF, com mais páginas quando há muitos pagamentos', async () => {
    // Emojis no nome não podem partir o documento
    const store = { name: 'Padaria São João 🥖', address: null };

    const empty = await renderSalesReportPdf(report(0), store);
    expect(empty.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages(empty)).toBe(1);

    const long = await renderSalesReportPdf(report(80), store);
    expect(pages(long)).toBeGreaterThan(2);
  });

  it('leva a marca: logomarca e logotipo no topo, logomarca em cada rodapé', async () => {
    const store = { name: 'Tasca do Bairro', address: 'Rua A 1, Lisboa' };
    const short = await renderSalesReportPdf(report(0), store);
    const pdf = await renderSalesReportPdf(report(80), store);
    // O ícone e o nome (cada PNG com a máscara da transparência), guardados
    // uma vez: não crescem com o número de páginas
    expect(images(short)).toBe(4);
    expect(images(pdf)).toBe(images(short));
    // O nome só no topo; o ícone no topo e no rodapé de todas as páginas
    const draws = ['I1', 'I2'].map((name) => drawsOf(pdf, name));
    expect(draws.sort((a, b) => a - b)).toEqual([1, pages(pdf) + 1]);
  });

  it('dá ao período o nome do mês quando é um mês certo, em Lisboa', () => {
    expect(
      periodTitle({
        from: '2026-09-30T23:00:00.000Z',
        to: '2026-11-01T00:00:00.000Z',
      }),
    ).toBe('Outubro de 2026');
    expect(
      periodTitle({
        from: '2026-12-01T00:00:00.000Z',
        to: '2027-01-01T00:00:00.000Z',
      }),
    ).toBe('Dezembro de 2026');
    expect(
      periodTitle({
        from: '2026-09-30T23:00:00.000Z',
        to: '2026-10-15T23:00:00.000Z',
      }),
    ).toBe('01/10/2026 – 15/10/2026');
  });
});
