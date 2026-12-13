import { Injectable } from '@nestjs/common';
import { detectContentType } from '@nestjs/storage';
import sharp from 'sharp';
import {
  apiError,
  fieldError,
  type MessageCode,
} from '../common/api-messages.js';
import { IMAGE_MAX_BYTES } from '../storage/s3.constants.js';
import type { ImageFile } from '../storage/s3.service.js';
@Injectable()
export class ProfileMediaService {
  async prepare(
    files: readonly ImageFile[],
    field: string,
    code: MessageCode,
  ): Promise<ImageFile[]> {
    const prepared: ImageFile[] = [];
    for (const [index, file] of files.entries()) {
      try {
        const detected = detectContentType(file.buffer);
        if (
          !file.buffer.length ||
          file.buffer.length > IMAGE_MAX_BYTES ||
          !['image/jpeg', 'image/png', 'image/webp'].includes(detected ?? '') ||
          (file.mimetype && file.mimetype !== detected)
        )
          throw new Error();
        const pipeline = sharp(file.buffer, {
          failOn: 'warning',
          limitInputPixels: 40_000_000,
          animated: true,
        });
        const metadata = await pipeline.metadata();
        if ((metadata.pages ?? 1) !== 1) throw new Error();
        // Decode/re-encode to discard appended data and strip image metadata.
        const buffer = await pipeline.rotate().webp({ quality: 85 }).toBuffer();
        if (buffer.length > IMAGE_MAX_BYTES) throw new Error();
        prepared.push({ buffer, mimetype: 'image/webp' });
      } catch {
        throw apiError(400, 'VALIDATION_FAILED', {
          errors: [
            fieldError(field === 'images' ? `images.${index}` : field, code),
          ],
        });
      }
    }
    return prepared;
  }
}
