import type { ReferenceObject, SchemaObject } from '@nestjs/swagger';
import { messages } from './api-messages.js';
import { UserStatus } from '../users/user.schema.js';

export const schemaRef = (name: string): ReferenceObject => ({
  $ref: `#/components/schemas/${name}`,
});

export const commonApiSchemas: Record<string, SchemaObject> = {
  BilingualMessage: {
    type: 'object',
    required: ['en', 'ar'],
    properties: { en: { type: 'string' }, ar: { type: 'string' } },
    example: messages.LOGIN_SUCCESS,
  },
  FieldError: {
    type: 'object',
    required: ['field', 'code', 'message'],
    properties: {
      field: { type: 'string', example: 'email' },
      code: { type: 'string', example: 'EMAIL_INVALID' },
      message: schemaRef('BilingualMessage'),
    },
    example: {
      field: 'email',
      code: 'EMAIL_INVALID',
      message: messages.EMAIL_INVALID,
    },
  },
  ApiError: {
    type: 'object',
    required: ['statusCode', 'code', 'message'],
    description:
      'Application errors use stable codes and English/Arabic messages. Optional details depend on the operation and error code.',
    properties: {
      statusCode: { type: 'integer', minimum: 400, maximum: 599, example: 400 },
      code: { type: 'string', example: 'VALIDATION_FAILED' },
      message: schemaRef('BilingualMessage'),
      errors: {
        type: 'array',
        items: schemaRef('FieldError'),
        description: 'Field-specific validation errors, when available.',
      },
      nextAction: { type: 'string', example: 'login' },
      retryAfterSeconds: {
        type: 'integer',
        minimum: 0,
        description:
          'Wait this many seconds before retrying a rate-limited operation.',
        example: 60,
      },
      email: {
        type: 'string',
        format: 'email',
        description:
          'Returned by EMAIL_NOT_VERIFIED to support resending verification.',
      },
      accountStatus: {
        type: 'string',
        enum: Object.values(UserStatus),
        description:
          'A failed registration email leaves the account Pending Verification.',
      },
    },
    example: {
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: messages.VALIDATION_FAILED,
      errors: [
        {
          field: 'email',
          code: 'EMAIL_INVALID',
          message: messages.EMAIL_INVALID,
        },
      ],
    },
  },
};
