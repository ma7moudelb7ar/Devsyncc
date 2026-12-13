import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { apiError, fieldError } from '../../common/api-messages.js';
import { GoogleAuthService } from './google-auth.service.js';
import {
  completeGoogleRegistrationSchema,
  googleLoginSchema,
  type CompleteGoogleRegistrationInput,
  type GoogleLoginInput,
} from './google.schemas.js';

@ApiTags('Google')
@Controller('auth/google')
export class GoogleAuthController {
  constructor(
    @Inject(GoogleAuthService) private readonly google: GoogleAuthService,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Sign in or start registration with Google',
    description:
      'Send a genuine Google ID token issued for the backend WEB_CLIENT_ID. Google signature, issuer, audience, expiry and verified email are checked. An OAuth access token is not accepted. New Google identities must choose one role and accept terms using complete-registration before a session is issued. An active password account with the same email must use password login; a pending password account can be converted after verified Google proof. MFA-enabled identities receive a five-minute challenge instead of access/refresh tokens. Responses are not cached.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/GoogleLoginRequest' } })
  @ApiResponse({
    status: 200,
    description:
      'LOGIN_SUCCESS, MFA_REQUIRED or GOOGLE_REGISTRATION_REQUIRED, depending on account state.',
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/TokenPairResponse' },
        { $ref: '#/components/schemas/MfaChallengeResponse' },
        { $ref: '#/components/schemas/GoogleRegistrationRequiredResponse' },
      ],
    },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED when idToken is missing, empty or too long.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'VALIDATION_FAILED', {
          errors: [fieldError('idToken', 'GOOGLE_ID_TOKEN_REQUIRED')],
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      'GOOGLE_SIGN_IN_FAILED for invalid Google proof; GOOGLE_EMAIL_UNVERIFIED if the token has no verified email. SESSION_INVALID or MFA_REQUIRED can occur if account security changes during sign-in.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        examples: {
          invalidToken: {
            value: apiError(401, 'GOOGLE_SIGN_IN_FAILED').getResponse(),
          },
          unverifiedEmail: {
            value: apiError(401, 'GOOGLE_EMAIL_UNVERIFIED').getResponse(),
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description:
      'Account eligibility changed during sign-in: EMAIL_NOT_VERIFIED or GOOGLE_REGISTRATION_REQUIRED.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 409,
    description:
      'GOOGLE_PASSWORD_ACCOUNT_EXISTS for an existing non-pending password account; GOOGLE_SIGN_IN_FAILED for an unresolved concurrent identity conflict.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(409, 'GOOGLE_PASSWORD_ACCOUNT_EXISTS').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 503,
    description:
      'GOOGLE_SIGN_IN_FAILED when Google sign-in is not configured on the server.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(503, 'GOOGLE_SIGN_IN_FAILED').getResponse(),
      },
    },
  })
  login(@Body({ schema: googleLoginSchema }) input: GoogleLoginInput) {
    return this.google.login(input.idToken);
  }

  @Post('complete-registration')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Complete a new Google account registration',
    description:
      'Use after GOOGLE_REGISTRATION_REQUIRED. Re-verifies the Google ID token and accepts the single role and terms once. Returns session tokens or a five-minute MFA challenge. Role selection cannot be repeated. Responses are not cached.',
  })
  @ApiBody({
    schema: { $ref: '#/components/schemas/GoogleRegistrationRequest' },
  })
  @ApiResponse({
    status: 200,
    description: 'Registration completed. LOGIN_SUCCESS or MFA_REQUIRED.',
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/TokenPairResponse' },
        { $ref: '#/components/schemas/MfaChallengeResponse' },
      ],
    },
    headers: {
      'Cache-Control': { schema: { type: 'string', example: 'no-store' } },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'VALIDATION_FAILED for invalid token, role or terms acceptance.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(400, 'VALIDATION_FAILED', {
          errors: [fieldError('acceptTerms', 'TERMS_NOT_ACCEPTED')],
        }).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      'GOOGLE_SIGN_IN_FAILED for invalid proof or an identity that did not start Google registration; GOOGLE_EMAIL_UNVERIFIED for an unverified Google email. Concurrent security changes can return SESSION_INVALID or MFA_REQUIRED.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(401, 'GOOGLE_SIGN_IN_FAILED').getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 403,
    description:
      'Account eligibility changed during sign-in: EMAIL_NOT_VERIFIED or GOOGLE_REGISTRATION_REQUIRED.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 409,
    description:
      'GOOGLE_REGISTRATION_ALREADY_COMPLETED, including concurrent completion requests.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(
          409,
          'GOOGLE_REGISTRATION_ALREADY_COMPLETED',
        ).getResponse(),
      },
    },
  })
  @ApiResponse({
    status: 503,
    description:
      'GOOGLE_SIGN_IN_FAILED when Google sign-in is not configured on the server.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ApiError' },
        example: apiError(503, 'GOOGLE_SIGN_IN_FAILED').getResponse(),
      },
    },
  })
  complete(
    @Body({ schema: completeGoogleRegistrationSchema })
    input: CompleteGoogleRegistrationInput,
  ) {
    return this.google.complete(input);
  }
}
