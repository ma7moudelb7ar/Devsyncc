import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { apiError } from '../../common/api-messages.js';
import { MailService } from '../../mail/mail.service.js';
import { UserStatus } from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import {
  RateLimitService,
  type EmailTicket,
} from '../security/rate-limit.service.js';
import { accountMessages } from './account.messages.js';
import type { ResendVerificationInput } from './account.schema.js';

@Injectable()
export class ResendVerificationService {
  private readonly logger = new Logger(ResendVerificationService.name);

  constructor(
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async resend(input: ResendVerificationInput) {
    let email = input.email;
    if (!email && input.verificationToken) {
      const identity = await this.users.findPendingByVerificationTokenHash(
        createHash('sha256').update(input.verificationToken).digest('hex'),
      );
      if (!identity) throw apiError(400, 'VERIFICATION_LINK_INVALID');
      email = identity.email;
    }
    if (!email) throw apiError(400, 'EMAIL_REQUIRED');
    const ticket = await this.limits.reserveEmail('resend-verification', email);
    let started = false;
    try {
      await this.mail.enqueue('verification', async () => {
        started = true;
        await this.deliverVerificationEmail(email!, ticket);
      });
    } catch (error) {
      if (!started) {
        await this.limits.rollbackEmail(ticket);
        throw apiError(503, 'VERIFICATION_RESEND_DELIVERY_FAILED');
      }
      throw error;
    }
    return {
      code: 'VERIFICATION_RESEND_ACCEPTED',
      message: accountMessages.VERIFICATION_RESEND_ACCEPTED,
    };
  }

  private async deliverVerificationEmail(email: string, ticket: EmailTicket) {
    try {
      const identity = await this.users.findIdentityByEmail(email);
      if (
        identity?.status === UserStatus.PendingVerification &&
        identity.provider === 'password'
      ) {
        const token = randomBytes(32).toString('hex');
        const url = new URL(
          '/auth/verify-email',
          this.config.getOrThrow<string>('APP_URL'),
        );
        url.searchParams.set('token', token);
        try {
          await this.mail.sendVerificationEmail(identity.email, url.toString());
        } catch {
          throw apiError(503, 'VERIFICATION_RESEND_DELIVERY_FAILED');
        }
        // Promote only after SMTP accepts the new email. A failed send leaves
        // the previous token untouched, as required by US-02 AC11.
        await this.users.replaceVerificationToken(
          identity.id,
          createHash('sha256').update(token).digest('hex'),
          new Date(Date.now() + 24 * 60 * 60 * 1000),
        );
      }
      // Unknown and already-active emails consume the same limits and return
      // the same neutral response as pending accounts.
      await this.limits.commitEmail(ticket);
    } catch (error: unknown) {
      await this.limits.rollbackEmail(ticket).catch(() => {
        this.logger.error(
          'Could not release verification email request reservation.',
        );
      });
      throw error;
    }
  }
}
