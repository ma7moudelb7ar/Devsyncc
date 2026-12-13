import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { MailService } from '../../mail/mail.service.js';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
} from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { RateLimitService } from '../security/rate-limit.service.js';
import { resendVerificationSchema } from './account.schema.js';
import { ResendVerificationService } from './resend-verification.service.js';

const pendingUser = {
  id: 'user-1',
  fullName: 'Sara Hassan',
  email: 'sara@example.com',
  role: UserRole.Developer,
  status: UserStatus.PendingVerification,
  provider: 'password',
  accountType: 'User',
  authVersion: 0,
  twoFactorEnabled: false,
} satisfies IdentityUser;

describe('ResendVerificationService', () => {
  const now = new Date('2026-11-06T12:00:00.000Z');
  const ticket = { id: 'reservation-1' };
  let users: {
    findIdentityByEmail: ReturnType<typeof vi.fn>;
    findPendingByVerificationTokenHash: ReturnType<typeof vi.fn>;
    replaceVerificationToken: ReturnType<typeof vi.fn>;
  };
  let mail: {
    enqueue: ReturnType<typeof vi.fn>;
    sendVerificationEmail: ReturnType<typeof vi.fn>;
  };
  let limits: {
    reserveEmail: ReturnType<typeof vi.fn>;
    commitEmail: ReturnType<typeof vi.fn>;
    rollbackEmail: ReturnType<typeof vi.fn>;
  };
  let service: ResendVerificationService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    users = {
      findIdentityByEmail: vi.fn().mockResolvedValue(pendingUser),
      findPendingByVerificationTokenHash: vi
        .fn()
        .mockResolvedValue(pendingUser),
      replaceVerificationToken: vi.fn().mockResolvedValue(true),
    };
    mail = {
      // Inline executor isolates delivery/state rules; real async dispatch is tested separately.
      enqueue: vi.fn(async (_kind, operation: () => Promise<void>) =>
        operation(),
      ),
      sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
    };
    limits = {
      reserveEmail: vi.fn().mockResolvedValue(ticket),
      commitEmail: vi.fn().mockResolvedValue(undefined),
      rollbackEmail: vi.fn().mockResolvedValue(undefined),
    };
    service = new ResendVerificationService(
      users as unknown as UsersRepository,
      mail as unknown as MailService,
      limits as unknown as RateLimitService,
      new ConfigService({ APP_URL: 'https://api.example.com' }),
    );
  });

  afterEach(() => vi.useRealTimers());

  it('sends a random 24-hour link, promotes only its digest after sending, and commits usage', async () => {
    const result = await service.resend({ email: pendingUser.email });
    const [email, rawUrl] = mail.sendVerificationEmail.mock.calls[0]! as [
      string,
      string,
    ];
    const url = new URL(rawUrl);
    const token = url.searchParams.get('token')!;
    expect(email).toBe(pendingUser.email);
    expect(url.origin).toBe('https://api.example.com');
    expect(url.pathname).toBe('/auth/verify-email');
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(users.replaceVerificationToken).toHaveBeenCalledWith(
      pendingUser.id,
      createHash('sha256').update(token).digest('hex'),
      new Date(now.getTime() + 24 * 60 * 60 * 1000),
    );
    expect(mail.sendVerificationEmail.mock.invocationCallOrder[0]).toBeLessThan(
      users.replaceVerificationToken.mock.invocationCallOrder[0]!,
    );
    expect(limits.commitEmail).toHaveBeenCalledWith(ticket);
    expect(limits.rollbackEmail).not.toHaveBeenCalled();
    expect(result.code).toBe('VERIFICATION_RESEND_ACCEPTED');
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('resends from the current expired link without requiring an email field', async () => {
    const verificationToken = 'a'.repeat(64);
    const result = await service.resend({ verificationToken });
    expect(users.findPendingByVerificationTokenHash).toHaveBeenCalledWith(
      createHash('sha256').update(verificationToken).digest('hex'),
    );
    expect(limits.reserveEmail).toHaveBeenCalledWith(
      'resend-verification',
      pendingUser.email,
    );
    expect(mail.sendVerificationEmail.mock.calls[0]![0]).toBe(
      pendingUser.email,
    );
    expect(result.code).toBe('VERIFICATION_RESEND_ACCEPTED');
  });

  it('rejects a superseded or consumed link without sending to a guessed address', async () => {
    users.findPendingByVerificationTokenHash.mockResolvedValue(null);
    await expect(
      service.resend({ verificationToken: 'a'.repeat(64) }),
    ).rejects.toMatchObject({
      response: { code: 'VERIFICATION_LINK_INVALID' },
    });
    expect(mail.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('returns the same response and consumes limits for unknown, active, and pending emails', async () => {
    users.findIdentityByEmail
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...pendingUser,
        status: UserStatus.Active,
      });
    const unknown = await service.resend({ email: pendingUser.email });
    const active = await service.resend({ email: pendingUser.email });
    const pending = await service.resend({ email: pendingUser.email });
    expect(unknown).toEqual(active);
    expect(active).toEqual(pending);
    expect(limits.reserveEmail).toHaveBeenCalledTimes(3);
    expect(limits.commitEmail).toHaveBeenCalledTimes(3);
    expect(mail.sendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(unknown.message.en).toBeTruthy();
    expect(unknown.message.ar).toBeTruthy();
  });

  it('keeps the prior link untouched and releases the limit reservation when SMTP fails', async () => {
    mail.sendVerificationEmail.mockRejectedValue(
      new Error('secret SMTP diagnostics'),
    );
    await expect(
      service.resend({ email: pendingUser.email }),
    ).rejects.toMatchObject({
      response: {
        statusCode: 503,
        code: 'VERIFICATION_RESEND_DELIVERY_FAILED',
      },
    });
    expect(users.replaceVerificationToken).not.toHaveBeenCalled();
    expect(limits.commitEmail).not.toHaveBeenCalled();
    expect(limits.rollbackEmail).toHaveBeenCalledWith(ticket);
  });

  it('enforces limits before looking up the account or sending email', async () => {
    const blocked = new Error('cooldown');
    limits.reserveEmail.mockRejectedValue(blocked);
    await expect(service.resend({ email: pendingUser.email })).rejects.toBe(
      blocked,
    );
    expect(users.findIdentityByEmail).not.toHaveBeenCalled();
    expect(mail.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('does not send to Google accounts and keeps the response neutral', async () => {
    users.findIdentityByEmail.mockResolvedValue({
      ...pendingUser,
      provider: 'google',
    });
    expect((await service.resend({ email: pendingUser.email })).code).toBe(
      'VERIFICATION_RESEND_ACCEPTED',
    );
    expect(mail.sendVerificationEmail).not.toHaveBeenCalled();
    expect(limits.commitEmail).toHaveBeenCalledWith(ticket);
  });

  it('releases the limit reservation when token persistence fails', async () => {
    const failure = new Error('database unavailable');
    users.replaceVerificationToken.mockRejectedValue(failure);
    await expect(service.resend({ email: pendingUser.email })).rejects.toBe(
      failure,
    );
    expect(limits.rollbackEmail).toHaveBeenCalledWith(ticket);
    expect(limits.commitEmail).not.toHaveBeenCalled();
  });

  it('handles an account activated during delivery without changing the neutral response', async () => {
    users.replaceVerificationToken.mockResolvedValue(false);
    expect((await service.resend({ email: pendingUser.email })).code).toBe(
      'VERIFICATION_RESEND_ACCEPTED',
    );
    expect(limits.commitEmail).toHaveBeenCalledWith(ticket);
  });
});

describe('resendVerificationSchema', () => {
  it('accepts the current expired token as the resend context', () => {
    const verificationToken = 'b'.repeat(64);
    expect(resendVerificationSchema.parse({ verificationToken })).toEqual({
      verificationToken,
    });
  });
  it('normalizes the email and strips properties that cannot choose an account status', () => {
    expect(
      resendVerificationSchema.parse({
        email: ' SARA@example.com ',
        status: 'Active',
      }),
    ).toEqual({
      email: 'sara@example.com',
    });
  });

  it.each([
    [{}, 'EMAIL_REQUIRED'],
    [{ email: '' }, 'EMAIL_REQUIRED'],
    [{ email: '  ' }, 'EMAIL_REQUIRED'],
    [{ email: 'invalid' }, 'EMAIL_INVALID'],
  ])('rejects missing or malformed email: %j', (input, code) => {
    const parsed = resendVerificationSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]!.message).toBe(code);
  });
});
