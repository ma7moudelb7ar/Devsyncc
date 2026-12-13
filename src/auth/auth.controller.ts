import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { apiError, fieldError, messages } from '../common/api-messages.js';
import { AuthService } from './auth.service.js';
import {
  registerSchema,
  verificationTokenSchema,
  type RegisterInput,
} from './register.schema.js';

@ApiTags('Registration')
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('register')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Register a password account',
    description:
      'Creates a Pending Verification account with exactly one role (Developer or Client) and queues a single-use email link valid for 24 hours. Returns before Gmail responds; SMTP failures are logged in the background and the pending account remains available for resend. Email is trimmed and lowercased. Passwords require at least 8 characters, uppercase, lowercase and a number, with a maximum of 72 UTF-8 bytes; confirmation must match. No session tokens are issued until verification and login. The initial queued email starts the 60-second resend cooldown. Responses are not cached.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/RegisterRequest' } })
  @ApiResponse({
    status: 201,
    description:
      'Account created and verification email accepted for background delivery; this does not confirm SMTP or inbox delivery.',
    schema: { $ref: '#/components/schemas/RegistrationResponse' },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED with localized errors for each invalid field.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'VALIDATION_FAILED', {
          errors: [fieldError('confirmPassword', 'PASSWORDS_DO_NOT_MATCH')],
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 409,
    description:
      'EMAIL_ALREADY_REGISTERED, including case-insensitive duplicates.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(409, 'EMAIL_ALREADY_REGISTERED', {
          errors: [fieldError('email', 'EMAIL_ALREADY_REGISTERED')],
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 503,
    description:
      'VERIFICATION_EMAIL_FAILED if background dispatch cannot accept the request. The pending account is retained; request another link rather than registering again. Later SMTP failures do not change the HTTP response.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(503, 'VERIFICATION_EMAIL_FAILED', {
          accountStatus: 'Pending Verification',
          nextAction: 'resend-verification',
        }).getResponse(),
      },
    },
  })
  register(@Body({ schema: registerSchema }) input: RegisterInput) {
    return this.auth.register(input);
  }

  @Get('verify-email')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    summary: 'Verify an email address',
    description:
      'Backend destination of the emailed verification link. Activates the account and consumes the token once; valid for 24 hours. Used, unknown or superseded links are invalid. Does not sign the user in. Responses use Cache-Control: no-store and Referrer-Policy: no-referrer.',
  })
  @ApiQuery({
    name: 'token',
    required: true,
    description:
      'Opaque token copied from the verification email; 64 lowercase hexadecimal characters.',
    schema: {
      type: 'string',
      pattern: '^[a-f0-9]{64}$',
      minLength: 64,
      maxLength: 64,
    },
    example: 'a'.repeat(64),
  })
  @ApiResponse({
    status: 200,
    description: 'EMAIL_VERIFIED. Continue to login.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/MessageResponse' },
        example: {
          code: 'EMAIL_VERIFIED',
          message: messages.EMAIL_VERIFIED,
          nextAction: 'login',
        },
      },
    },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
      'Referrer-Policy': { schema: { type: 'string', example: 'no-referrer' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VERIFICATION_LINK_INVALID: malformed, unknown, consumed or replaced token.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'VERIFICATION_LINK_INVALID').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 410,
    description:
      'VERIFICATION_LINK_EXPIRED. Request another verification email.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(410, 'VERIFICATION_LINK_EXPIRED', {
          nextAction: 'resend-verification',
        }).getResponse(),
      },
    },
  })
  verifyEmail(
    @Query('token', { schema: verificationTokenSchema }) token: string,
  ) {
    return this.auth.verifyEmail(token);
  }
}
