import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { apiError } from '../common/api-messages.js';
import { REFERENCE_MAX_BYTES } from './project-files.service.js';
const Base = FileFieldsInterceptor([{ name: 'files', maxCount: 10 }], {
  limits: {
    fileSize: REFERENCE_MAX_BYTES,
    files: 10,
    fields: 20,
    fieldSize: 32768,
    parts: 30,
  },
});
@Injectable()
export class ProjectFilesUpload extends Base {
  async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch {
      throw apiError(400, 'PROJECT_FILES_INVALID');
    }
  }
}
