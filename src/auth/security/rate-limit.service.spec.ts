import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { RateLimitService } from './rate-limit.service.js';
import {
  SecurityStateRepository,
  type SecurityState,
} from './security-state.repository.js';

describe('RateLimitService durable security tickets', () => {
  const now = Date.parse('2026-11-06T12:00:00.000Z');
  let service: RateLimitService;
  let records: {
    acquire: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    commitEmail: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
    failure: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    seedEmailCooldown: ReturnType<typeof vi.fn>;
  };

  function state(overrides: Partial<SecurityState> = {}): SecurityState {
    return {
      _id: 'state',
      events: [],
      blockedUntil: 0,
      nextAllowedAt: 0,
      leaseUntil: now + 120000,
      expiresAt: new Date(now + 86400000),
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    records = {
      acquire: vi.fn().mockResolvedValue(state()),
      release: vi.fn().mockResolvedValue(undefined),
      commitEmail: vi.fn().mockResolvedValue(true),
      read: vi.fn().mockResolvedValue(null),
      failure: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
      seedEmailCooldown: vi.fn().mockResolvedValue(undefined),
    };
    service = new RateLimitService(
      records as unknown as SecurityStateRepository,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the resend cooldown after initial delivery without consuming an hourly resend', async () => {
    await service.markVerificationEmailSent('sara@example.com');
    expect(records.seedEmailCooldown).toHaveBeenCalledWith(
      createHash('sha256')
        .update('resend-verification:sara@example.com')
        .digest('hex'),
      now,
    );
    expect(records.commitEmail).not.toHaveBeenCalled();
  });

  async function expectCode(
    promise: Promise<unknown>,
    status: number,
    code: string,
    retryAfterSeconds?: number,
  ) {
    let caught: unknown;
    try {
      await promise;
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(status);
    expect((caught as HttpException).getResponse()).toMatchObject({
      code,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });
  }

  it('reserves a unique durable ticket with a hashed scope and email', async () => {
    const ticket = await service.reserveEmail('resend', 'sara@example.com');
    expect(ticket.key).toBe(
      createHash('sha256').update('resend:sara@example.com').digest('hex'),
    );
    expect(ticket.leaseId).toMatch(/^[a-f0-9-]{36}$/);
    expect(records.acquire).toHaveBeenCalledWith(
      ticket.key,
      ticket.leaseId,
      now,
    );
    expect(JSON.stringify(ticket)).not.toContain('sara@example.com');
  });

  it('prevents a simultaneous sender when another process owns the durable lease', async () => {
    records.acquire.mockResolvedValue(null);
    await expectCode(
      service.reserveEmail('resend', 'sara@example.com'),
      429,
      'TOO_MANY_ATTEMPTS',
      1,
    );
    expect(records.release).not.toHaveBeenCalled();
  });

  it('enforces the remaining 60-second cooldown and releases its own reservation', async () => {
    records.acquire.mockResolvedValue(state({ nextAllowedAt: now + 59999 }));
    await expectCode(
      service.reserveEmail('resend', 'sara@example.com'),
      429,
      'EMAIL_COOLDOWN',
      60,
    );
    expect(records.release).toHaveBeenCalledOnce();
    expect(records.commitEmail).not.toHaveBeenCalled();
  });

  it('allows an email exactly when its cooldown expires', async () => {
    records.acquire.mockResolvedValue(state({ nextAllowedAt: now }));
    await expect(
      service.reserveEmail('resend', 'sara@example.com'),
    ).resolves.toHaveProperty('leaseId');
  });

  it('limits successful sends to five per rolling hour', async () => {
    records.acquire.mockResolvedValue(
      state({
        events: [
          now - 3000000,
          now - 2400000,
          now - 1800000,
          now - 1200000,
          now - 600000,
        ],
      }),
    );
    await expectCode(
      service.reserveEmail('resend', 'sara@example.com'),
      429,
      'TOO_MANY_ATTEMPTS',
      600,
    );
    expect(records.release).toHaveBeenCalledOnce();
  });

  it('does not count sends at or before the exact one-hour boundary', async () => {
    records.acquire.mockResolvedValue(
      state({
        events: [
          now - 3600001,
          now - 3600000,
          now - 1800000,
          now - 1200000,
          now - 600000,
        ],
      }),
    );
    await expect(
      service.reserveEmail('resend', 'sara@example.com'),
    ).resolves.toHaveProperty('leaseId');
  });

  it('commits only after SMTP success and rolls back a failed send without consuming a quota', async () => {
    const first = await service.reserveEmail('resend', 'sara@example.com');
    await service.rollbackEmail(first);
    expect(records.release).toHaveBeenCalledWith(first.key, first.leaseId);
    expect(records.commitEmail).not.toHaveBeenCalled();
    const second = await service.reserveEmail('resend', 'sara@example.com');
    expect(second.leaseId).not.toBe(first.leaseId);
    await service.commitEmail(second);
    expect(records.commitEmail).toHaveBeenCalledWith(
      second.key,
      second.leaseId,
      now,
    );
  });

  it('fails closed if another process has replaced the email reservation before commit', async () => {
    records.commitEmail.mockResolvedValue(false);
    await expectCode(
      service.commitEmail({ key: 'hashed-state', leaseId: 'stale-lease' }),
      503,
      'SECURITY_OPERATION_FAILED',
    );
  });

  it('keeps counters for different actions separate', async () => {
    const resend = await service.reserveEmail('resend', 'sara@example.com');
    const reset = await service.reserveEmail(
      'forgot-password',
      'sara@example.com',
    );
    expect(resend.key).not.toBe(reset.key);
  });

  it('enforces a persisted 15-minute failed-attempt lock even with correct later credentials', async () => {
    records.read.mockResolvedValue(state({ blockedUntil: now + 900000 }));
    await expectCode(
      service.assertNotBlocked('login', 'sara@example.com'),
      429,
      'TOO_MANY_ATTEMPTS',
      900,
    );
  });

  it('permits attempts at the exact blocked-until boundary', async () => {
    records.read.mockResolvedValue(state({ blockedUntil: now }));
    await expect(
      service.assertNotBlocked('login', 'sara@example.com'),
    ).resolves.toBeUndefined();
  });

  it('records and clears failures using the same hashed scoped identity', async () => {
    await service.recordFailure('delete-account', 'user-1');
    await service.clearFailures('delete-account', 'user-1');
    const key = createHash('sha256')
      .update('delete-account:user-1')
      .digest('hex');
    expect(records.failure).toHaveBeenCalledWith(key, now);
    expect(records.clear).toHaveBeenCalledWith(key);
  });
});
