import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { apiError, fieldError, messages } from '../../common/api-messages.js';
import { AuthGuard } from '../session/auth.guard.js';
import type { AuthContext } from '../session/auth-context.js';
import { AccountDeletionService } from './account-deletion.service.js';
import {
  deleteAccountSchema,
  resendVerificationSchema,
  type DeleteAccountInput,
  type ResendVerificationInput,
} from './account.schema.js';
import { ResendVerificationService } from './resend-verification.service.js';

type AuthenticatedRequest = Request & { auth: AuthContext };

@ApiTags('Account')
@Controller('auth')
export class AccountController {
  constructor(
    @Inject(ResendVerificationService)
    private readonly resend: ResendVerificationService,
    @Inject(AccountDeletionService)
    private readonly deletion: AccountDeletionService,
  ) {}

  @Post('resend-verification')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Resend an email verification link',
    description:
      'Accepts background delivery and returns before Gmail responds. Send an email address or the current verificationToken, including one from an expired link. The email takes precedence if both are provided. Used, replaced or unknown tokens are rejected. Pending password accounts receive a new single-use 24-hour link; unknown and already-active email addresses receive the same neutral response. The 60-second cooldown starts with the first queued registration email; at most five resends are accepted per rolling hour for each normalized email. Unknown and active addresses use the same limits. If SMTP delivery fails, the prior verification link is retained and the request does not consume the quota. Responses are not cached.',
  })
  @ApiBody({
    schema: { $ref: '#/components/schemas/ResendVerificationRequest' },
    examples: {
      byEmail: {
        summary: 'Resend by email',
        value: { email: 'developer@example.com' },
      },
      byCurrentLink: {
        summary: 'Resend from the current link',
        value: { verificationToken: 'a'.repeat(64) },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description:
      'VERIFICATION_RESEND_ACCEPTED. Does not reveal whether the email is registered or already verified.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/MessageResponse' },
        example: {
          code: 'VERIFICATION_RESEND_ACCEPTED',
          message: messages.VERIFICATION_RESEND_ACCEPTED,
        },
      },
    },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED for missing/invalid email input, or VERIFICATION_LINK_INVALID for malformed, used, replaced or unknown link tokens.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          missingInput: {
            value: apiError(400, 'VALIDATION_FAILED', {
              errors: [fieldError('email', 'EMAIL_REQUIRED')],
            }).getResponse(),
          },
          invalidLink: {
            value: apiError(400, 'VERIFICATION_LINK_INVALID').getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 429,
    description:
      'EMAIL_COOLDOWN or TOO_MANY_ATTEMPTS, with the remaining wait in retryAfterSeconds.',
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
      'VERIFICATION_RESEND_DELIVERY_FAILED if background dispatch cannot accept the request. Later SMTP failure preserves the previous link, releases its reservation and is logged without altering the HTTP response.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          deliveryFailed: {
            value: apiError(
              503,
              'VERIFICATION_RESEND_DELIVERY_FAILED',
            ).getResponse(),
          },
        },
      },
    },
  })
  resendVerification(
    @Body({ schema: resendVerificationSchema }) input: ResendVerificationInput,
  ) {
    return this.resend.resend(input);
  }

  @Get('delete-account/eligibility')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Check account deletion requirements',
    description:
      'Checks whether the signed-in account can be permanently deleted and reports required password/Google and MFA confirmation. Admin, suspended and inactive accounts are blocked. Current checks cover identity status and account type. Team/project blockers and related domain-data cleanup depend on those domain integrations being added. Responses are not cached.',
  })
  @ApiResponse({
    status: 200,
    description:
      'ACCOUNT_DELETION_ALLOWED, with a warning and the required identity confirmation methods.',
    schema: { $ref: '#/components/schemas/DeletionEligibilityResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      'SESSION_INVALID for a missing, expired, revoked or invalid access token.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(401, 'SESSION_INVALID').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 403,
    description:
      'DELETE_ACCOUNT_UNSUPPORTED (Admin), DELETE_BLOCKED_SUSPENDED or DELETE_ACCOUNT_INACTIVE. Future domain integrations may add team/project blockers.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          adminAccount: {
            value: apiError(403, 'DELETE_ACCOUNT_UNSUPPORTED').getResponse(),
          },
          suspendedAccount: {
            value: apiError(403, 'DELETE_BLOCKED_SUSPENDED').getResponse(),
          },
          inactiveAccount: {
            value: apiError(403, 'DELETE_ACCOUNT_INACTIVE').getResponse(),
          },
        },
      },
    },
  })
  eligibility(@Req() request: AuthenticatedRequest) {
    return this.deletion.eligibility(request.auth.user);
  }

  @Delete('account')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Permanently delete the signed-in account',
    description:
      'Permanently removes the account after confirmDeletion=true and identity confirmation. Password accounts require currentPassword; Google-only accounts require a matching Google ID token issued within the last five minutes. MFA-enabled accounts also require a TOTP code or a recovery code. The account must remain eligible throughout the action. Revokes all sessions and permits email reuse. Confirmation-email failure does not restore the deleted account; confirmationEmailQueued reports background dispatch acceptance. Team/project blockers and related data cleanup apply when those domain integrations are added. This action has no recovery period. Responses are not cached.',
  })
  @ApiBody({
    schema: { $ref: '#/components/schemas/DeleteAccountRequest' },
    examples: {
      passwordAccount: {
        summary: 'Password account',
        value: { currentPassword: 'ExamplePass123!', confirmDeletion: true },
      },
      googleAccount: {
        summary: 'Google-only account; use a fresh real ID token',
        value: {
          googleIdToken: 'replace-with-fresh-google-id-token',
          confirmDeletion: true,
        },
      },
      passwordWithMfa: {
        summary: 'Password account with MFA enabled',
        value: {
          currentPassword: 'ExamplePass123!',
          code: '123456',
          confirmDeletion: true,
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'ACCOUNT_DELETED. Clear local session data and navigate home.',
    schema: { $ref: '#/components/schemas/AccountDeletedResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED for invalid fields or missing confirmation; DELETE_CURRENT_PASSWORD_REQUIRED/INCORRECT for password proof; DELETE_GOOGLE_CONFIRMATION_REQUIRED, DELETE_GOOGLE_ACCOUNT_MISMATCH or DELETE_GOOGLE_REAUTH_REQUIRED for Google proof; MFA_CODE_REQUIRED, MFA_CODE_INVALID or MFA_RECOVERY_INVALID for MFA proof.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          missingConfirmation: {
            value: apiError(400, 'VALIDATION_FAILED', {
              errors: [
                fieldError('confirmDeletion', 'DELETE_CONFIRMATION_REQUIRED'),
              ],
            }).getResponse(),
          },
          incorrectPassword: {
            value: apiError(400, 'DELETE_CURRENT_PASSWORD_INCORRECT', {
              errors: [
                fieldError(
                  'currentPassword',
                  'DELETE_CURRENT_PASSWORD_INCORRECT',
                ),
              ],
            }).getResponse(),
          },
          freshGoogleProofRequired: {
            value: apiError(400, 'DELETE_GOOGLE_REAUTH_REQUIRED').getResponse(),
          },
          mfaRequired: {
            value: apiError(400, 'MFA_CODE_REQUIRED').getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      'SESSION_INVALID for missing/invalid authentication or an account removed during confirmation.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(401, 'SESSION_INVALID').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 403,
    description:
      'DELETE_ACCOUNT_UNSUPPORTED (Admin), DELETE_BLOCKED_SUSPENDED or DELETE_ACCOUNT_INACTIVE. Future domain integrations may add team/project blockers.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(403, 'DELETE_BLOCKED_SUSPENDED').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 409,
    description:
      'DELETE_ACCOUNT_CHANGED. Sign in again because the account changed during confirmation.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(409, 'DELETE_ACCOUNT_CHANGED').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 429,
    description:
      'TOO_MANY_ATTEMPTS for incorrect password confirmation, or MFA_LOCKED for wrong MFA codes. retryAfterSeconds reports the remaining lock time.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          passwordLocked: {
            value: apiError(429, 'TOO_MANY_ATTEMPTS', {
              retryAfterSeconds: 900,
            }).getResponse(),
          },
          mfaLocked: {
            value: apiError(429, 'MFA_LOCKED', {
              retryAfterSeconds: 900,
            }).getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 503,
    description:
      'MFA_UNAVAILABLE when an MFA-enabled account has no usable authenticator enrollment.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(503, 'MFA_UNAVAILABLE').getResponse(),
      },
    },
  })
  deleteAccount(
    @Req() request: AuthenticatedRequest,
    @Body({ schema: deleteAccountSchema }) input: DeleteAccountInput,
  ) {
    return this.deletion.deleteAccount(request.auth.user, input);
  }
}
