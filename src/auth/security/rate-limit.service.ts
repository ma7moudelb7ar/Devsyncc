import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { apiError } from '../../common/api-messages.js';
import { SecurityStateRepository } from './security-state.repository.js';

export interface EmailTicket {
  key: string;
  leaseId: string;
}

@Injectable()
export class RateLimitService {
  constructor(
    @Inject(SecurityStateRepository)
    private readonly records: SecurityStateRepository,
  ) {}

  private key(scope: string, identity: string) {
    return createHash('sha256').update(`${scope}:${identity}`).digest('hex');
  }

  async markVerificationEmailSent(email: string) {
    await this.records.seedEmailCooldown(
      this.key('resend-verification', email),
      Date.now(),
    );
  }

  async reserveEmail(scope: string, email: string): Promise<EmailTicket> {
    const ticket = { key: this.key(scope, email), leaseId: randomUUID() };
    const now = Date.now();
    const state = await this.records.acquire(ticket.key, ticket.leaseId, now);
    if (!state)
      throw apiError(429, 'TOO_MANY_ATTEMPTS', { retryAfterSeconds: 1 });
    if (state.nextAllowedAt > now) {
      await this.records.release(ticket.key, ticket.leaseId);
      const seconds = Math.ceil((state.nextAllowedAt - now) / 1000);
      throw apiError(429, 'EMAIL_COOLDOWN', {
        retryAfterSeconds: seconds,
        message: {
          en: `Please wait ${seconds} seconds before requesting another email`,
          ar: `يرجى الانتظار ${seconds} ثانية قبل طلب رسالة أخرى`,
        },
      });
    }
    const events = state.events.filter((at) => at > now - 3600000);
    if (events.length >= 5) {
      await this.records.release(ticket.key, ticket.leaseId);
      throw apiError(429, 'TOO_MANY_ATTEMPTS', {
        retryAfterSeconds: Math.ceil((events[0]! + 3600000 - now) / 1000),
      });
    }
    return ticket;
  }

  async commitEmail(ticket: EmailTicket) {
    if (
      !(await this.records.commitEmail(ticket.key, ticket.leaseId, Date.now()))
    )
      throw apiError(503, 'SECURITY_OPERATION_FAILED');
  }
  async rollbackEmail(ticket: EmailTicket) {
    await this.records.release(ticket.key, ticket.leaseId);
  }

  async assertNotBlocked(scope: string, identity: string) {
    const state = await this.records.read(this.key(scope, identity));
    if (state && state.blockedUntil > Date.now())
      throw apiError(429, 'TOO_MANY_ATTEMPTS', {
        retryAfterSeconds: Math.ceil((state.blockedUntil - Date.now()) / 1000),
      });
  }
  async recordFailure(scope: string, identity: string) {
    await this.records.failure(this.key(scope, identity), Date.now());
  }
  async clearFailures(scope: string, identity: string) {
    await this.records.clear(this.key(scope, identity));
  }
}
