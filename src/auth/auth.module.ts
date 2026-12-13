import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_PIPE } from '@nestjs/core';
import { createValidationPipe } from '../common/validation.pipe.js';
import { MailModule } from '../mail/mail.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionController } from './session/session.controller.js';
import { SessionService } from './session/session.service.js';
import { LoginService } from './session/login.service.js';
import { AuthGuard } from './session/auth.guard.js';
import { SessionEventsService } from './session/session-events.service.js';
import { RateLimitService } from './security/rate-limit.service.js';
import { TwoFactorService } from './security/two-factor.service.js';
import { GoogleAuthController } from './google/google-auth.controller.js';
import { GoogleAuthService } from './google/google-auth.service.js';
import { GoogleIdentityVerifier } from './google/google-identity.verifier.js';
import { PasswordController } from './password/password.controller.js';
import { PasswordResetPageController } from './password/password-reset-page.controller.js';
import { PasswordService } from './password/password.service.js';
import { AccountController } from './account/account.controller.js';
import { AccountDeletionService } from './account/account-deletion.service.js';
import { AccountDeletionPolicy } from './account/account-deletion.policy.js';
import { ResendVerificationService } from './account/resend-verification.service.js';

@Module({
  imports: [ConfigModule, MailModule, UsersModule],
  controllers: [
    AuthController,
    SessionController,
    GoogleAuthController,
    PasswordController,
    PasswordResetPageController,
    AccountController,
  ],
  providers: [
    AuthService,
    SessionService,
    LoginService,
    AuthGuard,
    SessionEventsService,
    RateLimitService,
    TwoFactorService,
    GoogleAuthService,
    GoogleIdentityVerifier,
    PasswordService,
    AccountDeletionService,
    AccountDeletionPolicy,
    ResendVerificationService,
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
  exports: [
    RateLimitService,
    GoogleIdentityVerifier,
    SessionService,
    AuthGuard,
    SessionEventsService,
    TwoFactorService,
    AccountDeletionPolicy,
  ],
  // Management is wired separately to avoid Auth/Governance circular imports.
})
export class AuthModule {}
