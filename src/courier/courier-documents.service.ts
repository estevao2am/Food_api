import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { UploadApiResponse } from 'cloudinary';
import multer from 'multer';
import { Readable } from 'node:stream';

import cloudinary from '../config/cloudinary ';

const ALLOWED_MIMES = ['image/jpeg', 'image/jpg', 'image/png'];

/** Fotografias de documentos: até 8 MB, JPG ou PNG. */
export const courierDocumentMulter: MulterOptions = {
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new BadRequestException(
          'Formato de ficheiro inválido. Usa JPG ou PNG.',
        ),
        false,
      );
    }
  },
};

const SIGNED_URL_TTL_S = 15 * 60;

/**
 * Guarda os documentos dos estafetas no Cloudinary como ficheiros **privados**:
 * não têm URL público, só URLs assinados e temporários para o back-office.
 */
@Injectable()
export class CourierDocumentsService {
  private readonly logger = new Logger(CourierDocumentsService.name);

  async upload(
    courierId: string,
    file: Express.Multer.File,
  ): Promise<{ public_id: string; format: string }> {
    if (!file) {
      throw new BadRequestException('Envia a fotografia no campo "file".');
    }

    try {
      const result = await new Promise<UploadApiResponse>((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: `courier_documents/${courierId}`,
            type: 'private',
            resource_type: 'image',
          },
          (error, response) => {
            if (error || !response) {
              reject(new Error(error?.message ?? 'Sem resposta do Cloudinary'));
            } else {
              resolve(response);
            }
          },
        );

        Readable.from(file.buffer).pipe(uploadStream);
      });

      return { public_id: result.public_id, format: result.format };
    } catch (error) {
      this.logger.error('Falha no upload do documento', error);
      throw new InternalServerErrorException(
        'Não foi possível guardar o documento. Tenta novamente.',
      );
    }
  }

  /** Apaga a versão anterior de um documento substituído (não bloqueia se falhar). */
  async remove(publicId: string): Promise<void> {
    try {
      await cloudinary.uploader.destroy(publicId, {
        type: 'private',
        resource_type: 'image',
      });
    } catch (error) {
      this.logger.warn(`Não foi possível apagar ${publicId}`, error);
    }
  }

  signedUrl(publicId: string, format: string): string {
    return cloudinary.utils.private_download_url(publicId, format, {
      resource_type: 'image',
      type: 'private',
      expires_at: Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_S,
    });
  }
}
