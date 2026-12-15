import { BadRequestException } from '@nestjs/common';

import { errorBody } from '../common/http-error';

// Verificação dos documentos do vendedor ANTES de irem para o Stripe: apanha
// os ficheiros que o Stripe ia recusar (e o vendedor só sabia dias depois).
// Não substitui a verificação do Stripe, que é quem confirma a identidade:
// aqui só se vê se o ficheiro é o que diz ser e se tem qualidade para isso.
//
// Regras do Stripe para documentos de verificação: JPG, PNG ou PDF; a cores;
// até 8000 × 8000 px e 10 MB; o PDF não pode ter palavra-passe.

export type DocumentKind = 'jpeg' | 'png' | 'pdf';

export type DocumentInfo = {
  kind: DocumentKind;
  width?: number;
  height?: number;
  /** PDF com palavra-passe (o Stripe não o consegue abrir). */
  encrypted?: boolean;
};

const MAX_SIDE_PX = 8_000;
// Abaixo disto o texto do documento já não se lê (o Stripe recusa-o)
const MIN_SIDE_PX = 400;
// Um ficheiro deste tamanho não é a foto de um documento
const MIN_BYTES = 2 * 1024;

const startsWith = (buffer: Buffer, bytes: number[]) =>
  buffer.length >= bytes.length && bytes.every((byte, i) => buffer[i] === byte);

/** Largura e altura de um PNG (cabeçalho IHDR, logo a seguir à assinatura). */
function pngSize(buffer: Buffer) {
  if (buffer.length < 24) return {};
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Largura e altura de um JPEG (no primeiro marcador SOF que aparecer). */
function jpegSize(buffer: Buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    // SOF0–SOF15, exceto DHT (C4), JPG (C8) e DAC (CC)
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
      };
    }
    // Marcadores sem tamanho (início/fim, reinício)
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      offset += 2;
      continue;
    }
    offset += 2 + buffer.readUInt16BE(offset + 2);
  }
  return {};
}

/** O que o ficheiro é de facto, pelos primeiros bytes (não pelo nome ou pelo tipo que o browser diz). */
export function inspectDocument(buffer: Buffer): DocumentInfo | null {
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return { kind: 'jpeg', ...jpegSize(buffer) };
  }
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'png', ...pngSize(buffer) };
  }
  if (buffer.subarray(0, 1024).includes('%PDF-')) {
    // O dicionário /Encrypt no trailer marca um PDF com palavra-passe
    return { kind: 'pdf', encrypted: buffer.includes('/Encrypt') };
  }
  return null;
}

const invalid = (code: string, message: string) =>
  new BadRequestException(errorBody(code, message));

/**
 * Recusa (400, com uma mensagem para o vendedor) um ficheiro que o Stripe não
 * ia aceitar. Devolve o que se sabe do ficheiro (para o registo de auditoria).
 */
export function assertValidDocument(
  file: Pick<Express.Multer.File, 'buffer' | 'size'>,
  side: string,
): DocumentInfo {
  const info = inspectDocument(file.buffer);
  if (!info) {
    throw invalid(
      'invalid_document_file',
      `A ${side} não é uma foto (JPG ou PNG) nem um PDF. Envie outro ficheiro.`,
    );
  }
  if (file.size < MIN_BYTES) {
    throw invalid(
      'document_unreadable',
      `A ${side} está vazia ou danificada. Tire outra foto.`,
    );
  }
  if (info.encrypted) {
    throw invalid(
      'document_encrypted',
      `O PDF da ${side} tem palavra-passe. Envie-o sem palavra-passe ou tire uma foto.`,
    );
  }
  const { width, height } = info;
  if (width && height) {
    if (Math.max(width, height) > MAX_SIDE_PX) {
      throw invalid(
        'document_too_large',
        `A foto da ${side} é demasiado grande (máximo 8000 píxeis de lado). Reduza-a ou tire outra.`,
      );
    }
    if (Math.min(width, height) < MIN_SIDE_PX) {
      throw invalid(
        'document_low_resolution',
        `A foto da ${side} tem pouca resolução e não se vai ler. Tire outra mais perto, com boa luz.`,
      );
    }
  }
  return info;
}
