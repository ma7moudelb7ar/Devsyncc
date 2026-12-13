import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthContext } from './auth-context.js';
import { AuthGuard } from './auth.guard.js';
import {
  completeMfaSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
} from './login.schema.js';
import { LoginService } from './login.service.js';
import { SessionService } from './session.service.js';
@Controller('auth')
@ApiTags('Sessions')
export class SessionController {
  constructor(
    @Inject(LoginService) private readonly loginService: LoginService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}
  @Post('login')
  @ApiOperation({
    summary: 'Log in with email and password',
    description:
      'Requires a verified password account. Suspended users receive limited permissions. Enabled MFA returns a five-minute challenge instead of tokens. Five wrong passwords for the same normalized email within 15 minutes lock login for 15 minutes, including unknown emails.',
  })
  @ApiBody({
    schema: { $ref: '#/components/schemas/LoginRequest' },
    examples: {
      passwordLogin: {
        value: { email: 'sara@example.com', password: 'TestPass123!' },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description:
      'Session tokens, or a pending two-factor challenge with no tokens.',
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/TokenPairResponse' },
        { $ref: '#/components/schemas/MfaChallengeResponse' },
      ],
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Required fields or email format are invalid.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 401,
    description:
      'INVALID_CREDENTIALS: the same error for an unknown email and a wrong password.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 403,
    description:
      'EMAIL_NOT_VERIFIED; nextAction is resend-verification. Incomplete Google registrations must complete their role and terms.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 429,
    description:
      'TOO_MANY_ATTEMPTS; retryAfterSeconds gives the remaining lock time.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  login(@Body({ schema: loginSchema }) body: z.infer<typeof loginSchema>) {
    return this.loginService.login(body);
  }
  @Post('refresh')
  @ApiOperation({
    summary: 'Rotate a refresh token and issue a new access token',
    description:
      'Send the newest refreshToken in the JSON body. Every successful call returns a replacement refresh token; reuse revokes the session. Rotation does not extend the fixed seven-day session lifetime. No access Authorization header is required.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/RefreshRequest' } })
  @ApiResponse({
    status: 200,
    description: 'Replacement access and refresh tokens.',
    schema: { $ref: '#/components/schemas/RefreshResponse' },
  })
  @ApiResponse({
    status: 400,
    description: 'Missing or malformed refreshToken.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 401,
    description:
      'SESSION_INVALID: invalid, expired, revoked, or reused refresh token.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 403,
    description:
      'The account no longer meets the verified/complete registration requirements.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  refresh(
    @Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>,
  ) {
    return this.sessions.refresh(body.refreshToken);
  }
  @Post('logout')
  @ApiOperation({
    summary: 'Log out the current device',
    description:
      'Accepts a refresh token in the body or an optional access token in Authorization. Ends only that session and immediately invalidates its access token through the session check. An absent or expired session still returns success. The client must clear local session data even if the server is unreachable.',
  })
  @ApiBody({
    required: false,
    schema: { $ref: '#/components/schemas/LogoutRequest' },
  })
  @ApiHeader({
    name: 'Authorization',
    required: false,
    description:
      'Optional Bearer access token when a refresh token is not supplied.',
    schema: { type: 'string', example: 'Bearer <accessToken>' },
  })
  @ApiResponse({
    status: 200,
    description: 'Idempotent logout; clearDeviceData is true.',
    schema: { $ref: '#/components/schemas/LogoutResponse' },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid body or token field type.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  logout(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: logoutSchema }) body: z.infer<typeof logoutSchema>,
  ) {
    return this.sessions.logout(authorization, body.refreshToken);
  }
  @Post('two-factor/verify')
  @ApiOperation({
    summary: 'Complete a two-factor sign-in challenge',
    description:
      'Use the challengeToken returned by Login or Google sign-in, plus either a TOTP code or an unused recovery code. The challenge expires after five minutes and is consumed on success. Five wrong codes lock account sign-in for 15 minutes. Enrollment and recovery-code management are under /me/security/two-factor.',
  })
  @ApiBody({ schema: { $ref: '#/components/schemas/TwoFactorRequest' } })
  @ApiResponse({
    status: 200,
    description: 'Verified session and access/refresh tokens.',
    schema: { $ref: '#/components/schemas/TokenPairResponse' },
  })
  @ApiResponse({
    status: 400,
    description:
      'Required, wrong, expired, or already-used second-factor code.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 401,
    description: 'MFA_CHALLENGE_EXPIRED or invalidated sign-in challenge.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 429,
    description: 'MFA_LOCKED; retryAfterSeconds gives the remaining lock.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 503,
    description: 'MFA_UNAVAILABLE: enabled without a confirmed authenticator.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  completeMfa(
    @Req() req: Request,
    @Body({ schema: completeMfaSchema })
    body: z.infer<typeof completeMfaSchema>,
  ) {
    return this.sessions.completeMfa(body.challengeToken, body, {
      address: String(req.ip ?? 'Unavailable').slice(0, 100),
      device: String(req.headers['user-agent'] ?? 'Unavailable').slice(0, 300),
    });
  }
  @Get('me')
  @ApiOperation({
    summary: 'Get the authenticated user and dashboard destination',
    description:
      'Loads the current user and live session on every request. Returns only public account fields, password availability, and full/limited permissions. Suspended accounts include their suspension details.',
  })
  @ApiBearerAuth('access-token')
  @ApiResponse({
    status: 200,
    description: 'Current account information and nextAction.',
    schema: { $ref: '#/components/schemas/MeResponse' },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing, expired, revoked, or invalid access token/session.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @ApiResponse({
    status: 403,
    description: 'Verified and complete registration is required.',
    schema: { $ref: '#/components/schemas/ApiError' },
  })
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  me(@Req() request: Request & { auth: AuthContext }) {
    return this.sessions.me(request.auth);
  }
}
