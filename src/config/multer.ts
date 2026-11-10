import { BadRequestException } from '@nestjs/common';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import multer from 'multer';

import { errorBody } from '../common/http-error';

// Documento de identificação do vendedor: vai direto para o Stripe (limites dele)
const identityDocumentMimes = ['image/jpeg', 'image/png', 'application/pdf'];

export const identityDocumentMulterConfig: MulterOptions = {
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (identityDocumentMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new BadRequestException(
          errorBody(
            'invalid_document_file',
            'Envie uma foto (JPG ou PNG) ou um PDF do documento.',
          ),
        ),
        false,
      );
    }
  },
};

const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png'];

export const multerConfig: MulterOptions = {
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 4 * 1024 * 1024,
  },

  fileFilter: (_req, file, cb) => {
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new Error('Formato de arquivo inválido. Use apenas JPG, JPEG ou PNG.'),
        false,
      );
    }
  },
};
