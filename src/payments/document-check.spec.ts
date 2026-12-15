import { BadRequestException } from '@nestjs/common';

import { assertValidDocument, inspectDocument } from './document-check';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Um PNG (só o cabeçalho conta) com estas dimensões e este tamanho. */
const png = (width: number, height: number, bytes = 8 * 1024) => {
  const buffer = Buffer.alloc(bytes);
  Buffer.from(PNG_SIGNATURE).copy(buffer);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
};

/** Um JPEG com um segmento APP0 (JFIF) antes do SOF0, como as câmaras os gravam. */
const jpeg = (width: number, height: number, sof = 0xc0) => {
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  const frame = Buffer.alloc(19);
  frame.writeUInt8(0xff, 0);
  frame.writeUInt8(sof, 1);
  frame.writeUInt16BE(17, 2);
  frame.writeUInt8(8, 4);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0,
    frame,
    Buffer.alloc(8 * 1024),
  ]);
};

const pdf = (body = '') =>
  Buffer.concat([
    Buffer.from('%PDF-1.7\n'),
    Buffer.alloc(8 * 1024, ' '),
    Buffer.from(`${body}\n%%EOF`),
  ]);

const file = (buffer: Buffer) => ({ buffer, size: buffer.length });

/** O código de erro que a API devolve ao vendedor. */
const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { code: string })
      .code;
  }
  throw new Error('O documento devia ter sido recusado');
};

describe('inspectDocument', () => {
  it('lê as dimensões de um PNG', () => {
    expect(inspectDocument(png(1600, 1000))).toEqual({
      kind: 'png',
      width: 1600,
      height: 1000,
    });
  });

  it('lê as dimensões de um JPEG, mesmo com segmentos antes do SOF', () => {
    expect(inspectDocument(jpeg(3024, 4032))).toEqual({
      kind: 'jpeg',
      width: 3024,
      height: 4032,
    });
    // JPEG progressivo (SOF2)
    expect(inspectDocument(jpeg(1200, 900, 0xc2))).toMatchObject({
      width: 1200,
      height: 900,
    });
  });

  it('reconhece um PDF e se tem palavra-passe', () => {
    expect(inspectDocument(pdf())).toEqual({ kind: 'pdf', encrypted: false });
    expect(inspectDocument(pdf('trailer << /Encrypt 5 0 R >>'))).toEqual({
      kind: 'pdf',
      encrypted: true,
    });
  });

  it('não confia no nome nem no tipo: um ficheiro qualquer não é documento', () => {
    expect(inspectDocument(Buffer.from('GIF89a......'))).toBeNull();
    expect(inspectDocument(Buffer.alloc(0))).toBeNull();
  });
});

describe('assertValidDocument', () => {
  it('aceita uma foto nítida e devolve o que se sabe dela', () => {
    expect(assertValidDocument(file(png(1600, 1000)), 'frente')).toEqual({
      kind: 'png',
      width: 1600,
      height: 1000,
    });
    expect(assertValidDocument(file(pdf()), 'frente')).toEqual({
      kind: 'pdf',
      encrypted: false,
    });
  });

  it('recusa o que não é foto nem PDF', () => {
    expect(
      codeOf(() =>
        assertValidDocument(file(Buffer.alloc(8 * 1024, 1)), 'frente'),
      ),
    ).toBe('invalid_document_file');
  });

  it('recusa um ficheiro vazio ou cortado', () => {
    expect(
      codeOf(() => assertValidDocument(file(png(1600, 1000, 1024)), 'frente')),
    ).toBe('document_unreadable');
  });

  it('recusa um PDF com palavra-passe', () => {
    expect(
      codeOf(() =>
        assertValidDocument(file(pdf('/Encrypt 5 0 R')), 'comprovativo'),
      ),
    ).toBe('document_encrypted');
  });

  it('recusa fotos acima de 8000 px ou abaixo de 400 px', () => {
    expect(
      codeOf(() => assertValidDocument(file(png(8001, 3000)), 'frente')),
    ).toBe('document_too_large');
    expect(
      codeOf(() => assertValidDocument(file(jpeg(640, 320)), 'verso')),
    ).toBe('document_low_resolution');
  });

  it('diz ao vendedor qual dos lados tem o problema', () => {
    expect(() => assertValidDocument(file(png(640, 320)), 'verso')).toThrow(
      /verso/,
    );
  });
});
