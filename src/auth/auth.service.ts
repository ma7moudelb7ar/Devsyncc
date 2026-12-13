import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { hash } from 'bcrypt';
import { apiError, fieldError, messages } from '../common/api-messages.js';
import { MailService } from '../mail/mail.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UserStatus, type PublicUser } from '../users/user.schema.js';
import type { RegisterInput } from './register.schema.js';
import { RateLimitService } from './security/rate-limit.service.js';

const VERIFICATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {}

  async register(input: RegisterInput) {
    if (await this.users.existsByEmail(input.email)) {
      throw this.emailConflict();
    }

    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const passwordHash = await hash(
      input.password,
      this.config.getOrThrow<number>('SALT_ROUND'),
    );
    const now = new Date();
    let user: PublicUser;
    try {
      user = await this.users.createPending({
        fullName: input.fullName,
        email: input.email,
        passwordHash,
        role: input.role,
        termsAcceptedAt: now,
        verificationTokenHash: tokenHash,
        verificationExpiresAt: new Date(
          now.getTime() + VERIFICATION_LIFETIME_MS,
        ),
      });
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ) {
        throw this.emailConflict();
      }
      throw error;
    }

    const verificationUrl = new URL(
      '/auth/verify-email',
      this.config.getOrThrow<string>('APP_URL'),
    );
    verificationUrl.searchParams.set('token', token);
    try {
      // Start the cooldown before handing off, so an immediate resend cannot
      // race the first email while its HTTP request has already completed.
      await this.limits.markVerificationEmailSent(user.email);
      await this.mail.enqueue('verification', async () => {
        await this.mail.sendVerificationEmail(
          user.email,
          verificationUrl.toString(),
        );
      });
    } catch {
      // Do not log SMTP errors: they can include credentials, email addresses or URLs.
      this.logger.warn(
        'Verification email dispatch failed; account remains pending.',
      );
      throw apiError(503, 'VERIFICATION_EMAIL_FAILED', {
        accountStatus: UserStatus.PendingVerification,
        nextAction: 'resend-verification',
      });
    }

    return {
      code: 'REGISTRATION_SUCCESS',
      message: messages.REGISTRATION_SUCCESS,
      user,
      nextAction: 'verify-email',
    };
  }

  async verifyEmail(token: string) {
    const now = new Date();
    const tokenHash = this.hashToken(token);
    if (await this.users.activateByVerificationToken(tokenHash, now)) {
      return {
        code: 'EMAIL_VERIFIED',
        message: messages.EMAIL_VERIFIED,
        nextAction: 'login',
      };
    }
    if (await this.users.isVerificationExpired(tokenHash, now)) {
      throw apiError(410, 'VERIFICATION_LINK_EXPIRED', {
        nextAction: 'resend-verification',
      });
    }
    throw apiError(400, 'VERIFICATION_LINK_INVALID');
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private emailConflict() {
    return apiError(409, 'EMAIL_ALREADY_REGISTERED', {
      errors: [fieldError('email', 'EMAIL_ALREADY_REGISTERED')],
    });
  }
}
