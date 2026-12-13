import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { compare, hash } from 'bcrypt';
import { createHash } from 'node:crypto';
import { MailService } from '../../mail/mail.service.js';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
} from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { RateLimitService } from '../security/rate-limit.service.js';
import type { AuthContext } from '../session/auth-context.js';
import { SessionService } from '../session/session.service.js';
import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const now = new Date('2026-11-06T12:00:00.000Z');
  const token = 'a'.repeat(64);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const ticket = { id: 'email-attempt' };
  let passwordHash: string;
  let user: IdentityUser;
  let service: PasswordService;
  let users: {
    findIdentityByEmail: ReturnType<typeof vi.fn>;
    findIdentityById: ReturnType<typeof vi.fn>;
    replaceResetToken: ReturnType<typeof vi.fn>;
    findByResetToken: ReturnType<typeof vi.fn>;
    consumeResetToken: ReturnType<typeof vi.fn>;
    changePasswordIfCurrent: ReturnType<typeof vi.fn>;
  };
  let mail: {
    enqueue: ReturnType<typeof vi.fn>;
    sendPasswordResetEmail: ReturnType<typeof vi.fn>;
    sendGoogleSignInReminder: ReturnType<typeof vi.fn>;
    sendPasswordChangedEmail: ReturnType<typeof vi.fn>;
  };
  let limits: {
    reserveEmail: ReturnType<typeof vi.fn>;
    commitEmail: ReturnType<typeof vi.fn>;
    rollbackEmail: ReturnType<typeof vi.fn>;
    assertNotBlocked: ReturnType<typeof vi.fn>;
    recordFailure: ReturnType<typeof vi.fn>;
    clearFailures: ReturnType<typeof vi.fn>;
  };
  let sessions: { revokeAllForUser: ReturnType<typeof vi.fn> };

  beforeAll(async () => {
    passwordHash = await hash('CurrentPass9', 4);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    user = {
      id: 'user-1',
      email: 'visitor@example.com',
      fullName: 'Visitor Name',
      role: UserRole.Developer,
      status: UserStatus.Active,
      accountType: 'User',
      provider: 'password',
      passwordHash,
      twoFactorEnabled: false,
      authVersion: 0,
    } as IdentityUser;
    users = {
      findIdentityByEmail: vi.fn().mockResolvedValue(user),
      findIdentityById: vi.fn().mockResolvedValue(user),
      replaceResetToken: vi.fn().mockResolvedValue(true),
      findByResetToken: vi.fn().mockResolvedValue(user),
      consumeResetToken: vi.fn().mockResolvedValue(user),
      changePasswordIfCurrent: vi.fn().mockResolvedValue(true),
    };
    mail = {
      // Inline executor isolates delivery/state rules; real async dispatch is tested separately.
      enqueue: vi.fn(async (_kind, operation: () => Promise<void>) =>
        operation(),
      ),
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendGoogleSignInReminder: vi.fn().mockResolvedValue(undefined),
      sendPasswordChangedEmail: vi.fn().mockResolvedValue(undefined),
    };
    limits = {
      reserveEmail: vi.fn().mockResolvedValue(ticket),
      commitEmail: vi.fn().mockResolvedValue(undefined),
      rollbackEmail: vi.fn().mockResolvedValue(undefined),
      assertNotBlocked: vi.fn().mockResolvedValue(undefined),
      recordFailure: vi.fn().mockResolvedValue(undefined),
      clearFailures: vi.fn().mockResolvedValue(undefined),
    };
    sessions = { revokeAllForUser: vi.fn().mockResolvedValue(undefined) };
    service = new PasswordService(
      users as unknown as UsersRepository,
      mail as unknown as MailService,
      sessions as unknown as SessionService,
      limits as unknown as RateLimitService,
      new ConfigService({ SALT_ROUND: 4, APP_URL: 'http://localhost:5000' }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function errorCode(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
      throw new Error('Expected an API exception');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      return (error as HttpException).getResponse() instanceof Object
        ? ((error as HttpException).getResponse() as { code: string }).code
        : '';
    }
  }

  function context(): AuthContext {
    return { user, sessionId: 'current-session' } as AuthContext;
  }

  function newPasswordInput() {
    return {
      token,
      newPassword: 'NewStrong9',
      confirmNewPassword: 'NewStrong9',
    };
  }

  function changeInput(overrides: Record<string, unknown> = {}) {
    return {
      currentPassword: 'CurrentPass9',
      newPassword: 'NewStrong9',
      confirmNewPassword: 'NewStrong9',
      ...overrides,
    } as {
      currentPassword: string;
      newPassword: string;
      confirmNewPassword: string;
    };
  }

  it('emails a one-hour reset token, persists only its digest after successful SMTP submission, and returns a neutral message', async () => {
    const response = await service.forgotPassword({
      email: ' VISITOR@example.com ',
    });
    expect(limits.reserveEmail).toHaveBeenCalledWith(
      'password-reset',
      'visitor@example.com',
    );
    expect(users.findIdentityByEmail).toHaveBeenCalledWith(
      'visitor@example.com',
    );
    const url = new URL(mail.sendPasswordResetEmail.mock.calls[0]![1]);
    const issuedToken = url.searchParams.get('token')!;
    expect(url.origin).toBe('http://localhost:5000');
    expect(url.pathname).toBe('/reset-password');
    expect(issuedToken).toMatch(/^[a-f0-9]{64}$/);
    expect(users.replaceResetToken).toHaveBeenCalledWith(
      user.id,
      passwordHash,
      createHash('sha256').update(issuedToken).digest('hex'),
      new Date(now.getTime() + 3_600_000),
    );
    expect(
      mail.sendPasswordResetEmail.mock.invocationCallOrder[0],
    ).toBeLessThan(users.replaceResetToken.mock.invocationCallOrder[0]!);
    expect(response.code).toBe('PASSWORD_RESET_REQUESTED');
    expect(response.message.en).toBe(
      'If this email is registered, you will receive password recovery instructions shortly',
    );
    expect(JSON.stringify(response)).not.toContain(issuedToken);
    expect(limits.commitEmail).toHaveBeenCalledWith(ticket);
    expect(limits.rollbackEmail).not.toHaveBeenCalled();
  });

  it('allows pending accounts to recover and later verify ownership', async () => {
    user.status = UserStatus.PendingVerification;
    await service.forgotPassword({ email: user.email });
    expect(mail.sendPasswordResetEmail).toHaveBeenCalledOnce();
    expect(users.replaceResetToken).toHaveBeenCalledOnce();
  });

  it('keeps the previous link and releases the hourly reservation on SMTP failure', async () => {
    mail.sendPasswordResetEmail.mockRejectedValue(
      new Error('private SMTP diagnostic'),
    );
    expect(await errorCode(service.forgotPassword({ email: user.email }))).toBe(
      'PASSWORD_EMAIL_FAILED',
    );
    expect(users.replaceResetToken).not.toHaveBeenCalled();
    expect(limits.commitEmail).not.toHaveBeenCalled();
    expect(limits.rollbackEmail).toHaveBeenCalledWith(ticket);
  });

  it('informs an active Google-only account without issuing or persisting a reset link', async () => {
    user.provider = 'google';
    user.passwordHash = undefined;
    const result = await service.forgotPassword({ email: user.email });
    expect(result.code).toBe('PASSWORD_RESET_REQUESTED');
    expect(mail.sendGoogleSignInReminder).toHaveBeenCalledWith(user.email);
    expect(mail.sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(users.replaceResetToken).not.toHaveBeenCalled();
  });

  it('rolls back the request reservation if the Google informational email fails', async () => {
    user.provider = 'google';
    user.passwordHash = undefined;
    mail.sendGoogleSignInReminder.mockRejectedValue(new Error('unavailable'));
    expect(await errorCode(service.forgotPassword({ email: user.email }))).toBe(
      'PASSWORD_EMAIL_FAILED',
    );
    expect(limits.rollbackEmail).toHaveBeenCalledWith(ticket);
    expect(limits.commitEmail).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'suspended', 'deleted'] as const)(
    'returns the same neutral response without mail for %s accounts and still applies limits',
    async (kind) => {
      users.findIdentityByEmail.mockResolvedValue(
        kind === 'unknown'
          ? null
          : { ...user, status: kind === 'suspended' ? 'Suspended' : 'Deleted' },
      );
      const response = await service.forgotPassword({ email: user.email });
      expect(response.code).toBe('PASSWORD_RESET_REQUESTED');
      expect(mail.sendPasswordResetEmail).not.toHaveBeenCalled();
      expect(mail.sendGoogleSignInReminder).not.toHaveBeenCalled();
      expect(limits.commitEmail).toHaveBeenCalledWith(ticket);
    },
  );

  it('does not perform account lookup or send mail when cooldown or hourly limits deny the request', async () => {
    limits.reserveEmail.mockRejectedValue(new Error('limited'));
    await expect(service.forgotPassword({ email: user.email })).rejects.toThrow(
      'limited',
    );
    expect(users.findIdentityByEmail).not.toHaveBeenCalled();
    expect(mail.sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(limits.rollbackEmail).not.toHaveBeenCalled();
  });

  it('does not consume a token when its link is inspected', async () => {
    const result = await service.inspectResetLink(token);
    expect(result.code).toBe('PASSWORD_RESET_LINK_VALID');
    expect(result.nextAction).toBe('reset-password');
    expect(users.findByResetToken).toHaveBeenCalledWith(tokenHash, now);
    expect(users.consumeResetToken).not.toHaveBeenCalled();
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
  });

  it.each(['', 'broken', 'A'.repeat(64), 'a'.repeat(63)])(
    'rejects malformed reset tokens before querying storage (%s)',
    async (badToken) => {
      expect(await errorCode(service.inspectResetLink(badToken))).toBe(
        'PASSWORD_RESET_LINK_INVALID',
      );
      expect(users.findByResetToken).not.toHaveBeenCalled();
    },
  );

  it('uses the same invalid-link response for expired, used, unknown, or superseded tokens', async () => {
    users.findByResetToken.mockResolvedValue(null);
    expect(await errorCode(service.inspectResetLink(token))).toBe(
      'PASSWORD_RESET_LINK_INVALID',
    );
    expect(await errorCode(service.resetPassword(newPasswordInput()))).toBe(
      'PASSWORD_RESET_LINK_INVALID',
    );
    expect(users.consumeResetToken).not.toHaveBeenCalled();
  });

  it('hashes the new password, consumes the token, ends all sessions, clears the login block, and notifies without issuing login tokens', async () => {
    const result = await service.resetPassword(newPasswordInput());
    expect(users.consumeResetToken).toHaveBeenCalledOnce();
    const [, consumedAt, newHash] = users.consumeResetToken.mock.calls[0]!;
    expect(consumedAt).toEqual(now);
    expect(newHash).not.toBe('NewStrong9');
    expect(await compare('NewStrong9', newHash)).toBe(true);
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(user.id);
    expect(limits.clearFailures).toHaveBeenCalledWith('login', user.email);
    expect(mail.sendPasswordChangedEmail).toHaveBeenCalledWith(user.email);
    expect(result).toMatchObject({
      code: 'PASSWORD_RESET_SUCCESS',
      nextAction: 'login',
      notificationQueued: true,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /accessToken|refreshToken|passwordHash|NewStrong9/,
    );
  });

  it('does not treat a losing consume race as success or revoke sessions', async () => {
    users.consumeResetToken.mockResolvedValue(null);
    expect(await errorCode(service.resetPassword(newPasswordInput()))).toBe(
      'PASSWORD_RESET_LINK_INVALID',
    );
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
    expect(mail.sendPasswordChangedEmail).not.toHaveBeenCalled();
  });

  it('keeps a successful reset committed if its notification email fails', async () => {
    mail.sendPasswordChangedEmail.mockRejectedValue(new Error('private error'));
    const result = await service.resetPassword(newPasswordInput());
    expect(result.notificationQueued).toBe(false);
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(user.id);
    expect(result.code).toBe('PASSWORD_RESET_SUCCESS');
  });

  it('rejects changing a password on an inactive or missing account', async () => {
    users.findIdentityById.mockResolvedValue(null);
    expect(
      await errorCode(service.changePassword(context(), changeInput())),
    ).toBe('PASSWORD_SESSION_EXPIRED');
    expect(users.changePasswordIfCurrent).not.toHaveBeenCalled();
  });

  it('rejects changing a password for a Google-only account', async () => {
    user.provider = 'google';
    user.passwordHash = undefined;
    expect(
      await errorCode(service.changePassword(context(), changeInput())),
    ).toBe('PASSWORD_ACCOUNT_REQUIRED');
    expect(limits.recordFailure).not.toHaveBeenCalled();
  });

  it('respects the dedicated change-password lock even when the current password would be correct', async () => {
    limits.assertNotBlocked.mockRejectedValue(new Error('blocked'));
    await expect(
      service.changePassword(context(), changeInput()),
    ).rejects.toThrow('blocked');
    expect(users.changePasswordIfCurrent).not.toHaveBeenCalled();
  });

  it('records incorrect current passwords only against the change form, without touching login failures', async () => {
    expect(
      await errorCode(
        service.changePassword(
          context(),
          changeInput({ currentPassword: 'WrongPass9' }),
        ),
      ),
    ).toBe('CURRENT_PASSWORD_INCORRECT');
    expect(limits.assertNotBlocked).toHaveBeenCalledWith(
      'change-password',
      user.id,
    );
    expect(limits.recordFailure).toHaveBeenCalledWith(
      'change-password',
      user.id,
    );
    expect(users.changePasswordIfCurrent).not.toHaveBeenCalled();
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
  });

  it('rejects a new password equal to the verified current password without counting a wrong identity attempt', async () => {
    expect(
      await errorCode(
        service.changePassword(
          context(),
          changeInput({
            newPassword: 'CurrentPass9',
            confirmNewPassword: 'CurrentPass9',
          }),
        ),
      ),
    ).toBe('PASSWORD_SAME_AS_CURRENT');
    expect(limits.recordFailure).not.toHaveBeenCalled();
    expect(users.changePasswordIfCurrent).not.toHaveBeenCalled();
  });

  it('changes the password with a hash CAS and ends all sessions except the current one', async () => {
    const result = await service.changePassword(context(), changeInput());
    const [id, expectedHash, newHash] =
      users.changePasswordIfCurrent.mock.calls[0]!;
    expect(id).toBe(user.id);
    expect(expectedHash).toBe(passwordHash);
    expect(await compare('NewStrong9', newHash)).toBe(true);
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(
      user.id,
      'current-session',
    );
    expect(limits.clearFailures).toHaveBeenCalledWith(
      'change-password',
      user.id,
    );
    expect(limits.clearFailures).not.toHaveBeenCalledWith('login', user.email);
    expect(result).toMatchObject({
      code: 'PASSWORD_CHANGED',
      notificationQueued: true,
    });
  });

  it('rejects a stale password change rather than overwriting a concurrent reset or change', async () => {
    users.changePasswordIfCurrent.mockResolvedValue(false);
    expect(
      await errorCode(service.changePassword(context(), changeInput())),
    ).toBe('PASSWORD_SESSION_EXPIRED');
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
    expect(mail.sendPasswordChangedEmail).not.toHaveBeenCalled();
  });

  it('retains a successful change and current session if confirmation email delivery fails', async () => {
    mail.sendPasswordChangedEmail.mockRejectedValue(
      new Error('private SMTP error'),
    );
    const result = await service.changePassword(context(), changeInput());
    expect(result).toMatchObject({
      code: 'PASSWORD_CHANGED',
      notificationQueued: false,
    });
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(
      user.id,
      'current-session',
    );
  });

  it('allows an authenticated suspended user to secure the account without lifting the suspension', async () => {
    user.status = UserStatus.Suspended;
    const result = await service.changePassword(context(), changeInput());
    expect(result.code).toBe('PASSWORD_CHANGED');
    expect(users.changePasswordIfCurrent).toHaveBeenCalledOnce();
    expect(user.status).toBe(UserStatus.Suspended);
  });
});
