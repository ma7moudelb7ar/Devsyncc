import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { compare, hash } from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { apiError, fieldError } from '../../common/api-messages.js';
import { MailService } from '../../mail/mail.service.js';
import { UserStatus } from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import {
  RateLimitService,
  type EmailTicket,
} from '../security/rate-limit.service.js';
import type { AuthContext } from '../session/auth-context.js';
import { SessionService } from '../session/session.service.js';
import { passwordMessages } from './password.messages.js';
import type {
  ChangePasswordInput,
  ForgotPasswordInput,
  ResetPasswordInput,
} from './password.schemas.js';

const RESET_LIFETIME_MS = 60 * 60 * 1000;

@Injectable()
export class PasswordService {
  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async forgotPassword(input: ForgotPasswordInput) {
    const email = input.email.trim().toLowerCase();
    const ticket = await this.limits.reserveEmail('password-reset', email);
    let started = false;
    try {
      await this.mail.enqueue('password-recovery', async () => {
        started = true;
        await this.deliverRecoveryEmail(email, ticket);
      });
    } catch (error) {
      if (!started) {
        await this.limits.rollbackEmail(ticket);
        throw apiError(503, 'PASSWORD_EMAIL_FAILED');
      }
      throw error;
    }
    return {
      code: 'PASSWORD_RESET_REQUESTED',
      message: passwordMessages.PASSWORD_RESET_REQUESTED,
    };
  }

  private async deliverRecoveryEmail(email: string, ticket: EmailTicket) {
    try {
      const user = await this.users.findIdentityByEmail(email);
      if (
        user &&
        (user.status === UserStatus.Active ||
          user.status === UserStatus.PendingVerification)
      ) {
        if (user.passwordHash) {
          const token = randomBytes(32).toString('hex');
          const expiresAt = new Date(Date.now() + RESET_LIFETIME_MS);
          const url = new URL(
            '/reset-password',
            this.config.getOrThrow<string>('APP_URL'),
          );
          url.searchParams.set('token', token);
          try {
            await this.mail.sendPasswordResetEmail(email, url.toString());
          } catch {
            throw apiError(503, 'PASSWORD_EMAIL_FAILED');
          }
          // Keep the previous link if SMTP rejects this request. The expected
          // password also prevents an in-flight request replacing a token after
          // another request changed the account's password.
          await this.users.replaceResetToken(
            user.id,
            user.passwordHash,
            this.hashToken(token),
            expiresAt,
          );
        } else if (
          user.provider === 'google' &&
          user.status === UserStatus.Active
        ) {
          try {
            await this.mail.sendGoogleSignInReminder(email);
          } catch {
            throw apiError(503, 'PASSWORD_EMAIL_FAILED');
          }
        }
      }
      // Unknown and ineligible accounts use the same limits and response.
      await this.limits.commitEmail(ticket);
    } catch (error) {
      await this.limits.rollbackEmail(ticket);
      throw error;
    }
  }

  async inspectResetLink(token: string) {
    const tokenHash = this.validateAndHashToken(token);
    const user = await this.users.findByResetToken(tokenHash, new Date());
    if (!user) throw this.invalidResetLink();
    return {
      code: 'PASSWORD_RESET_LINK_VALID',
      message: passwordMessages.PASSWORD_RESET_LINK_VALID,
      nextAction: 'reset-password',
    };
  }

  async resetPassword(input: ResetPasswordInput) {
    const tokenHash = this.validateAndHashToken(input.token);
    if (!(await this.users.findByResetToken(tokenHash, new Date()))) {
      throw this.invalidResetLink();
    }
    const passwordHash = await hash(
      input.newPassword,
      this.config.getOrThrow<number>('SALT_ROUND'),
    );
    // Use a fresh timestamp after bcrypt so crossing the expiry boundary while
    // hashing cannot turn an expired token into a successful reset.
    const user = await this.users.consumeResetToken(
      tokenHash,
      new Date(),
      passwordHash,
    );
    if (!user) throw this.invalidResetLink();
    await this.sessions.revokeAllForUser(user.id);
    await this.limits.clearFailures('login', user.email);
    const notificationQueued = await this.notifyPasswordChanged(user.email);

    return {
      code: 'PASSWORD_RESET_SUCCESS',
      message: passwordMessages.PASSWORD_RESET_SUCCESS,
      nextAction: 'login',
      notificationQueued,
    };
  }

  async changePassword(context: AuthContext, input: ChangePasswordInput) {
    const user = await this.users.findIdentityById(context.user.id);
    if (
      !user ||
      (user.status !== UserStatus.Active &&
        user.status !== UserStatus.Suspended)
    ) {
      throw this.sessionExpired();
    }
    if (!user.passwordHash) {
      throw apiError(400, 'PASSWORD_ACCOUNT_REQUIRED');
    }
    await this.limits.assertNotBlocked('change-password', user.id);
    if (!(await compare(input.currentPassword, user.passwordHash))) {
      await this.limits.recordFailure('change-password', user.id);
      throw apiError(400, 'CURRENT_PASSWORD_INCORRECT', {
        errors: [fieldError('currentPassword', 'CURRENT_PASSWORD_INCORRECT')],
      });
    }
    if (input.currentPassword === input.newPassword) {
      throw apiError(400, 'PASSWORD_SAME_AS_CURRENT', {
        errors: [fieldError('newPassword', 'PASSWORD_SAME_AS_CURRENT')],
      });
    }
    const newHash = await hash(
      input.newPassword,
      this.config.getOrThrow<number>('SALT_ROUND'),
    );
    if (
      !(await this.users.changePasswordIfCurrent(
        user.id,
        user.passwordHash,
        newHash,
      ))
    ) {
      throw this.sessionExpired();
    }
    await this.sessions.revokeAllForUser(user.id, context.sessionId);
    await this.limits.clearFailures('change-password', user.id);
    const notificationQueued = await this.notifyPasswordChanged(user.email);
    return {
      code: 'PASSWORD_CHANGED',
      message: passwordMessages.PASSWORD_CHANGED,
      notificationQueued,
    };
  }

  private async notifyPasswordChanged(email: string): Promise<boolean> {
    try {
      await this.mail.enqueue('password-changed', () =>
        this.mail.sendPasswordChangedEmail(email),
      );
      return true;
    } catch {
      // Security changes remain committed even if the notification is unavailable.
      return false;
    }
  }

  private validateAndHashToken(token: string): string {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
      throw this.invalidResetLink();
    }
    return this.hashToken(token);
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private invalidResetLink() {
    return apiError(400, 'PASSWORD_RESET_LINK_INVALID', {
      nextAction: 'forgot-password',
    });
  }

  private sessionExpired() {
    return apiError(401, 'PASSWORD_SESSION_EXPIRED', { nextAction: 'login' });
  }
}
