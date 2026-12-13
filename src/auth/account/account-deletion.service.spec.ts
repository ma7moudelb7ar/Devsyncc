import { HttpException } from '@nestjs/common';
import { hash } from 'bcrypt';
import { MailService } from '../../mail/mail.service.js';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
} from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { GoogleIdentityVerifier } from '../google/google-identity.verifier.js';
import { RateLimitService } from '../security/rate-limit.service.js';
import { TwoFactorService } from '../security/two-factor.service.js';
import { SessionService } from '../session/session.service.js';
import {
  AccountDeletionPolicy,
  type AccountDeletionAdapter,
} from './account-deletion.policy.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { deleteAccountSchema } from './account.schema.js';

describe('AccountDeletionService', () => {
  let identity: IdentityUser;
  let users: {
    findIdentityById: ReturnType<typeof vi.fn>;
    deleteIdentityIfUnchanged: ReturnType<typeof vi.fn>;
  };
  let limits: {
    assertNotBlocked: ReturnType<typeof vi.fn>;
    recordFailure: ReturnType<typeof vi.fn>;
    clearFailures: ReturnType<typeof vi.fn>;
  };
  let sessions: { revokeAllForUser: ReturnType<typeof vi.fn> };
  let twoFactor: { verifyForUser: ReturnType<typeof vi.fn> };
  let google: { verify: ReturnType<typeof vi.fn> };
  let mail: {
    enqueue: ReturnType<typeof vi.fn>;
    sendAccountDeletedEmail: ReturnType<typeof vi.fn>;
  };
  let domain: {
    assertAllowed: ReturnType<typeof vi.fn>;
    deleteOrAnonymize: ReturnType<typeof vi.fn>;
  };
  let service: AccountDeletionService;
  let encodedPassword: string;

  beforeAll(async () => {
    encodedPassword = await hash('TestPassword9', 4);
  });

  beforeEach(() => {
    identity = {
      id: 'user-1',
      fullName: 'Sara Hassan',
      email: 'sara@example.com',
      role: UserRole.Developer,
      status: UserStatus.Active,
      provider: 'password',
      accountType: 'User',
      passwordHash: encodedPassword,
      authVersion: 3,
      twoFactorEnabled: false,
    };
    users = {
      findIdentityById: vi
        .fn()
        .mockImplementation(async () => ({ ...identity })),
      deleteIdentityIfUnchanged: vi.fn().mockResolvedValue(true),
    };
    sessions = { revokeAllForUser: vi.fn().mockResolvedValue(undefined) };
    limits = {
      assertNotBlocked: vi.fn().mockResolvedValue(undefined),
      recordFailure: vi.fn().mockResolvedValue(undefined),
      clearFailures: vi.fn().mockResolvedValue(undefined),
    };
    twoFactor = { verifyForUser: vi.fn().mockResolvedValue(undefined) };
    google = {
      verify: vi.fn().mockResolvedValue({
        subject: 'google-subject',
        issuedAt: Math.floor(Date.now() / 1000),
      }),
    };
    mail = {
      // Inline executor isolates delivery/state rules; real async dispatch is tested separately.
      enqueue: vi.fn(async (_kind, operation: () => Promise<void>) =>
        operation(),
      ),
      sendAccountDeletedEmail: vi.fn().mockResolvedValue(undefined),
    };
    domain = {
      assertAllowed: vi.fn().mockResolvedValue(undefined),
      deleteOrAnonymize: vi.fn().mockResolvedValue(undefined),
    };
    service = new AccountDeletionService(
      users as unknown as UsersRepository,
      sessions as unknown as SessionService,
      limits as unknown as RateLimitService,
      twoFactor as unknown as TwoFactorService,
      google as unknown as GoogleIdentityVerifier,
      mail as unknown as MailService,
      new AccountDeletionPolicy([domain as AccountDeletionAdapter]),
    );
  });

  it('requires password identity and confirmation, rechecks blockers, deletes, revokes, and emails', async () => {
    const result = await service.deleteAccount(identity, {
      currentPassword: 'TestPassword9',
      confirmDeletion: true,
    });
    expect(result).toMatchObject({
      code: 'ACCOUNT_DELETED',
      nextAction: 'home',
      confirmationEmailQueued: true,
    });
    expect(domain.assertAllowed).toHaveBeenCalledTimes(2);
    expect(twoFactor.verifyForUser).toHaveBeenCalledWith(
      identity.id,
      'delete-account',
      {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      },
    );
    expect(domain.deleteOrAnonymize).toHaveBeenCalledWith(identity);
    expect(users.deleteIdentityIfUnchanged).toHaveBeenCalledWith(
      identity.id,
      identity.authVersion,
    );
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(identity.id);
    expect(mail.sendAccountDeletedEmail).toHaveBeenCalledWith(identity.email);
    expect(JSON.stringify(result)).not.toContain(identity.email);
    expect(JSON.stringify(result)).not.toContain(encodedPassword);
  });

  it('advertises the required identity confirmation without mutating state', async () => {
    expect(await service.eligibility(identity)).toMatchObject({
      canDelete: true,
      requires: { password: true, google: false, twoFactor: false },
    });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
    expect(mail.sendAccountDeletedEmail).not.toHaveBeenCalled();
  });

  it('rejects a wrong password and counts only the deletion scope', async () => {
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'WrongPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_CURRENT_PASSWORD_INCORRECT' },
    });
    expect(limits.recordFailure).toHaveBeenCalledWith(
      'delete-account',
      identity.id,
    );
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
    expect(twoFactor.verifyForUser).not.toHaveBeenCalled();
  });

  it('requires the current password even when another identity token is supplied', async () => {
    await expect(
      service.deleteAccount(identity, {
        googleIdToken: 'google-token',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_CURRENT_PASSWORD_REQUIRED' },
    });
    expect(google.verify).not.toHaveBeenCalled();
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('does not permit bcrypt truncation during password confirmation', async () => {
    identity.passwordHash = await hash('A1' + 'a'.repeat(70), 4);
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'A1' + 'a'.repeat(71),
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_CURRENT_PASSWORD_INCORRECT' },
    });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('denies a correct password while the deletion form is blocked', async () => {
    limits.assertNotBlocked.mockRejectedValue(
      new HttpException({ code: 'TOO_MANY_ATTEMPTS' }, 429),
    );
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'TOO_MANY_ATTEMPTS' } });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('requires a matching recent Google identity for accounts without a password', async () => {
    identity.provider = 'google';
    delete identity.passwordHash;
    identity.googleSubject = 'google-subject';
    const result = await service.deleteAccount(identity, {
      googleIdToken: 'fresh-id-token',
      confirmDeletion: true,
    });
    expect(result.code).toBe('ACCOUNT_DELETED');
    expect(google.verify).toHaveBeenCalledWith('fresh-id-token');
  });

  it('rejects a different Google account', async () => {
    identity.provider = 'google';
    delete identity.passwordHash;
    identity.googleSubject = 'linked-subject';
    await expect(
      service.deleteAccount(identity, {
        googleIdToken: 'different-id-token',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_GOOGLE_ACCOUNT_MISMATCH' },
    });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('requires Google confirmation instead of accepting an arbitrary current password', async () => {
    identity.provider = 'google';
    delete identity.passwordHash;
    identity.googleSubject = 'google-subject';
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_GOOGLE_CONFIRMATION_REQUIRED' },
    });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it.each([-301, 31])(
    'rejects a stale or future-issued Google assertion (%s seconds)',
    async (offset) => {
      identity.provider = 'google';
      delete identity.passwordHash;
      identity.googleSubject = 'google-subject';
      google.verify.mockResolvedValue({
        subject: 'google-subject',
        issuedAt: Math.floor(Date.now() / 1000) + offset,
      });
      await expect(
        service.deleteAccount(identity, {
          googleIdToken: 'id-token',
          confirmDeletion: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'DELETE_GOOGLE_REAUTH_REQUIRED' },
      });
      expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
    },
  );

  it('fails closed on an invalid Google assertion without exposing the verifier error', async () => {
    identity.provider = 'google';
    delete identity.passwordHash;
    identity.googleSubject = 'google-subject';
    google.verify.mockRejectedValue(
      new Error('sensitive Google token diagnostics'),
    );
    await expect(
      service.deleteAccount(identity, {
        googleIdToken: 'invalid-token',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_GOOGLE_REAUTH_REQUIRED' },
    });
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('requires enabled two-factor authentication before any cleanup or deletion', async () => {
    identity.twoFactorEnabled = true;
    twoFactor.verifyForUser.mockRejectedValue(
      new HttpException({ code: 'TWO_FACTOR_CODE_REQUIRED' }, 400),
    );
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'TWO_FACTOR_CODE_REQUIRED' } });
    expect(domain.deleteOrAnonymize).not.toHaveBeenCalled();
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('forwards a recovery code to the one-use two-factor verifier', async () => {
    identity.twoFactorEnabled = true;
    await service.deleteAccount(identity, {
      currentPassword: 'TestPassword9',
      recoveryCode: 'one-use-recovery',
      confirmDeletion: true,
    });
    expect(twoFactor.verifyForUser).toHaveBeenCalledWith(
      identity.id,
      'delete-account',
      expect.objectContaining({ recoveryCode: 'one-use-recovery' }),
    );
  });

  it('refuses a security version changed during reauthentication', async () => {
    users.findIdentityById.mockResolvedValue({
      ...identity,
      authVersion: identity.authVersion + 1,
    });
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_ACCOUNT_CHANGED' } });
    expect(domain.deleteOrAnonymize).not.toHaveBeenCalled();
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('rechecks domain blockers after identity confirmation', async () => {
    domain.assertAllowed
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new HttpException({ code: 'DELETE_BLOCKED_PROJECT' }, 409),
      );
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_BLOCKED_PROJECT' } });
    expect(domain.deleteOrAnonymize).not.toHaveBeenCalled();
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
  });

  it('does not delete the identity if dependent-data cleanup fails', async () => {
    domain.deleteOrAnonymize.mockRejectedValue(
      new Error('cleanup unavailable'),
    );
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toThrow('cleanup unavailable');
    expect(users.deleteIdentityIfUnchanged).not.toHaveBeenCalled();
    expect(mail.sendAccountDeletedEmail).not.toHaveBeenCalled();
  });

  it('does not report success if the final deletion CAS loses a race', async () => {
    users.deleteIdentityIfUnchanged.mockResolvedValue(false);
    await expect(
      service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_ACCOUNT_CHANGED' } });
    expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
    expect(mail.sendAccountDeletedEmail).not.toHaveBeenCalled();
  });

  it('keeps an irreversible deletion successful if the confirmation email fails', async () => {
    mail.sendAccountDeletedEmail.mockRejectedValue(
      new Error('SMTP unavailable'),
    );
    expect(
      await service.deleteAccount(identity, {
        currentPassword: 'TestPassword9',
        confirmDeletion: true,
      }),
    ).toMatchObject({
      code: 'ACCOUNT_DELETED',
      confirmationEmailQueued: false,
    });
    expect(users.deleteIdentityIfUnchanged).toHaveBeenCalledTimes(1);
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(identity.id);
  });
});

describe('AccountDeletionPolicy and confirmation schema', () => {
  const user: IdentityUser = {
    id: 'user-1',
    fullName: 'Sara Hassan',
    email: 'sara@example.com',
    role: UserRole.Developer,
    status: UserStatus.Active,
    provider: 'password',
    accountType: 'User',
    authVersion: 0,
    twoFactorEnabled: false,
  };

  it('refuses suspended accounts before invoking domain adapters', async () => {
    const adapter = { assertAllowed: vi.fn(), deleteOrAnonymize: vi.fn() };
    await expect(
      new AccountDeletionPolicy([adapter]).assertAllowed({
        ...user,
        status: 'Suspended' as UserStatus,
      }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_BLOCKED_SUSPENDED' } });
    expect(adapter.assertAllowed).not.toHaveBeenCalled();
  });

  it('refuses admin self-deletion and pending accounts', async () => {
    const policy = new AccountDeletionPolicy();
    await expect(
      policy.assertAllowed({ ...user, accountType: 'Admin' }),
    ).rejects.toMatchObject({
      response: { code: 'DELETE_ACCOUNT_UNSUPPORTED' },
    });
    await expect(
      policy.assertAllowed({ ...user, status: UserStatus.PendingVerification }),
    ).rejects.toMatchObject({ response: { code: 'DELETE_ACCOUNT_INACTIVE' } });
  });

  it.each([
    'DELETE_BLOCKED_TEAM_LEAD',
    'DELETE_BLOCKED_PROJECT',
    'DELETE_BLOCKED_FORMER_PROJECT_MEMBER',
  ])(
    'allows future domain policies to block deletion with %s',
    async (code) => {
      const policy = new AccountDeletionPolicy([
        {
          assertAllowed: vi
            .fn()
            .mockRejectedValue(new HttpException({ code }, 409)),
          deleteOrAnonymize: vi.fn(),
        },
      ]);
      await expect(policy.assertAllowed(user)).rejects.toMatchObject({
        response: { code },
      });
    },
  );

  it.each([{}, { confirmDeletion: false }, { confirmDeletion: 'true' }])(
    'requires an explicit boolean confirmation: %j',
    (input) => {
      const parsed = deleteAccountSchema.safeParse(input);
      expect(parsed.success).toBe(false);
      if (!parsed.success)
        expect(parsed.error.issues[0]!.message).toBe(
          'DELETE_CONFIRMATION_REQUIRED',
        );
    },
  );

  it('strips identity and privilege overrides from the deletion body', () => {
    expect(
      deleteAccountSchema.parse({
        confirmDeletion: true,
        userId: 'other-user',
        accountType: 'Admin',
      }),
    ).toEqual({ confirmDeletion: true });
  });
});
