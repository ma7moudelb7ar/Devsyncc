import { StandardSchemaValidationPipe } from '@nestjs/common';
import {
  apiError,
  fieldError,
  messages,
  type MessageCode,
} from './api-messages.js';

export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) => {
      const errors = issues.map((issue) => {
        const code: MessageCode = Object.hasOwn(messages, issue.message)
          ? (issue.message as MessageCode)
          : 'INVALID_REQUEST';
        const path =
          issue.path
            ?.map((segment) =>
              String(typeof segment === 'object' ? segment.key : segment),
            )
            .join('.') ?? '';
        return fieldError(path, code);
      });
      if (errors.some((error) => error.code === 'VERIFICATION_LINK_INVALID')) {
        return apiError(400, 'VERIFICATION_LINK_INVALID');
      }
      if (
        errors.some((error) => error.code === 'PASSWORD_RESET_LINK_INVALID')
      ) {
        return apiError(400, 'PASSWORD_RESET_LINK_INVALID', {
          nextAction: 'forgot-password',
        });
      }
      return apiError(400, 'VALIDATION_FAILED', { errors });
    },
  });
}
