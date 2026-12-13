import {
  HttpException,
  Injectable,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { apiError, fieldError } from '../common/api-messages.js';
import { IMAGE_MAX_BYTES } from '../storage/s3.constants.js';
function upload(field: 'photo' | 'images' | 'logo', max: number) {
  const Base = FileFieldsInterceptor([{ name: field, maxCount: max }], {
    limits: {
      fileSize: IMAGE_MAX_BYTES,
      files: max,
      fields: 16,
      fieldSize: 16 * 1024,
      parts: max + 16,
    },
  });
  @Injectable()
  class ProfileUploadInterceptor extends Base {
    async intercept(context: ExecutionContext, next: CallHandler) {
      try {
        return await super.intercept(context, next);
      } catch (error) {
        const tooMany =
          field === 'images' &&
          error instanceof HttpException &&
          /too many|unexpected field/i.test(String(error.message));
        throw apiError(400, 'VALIDATION_FAILED', {
          errors: [
            fieldError(
              field,
              tooMany
                ? 'PORTFOLIO_IMAGES_LIMIT'
                : field !== 'images'
                  ? 'PROFILE_PHOTO_INVALID'
                  : 'PORTFOLIO_IMAGES_INVALID',
            ),
          ],
        });
      }
    }
  }
  return ProfileUploadInterceptor;
}
export const ProfilePhotoUpload = upload('photo', 1);
export const PortfolioImagesUpload = upload('images', 5);
export const TeamLogoUpload = upload('logo', 1);
