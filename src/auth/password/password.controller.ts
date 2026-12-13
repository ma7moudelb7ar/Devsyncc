import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { apiError, fieldError, messages } from '../../common/api-messages.js';
import { AuthGuard } from '../session/auth.guard.js';
import type { AuthContext } from '../session/auth-context.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  passwordResetTokenSchema,
  resetPasswordSchema,
  type ChangePasswordInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
} from './password.schemas.js';
import { PasswordService } from './password.service.js';

@ApiTags('Passwords')
@Controller('auth')
export class PasswordController {
  constructor(
    @Inject(PasswordService) private readonly passwords: PasswordService,
  ) {}

  @Post('forgot-password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Request password recovery',
    description:
      'Accepts background recovery processing and returns before Gmail responds, with the same neutral response for every valid email. Active or pending password accounts receive a single-use reset link valid for one hour. Eligible Google-only accounts receive a Google-sign-in reminder. Unknown, deleted or suspended accounts receive no email. Limits apply per normalized email: a 60-second cooldown and five accepted requests per rolling hour; concurrent requests are blocked while delivery is pending. A delivery failure is logged in the background, preserves the previous reset link and does not consume the quota. Responses are not cached.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/ForgotPasswordRequest' } })
  @ApiResponse({
    status: 200,
    description:
      'PASSWORD_RESET_REQUESTED. Does not reveal whether an account exists.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/MessageResponse' },
        example: {
          code: 'PASSWORD_RESET_REQUESTED',
          message: messages.PASSWORD_RESET_REQUESTED,
        },
      },
    },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_FAILED for a missing or invalid email.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'VALIDATION_FAILED', {
          errors: [fieldError('email', 'EMAIL_INVALID')],
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 429,
    description:
      'EMAIL_COOLDOWN or TOO_MANY_ATTEMPTS. retryAfterSeconds specifies the remaining wait.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(429, 'TOO_MANY_ATTEMPTS', {
          retryAfterSeconds: 3600,
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 503,
    description:
      'PASSWORD_EMAIL_FAILED if background dispatch cannot accept the request. SMTP failures after acceptance are logged and do not alter the HTTP response.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          deliveryFailed: {
            value: apiError(503, 'PASSWORD_EMAIL_FAILED').getResponse(),
          },
        },
      },
    },
  })
  forgotPassword(
    @Body({ schema: forgotPasswordSchema }) input: ForgotPasswordInput,
  ) {
    return this.passwords.forgotPassword(input);
  }

  @Get('reset-password')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    summary: 'Inspect a password reset link',
    description:
      'JSON inspection used by the web form. The emailed link opens /reset-password?token=... on APP_URL, where users enter their new password without copying the token. Checks the one-hour token without consuming it. Used, expired, replaced or ineligible-account links are invalid. Responses use Cache-Control: no-store and Referrer-Policy: no-referrer.',
  })
  @ApiQuery({
    name: 'token',
    required: true,
    description:
      'Opaque token from the reset email; 64 lowercase hexadecimal characters.',
    schema: {
      type: 'string',
      pattern: '^[a-f0-9]{64}$',
      minLength: 64,
      maxLength: 64,
    },
    example: 'b'.repeat(64),
  })
  @ApiResponse({
    status: 200,
    description:
      'PASSWORD_RESET_LINK_VALID. Submit the token and new password to POST /auth/reset-password.',
    schema: { $ref: '#/components/schemas/ResetLinkResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
      'Referrer-Policy': { schema: { type: 'string', example: 'no-referrer' } },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'PASSWORD_RESET_LINK_INVALID. Request a new reset email.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'PASSWORD_RESET_LINK_INVALID', {
          nextAction: 'forgot-password',
        }).getResponse(),
      },
    },
  })
  inspectResetLink(
    @Query('token', { schema: passwordResetTokenSchema }) token: string,
  ) {
    return this.passwords.inspectResetLink(token);
  }

  @Post('reset-password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    summary: 'Reset a forgotten password',
    description:
      'Consumes a valid one-hour reset token and sets a new password (at least 8 characters, uppercase, lowercase, number and at most 72 UTF-8 bytes). Confirmation must match. Revokes all sessions and clears login failures; a pending password account becomes verified. Log in again after success. Notification-email failure does not undo the password reset; notificationQueued reports background dispatch acceptance. Responses use Cache-Control: no-store and Referrer-Policy: no-referrer.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/ResetPasswordRequest' } })
  @ApiResponse({
    status: 200,
    description: 'PASSWORD_RESET_SUCCESS. All existing sessions are invalid.',
    schema: { $ref: '#/components/schemas/PasswordResetResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
      'Referrer-Policy': { schema: { type: 'string', example: 'no-referrer' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'PASSWORD_RESET_LINK_INVALID for invalid/expired/consumed links, or VALIDATION_FAILED for password field errors.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          invalidLink: {
            value: apiError(400, 'PASSWORD_RESET_LINK_INVALID', {
              nextAction: 'forgot-password',
            }).getResponse(),
          },
          invalidPassword: {
            value: apiError(400, 'VALIDATION_FAILED', {
              errors: [
                fieldError('confirmNewPassword', 'PASSWORDS_DO_NOT_MATCH'),
              ],
            }).getResponse(),
          },
        },
      },
    },
  })
  resetPassword(
    @Body({ schema: resetPasswordSchema }) input: ResetPasswordInput,
  ) {
    return this.passwords.resetPassword(input);
  }

  @Post('change-password')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Change the signed-in account password',
    description:
      'Requires a valid access token and the current password. The new password must differ from the current one and meet the registration password rules, including the 72 UTF-8 byte maximum. Keeps this device session, revokes sessions on other devices and invalidates reset links. Active and suspended password accounts can use this security action; Google-only accounts cannot. Five incorrect current-password attempts trigger a 15-minute lock for this action. Notification failure does not undo the change. Responses are not cached.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/ChangePasswordRequest' } })
  @ApiResponse({
    status: 200,
    description: 'PASSWORD_CHANGED. The current session remains valid.',
    schema: { $ref: '#/components/schemas/PasswordChangedResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED, CURRENT_PASSWORD_INCORRECT, PASSWORD_SAME_AS_CURRENT or PASSWORD_ACCOUNT_REQUIRED.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          incorrectPassword: {
            value: apiError(400, 'CURRENT_PASSWORD_INCORRECT', {
              errors: [
                fieldError('currentPassword', 'CURRENT_PASSWORD_INCORRECT'),
              ],
            }).getResponse(),
          },
          samePassword: {
            value: apiError(400, 'PASSWORD_SAME_AS_CURRENT', {
              errors: [fieldError('newPassword', 'PASSWORD_SAME_AS_CURRENT')],
            }).getResponse(),
          },
          googleOnlyAccount: {
            value: apiError(400, 'PASSWORD_ACCOUNT_REQUIRED').getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      'SESSION_INVALID for missing/invalid authentication, or PASSWORD_SESSION_EXPIRED when the account changes during this action.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          invalidSession: {
            value: apiError(401, 'SESSION_INVALID').getResponse(),
          },
          accountChanged: {
            value: apiError(401, 'PASSWORD_SESSION_EXPIRED', {
              nextAction: 'login',
            }).getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 429,
    description:
      'TOO_MANY_ATTEMPTS. Wait retryAfterSeconds before trying this action again.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(429, 'TOO_MANY_ATTEMPTS', {
          retryAfterSeconds: 900,
        }).getResponse(),
      },
    },
  })
  changePassword(
    @Req() request: Request & { auth: AuthContext },
    @Body({ schema: changePasswordSchema }) input: ChangePasswordInput,
  ) {
    return this.passwords.changePassword(request.auth, input);
  }
}
