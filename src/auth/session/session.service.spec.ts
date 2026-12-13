import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
} from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { TwoFactorService } from '../security/two-factor.service.js';
import { SessionEventsService } from './session-events.service.js';
import {
  type AuthChallenge,
  type AuthSession,
  SessionRepository,
} from './session.repository.js';
import { SessionService } from './session.service.js';

class MemorySessionStore {
  readonly sessions = new Map<string, AuthSession>();
  readonly challenges = new Map<string, AuthChallenge>();

  async create(session: AuthSession) {
    this.sessions.set(session._id, { ...session });
  }
  async find(id: string) {
    const session = this.sessions.get(id);
    return session &&
      !session.revokedAt &&
      session.expiresAt.getTime() > Date.now()
      ? { ...session }
      : null;
  }
  async rotate(id: string, oldHash: string, newHash: string) {
    const session = this.sessions.get(id);
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now() ||
      session.refreshHash !== oldHash
    )
      return false;
    session.refreshHash = newHash;
    return true;
  }
  async revoke(id: string) {
    const session = this.sessions.get(id);
    if (session) {
      session.revokedAt = new Date();
      session.refreshHash = '';
    }
  }
  async revokeAll(userId: string, except?: string, version?: number) {
    for (const session of this.sessions.values()) {
      if (session.userId !== userId) continue;
      if (session._id === except) {
        if (version !== undefined) session.authVersion = version;
      } else await this.revoke(session._id);
    }
    for (const challenge of this.challenges.values()) {
      if (challenge.userId === userId) this.challenges.delete(challenge._id);
    }
  }
  async createChallenge(challenge: AuthChallenge) {
    this.challenges.set(challenge._id, { ...challenge });
  }
  async findChallenge(id: string) {
    const challenge = this.challenges.get(id);
    return challenge && challenge.expiresAt.getTime() > Date.now()
      ? { ...challenge }
      : null;
  }
  async consumeChallenge(id: string) {
    const challenge = this.challenges.get(id);
    return challenge && challenge.expiresAt.getTime() > Date.now()
      ? this.challenges.delete(id)
      : false;
  }
  async purgeUser(userId: string) {
    for (const session of this.sessions.values())
      if (session.userId === userId) this.sessions.delete(session._id);
    for (const challenge of this.challenges.values())
      if (challenge.userId === userId) this.challenges.delete(challenge._id);
  }
}

interface TokenPair {
  code: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshExpiresIn: number;
  nextAction: string;
  user: Record<string, unknown>;
}

function user(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    id: '0123456789abcdef01234567',
    fullName: 'Sara Hassan',
    email: 'sara@example.com',
    role: UserRole.Developer,
    provider: 'password',
    accountType: 'User',
    status: UserStatus.Active,
    authVersion: 0,
    twoFactorEnabled: false,
    termsAcceptedAt: new Date('2026-01-01'),
    passwordHash: 'never-return-this-hash',
    ...overrides,
  };
}

function payload(token: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
}

describe('SessionService with real JWT signing and verification', () => {
  let records: MemorySessionStore;
  let identities: Map<string, IdentityUser>;
  let service: SessionService;
  let settings: Record<string, string>;
  let factors: {
    assertAccountNotLocked: ReturnType<typeof vi.fn>;
    remainingRecoveryCodes: ReturnType<typeof vi.fn>;
    verifyForUser: ReturnType<typeof vi.fn>;
    purgeUser: ReturnType<typeof vi.fn>;
  };
  let events: {
    endSession: ReturnType<typeof vi.fn>;
    endUserSessions: ReturnType<typeof vi.fn>;
  };
  const instant = new Date('2026-11-06T12:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(instant);
    records = new MemorySessionStore();
    identities = new Map();
    settings = {
      SIGNATURE_USER_TOKEN: 'unit-test-user-access-signature',
      SIGNATURE_ADMIN_TOKEN: 'unit-test-admin-access-signature',
      REFRESH_SIGNATURE_USER_TOKEN: 'unit-test-user-refresh-signature',
      REFRESH_SIGNATURE_ADMIN_TOKEN: 'unit-test-admin-refresh-signature',
      BEARER_USER: 'UserScheme',
      BEARER_ADMIN: 'AdminScheme',
    };
    factors = {
      assertAccountNotLocked: vi.fn().mockResolvedValue(undefined),
      remainingRecoveryCodes: vi.fn().mockResolvedValue(10),
      verifyForUser: vi.fn().mockResolvedValue(undefined),
      purgeUser: vi.fn().mockResolvedValue(undefined),
    };
    events = {
      endSession: vi.fn().mockResolvedValue(undefined),
      endUserSessions: vi.fn().mockResolvedValue(undefined),
    };
    const users = {
      findIdentityById: vi.fn(async (id: string) => {
        const found = identities.get(id);
        return found ? { ...found } : null;
      }),
    };
    service = new SessionService(
      new ConfigService(settings),
      users as unknown as UsersRepository,
      records as unknown as SessionRepository,
      factors as unknown as TwoFactorService,
      events as unknown as SessionEventsService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function signIn(
    identity = user(),
    method: 'password' | 'google' = 'password',
  ): Promise<TokenPair> {
    identities.set(identity.id, identity);
    return (await service.beginSignIn(identity, method)) as TokenPair;
  }

  async function expectCode(
    promise: Promise<unknown>,
    status: number,
    code: string,
  ) {
    let caught: unknown;
    try {
      await promise;
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(status);
    expect((caught as HttpException).getResponse()).toMatchObject({ code });
  }

  it('issues valid access/refresh tokens with distinct purposes and stores only the refresh digest', async () => {
    const result = await signIn();
    expect(result.code).toBe('LOGIN_SUCCESS');
    expect(result.expiresIn).toBe(900);
    expect(result.refreshExpiresIn).toBe(604800);
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.nextAction).toBe('user-dashboard');
    const access = payload(result.accessToken);
    const refresh = payload(result.refreshToken);
    expect(access).toMatchObject({
      use: 'access',
      kind: 'User',
      iss: 'dev-sync',
      aud: 'dev-sync-api',
    });
    expect(refresh).toMatchObject({
      use: 'refresh',
      kind: 'User',
      iss: 'dev-sync',
      aud: 'dev-sync-refresh',
    });
    const stored = [...records.sessions.values()][0]!;
    expect(stored.refreshHash).toBe(
      createHash('sha256').update(result.refreshToken).digest('hex'),
    );
    expect(stored.refreshHash).not.toBe(result.refreshToken);
    expect(
      await service.authenticateHeader(`Bearer ${result.accessToken}`),
    ).toMatchObject({ user: { id: user().id }, sessionId: stored._id });
  });

  it('rejects a refresh token as an access credential and an access token as a refresh credential', async () => {
    const result = await signIn();
    await expectCode(
      service.authenticateHeader(`Bearer ${result.refreshToken}`),
      401,
      'SESSION_INVALID',
    );
    await expectCode(
      service.refresh(result.accessToken),
      401,
      'SESSION_INVALID',
    );
  });

  it('accepts configured user authorization scheme while rejecting unknown schemes', async () => {
    const result = await signIn();
    await expect(
      service.authenticateHeader(`UserScheme ${result.accessToken}`),
    ).resolves.toMatchObject({ user: { id: user().id } });
    await expectCode(
      service.authenticateHeader(`Other ${result.accessToken}`),
      401,
      'SESSION_INVALID',
    );
  });

  it('keeps admin and user signing keys separate', async () => {
    const normal = await signIn();
    const admin = await signIn(
      user({ id: 'abcdefabcdefabcdefabcdef', accountType: 'Admin' }),
    );
    expect(admin.nextAction).toBe('admin-dashboard');
    expect(payload(admin.accessToken)).toMatchObject({ kind: 'Admin' });
    settings.SIGNATURE_ADMIN_TOKEN = 'rotated-admin-key';
    await expectCode(
      service.authenticateHeader(`Bearer ${admin.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    await expect(
      service.authenticateHeader(`Bearer ${normal.accessToken}`),
    ).resolves.toMatchObject({ user: { accountType: 'User' } });
  });

  it('returns suspended accounts with limited permissions and the User Dashboard', async () => {
    const result = await signIn(
      user({
        status: UserStatus.Suspended,
        accountType: 'Admin',
        suspension: { reason: 'Policy review' },
      }),
    );
    expect(result.nextAction).toBe('user-dashboard');
    expect(result.user).toMatchObject({
      permissions: 'limited',
      suspension: { reason: 'Policy review' },
    });
  });

  it('denies sessions for pending accounts and incomplete Google registrations', async () => {
    await expectCode(
      signIn(user({ status: UserStatus.PendingVerification })),
      403,
      'EMAIL_NOT_VERIFIED',
    );
    await expectCode(
      signIn(
        user({
          provider: 'google',
          role: undefined,
          termsAcceptedAt: undefined,
        }),
      ),
      403,
      'GOOGLE_REGISTRATION_REQUIRED',
    );
    expect(records.sessions.size).toBe(0);
  });

  it('rotates refresh tokens even inside the same second, with random JWT ids', async () => {
    const first = await signIn();
    const second = await service.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(payload(second.refreshToken).jti).not.toBe(
      payload(first.refreshToken).jti,
    );
    expect(payload(second.refreshToken).sid).toBe(
      payload(first.refreshToken).sid,
    );
    await expect(
      service.authenticateHeader(`Bearer ${second.accessToken}`),
    ).resolves.toBeDefined();
  });

  it('rejects refresh-token replay and ends that device session immediately', async () => {
    const original = await signIn();
    const rotated = await service.refresh(original.refreshToken);
    await expectCode(
      service.refresh(original.refreshToken),
      401,
      'SESSION_INVALID',
    );
    await expectCode(
      service.authenticateHeader(`Bearer ${rotated.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    expect(events.endSession).toHaveBeenCalledWith(
      payload(original.accessToken).sid,
    );
  });

  it('ends the token family when simultaneous refresh requests race with the same old credential', async () => {
    const original = await signIn();
    const results = await Promise.allSettled([
      service.refresh(original.refreshToken),
      service.refresh(original.refreshToken),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    const successful = results.find((result) => result.status === 'fulfilled');
    if (successful?.status !== 'fulfilled')
      throw new Error('Expected one refresh winner');
    await expectCode(
      service.authenticateHeader(`Bearer ${successful.value.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    expect(events.endSession).toHaveBeenCalledWith(
      payload(original.accessToken).sid,
    );
  });

  it('treats a corrupted stored refresh digest as an invalid credential instead of a timingSafeEqual exception', async () => {
    const original = await signIn();
    const session = records.sessions.get(
      payload(original.accessToken).sid as string,
    )!;
    session.refreshHash = 'invalid-short-digest';
    await expectCode(
      service.refresh(original.refreshToken),
      401,
      'SESSION_INVALID',
    );
    expect(session.revokedAt).toBeInstanceOf(Date);
  });

  it('expires access at 15 minutes but permits refresh while the refresh session is live', async () => {
    const original = await signIn();
    vi.setSystemTime(instant.getTime() + 900000);
    await expectCode(
      service.authenticateHeader(`Bearer ${original.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    const rotated = await service.refresh(original.refreshToken);
    await expect(
      service.authenticateHeader(`Bearer ${rotated.accessToken}`),
    ).resolves.toBeDefined();
  });

  it('does not extend refresh lifetime beyond the original seven days', async () => {
    const original = await signIn();
    vi.setSystemTime(instant.getTime() + 86400000);
    const rotated = await service.refresh(original.refreshToken);
    expect(rotated.refreshExpiresIn).toBe(6 * 86400);
    expect(payload(rotated.refreshToken).exp).toBe(
      payload(original.refreshToken).exp,
    );
    vi.setSystemTime(instant.getTime() + 7 * 86400000);
    await expectCode(
      service.refresh(rotated.refreshToken),
      401,
      'SESSION_INVALID',
    );
  });

  it('logs out the current device immediately without ending another device session', async () => {
    const current = await signIn();
    const other = await signIn();
    expect(await service.logout(`Bearer ${current.accessToken}`)).toMatchObject(
      { code: 'LOGOUT_SUCCESS', clearDeviceData: true, nextAction: 'login' },
    );
    await expectCode(
      service.authenticateHeader(`Bearer ${current.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    await expectCode(
      service.refresh(current.refreshToken),
      401,
      'SESSION_INVALID',
    );
    await expect(
      service.authenticateHeader(`Bearer ${other.accessToken}`),
    ).resolves.toBeDefined();
  });

  it('accepts idempotent logout and can revoke a device using refresh after access expiry', async () => {
    const current = await signIn();
    vi.setSystemTime(instant.getTime() + 900000);
    await expect(
      service.logout(`Bearer ${current.accessToken}`, current.refreshToken),
    ).resolves.toMatchObject({ code: 'LOGOUT_SUCCESS' });
    await expectCode(
      service.refresh(current.refreshToken),
      401,
      'SESSION_INVALID',
    );
    await expect(
      service.logout('Bearer invalid', 'invalid'),
    ).resolves.toMatchObject({ code: 'LOGOUT_SUCCESS' });
  });

  it('revokes other devices while preserving the current device after a password change', async () => {
    const current = await signIn();
    const other = await signIn();
    const currentId = payload(current.accessToken).sid as string;
    identities.get(user().id)!.authVersion = 1;
    await service.revokeAllForUser(user().id, currentId);
    await expect(
      service.authenticateHeader(`Bearer ${current.accessToken}`),
    ).resolves.toMatchObject({ sessionId: currentId });
    await expectCode(
      service.authenticateHeader(`Bearer ${other.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    expect(events.endUserSessions).toHaveBeenCalledWith(user().id, currentId);
  });

  it('revokes every device after a reset and purges orphan sessions after account deletion', async () => {
    const first = await signIn();
    const second = await signIn();
    identities.get(user().id)!.authVersion = 1;
    await service.revokeAllForUser(user().id);
    await expectCode(
      service.authenticateHeader(`Bearer ${first.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    await expectCode(
      service.authenticateHeader(`Bearer ${second.accessToken}`),
      401,
      'SESSION_INVALID',
    );
    identities.delete(user().id);
    await service.revokeAllForUser(user().id);
    expect(records.sessions.size).toBe(0);
    expect(factors.purgeUser).toHaveBeenCalledWith(user().id);
  });

  it('does not issue session tokens before the second factor is verified', async () => {
    const identity = user({ twoFactorEnabled: true });
    identities.set(identity.id, identity);
    const challenge = await service.beginSignIn(identity, 'google');
    expect(challenge).toMatchObject({ code: 'MFA_REQUIRED', expiresIn: 300 });
    expect(challenge).not.toHaveProperty('accessToken');
    expect(records.sessions.size).toBe(0);
    expect(records.challenges.size).toBe(1);
  });

  it('consumes the MFA challenge once and carries verified MFA into the resulting session', async () => {
    const identity = user({ twoFactorEnabled: true });
    identities.set(identity.id, identity);
    const challenge = (await service.beginSignIn(identity, 'google')) as {
      challengeToken: string;
    };
    const pair = (await service.completeMfa(challenge.challengeToken, {
      code: '123456',
    })) as TokenPair;
    expect(factors.verifyForUser).toHaveBeenCalledWith(identity.id, 'login', {
      code: '123456',
    });
    expect([...records.sessions.values()][0]!.mfa).toBe(true);
    await expect(
      service.authenticateHeader(`Bearer ${pair.accessToken}`),
    ).resolves.toBeDefined();
    await expectCode(
      service.completeMfa(challenge.challengeToken, { code: '123456' }),
      401,
      'MFA_CHALLENGE_EXPIRED',
    );
  });

  it('expires the MFA challenge exactly five minutes after the first factor', async () => {
    const identity = user({ twoFactorEnabled: true });
    identities.set(identity.id, identity);
    const challenge = (await service.beginSignIn(identity, 'password')) as {
      challengeToken: string;
    };
    vi.setSystemTime(instant.getTime() + 300000);
    await expectCode(
      service.completeMfa(challenge.challengeToken, {
        recoveryCode: 'recovery-code',
      }),
      401,
      'MFA_CHALLENGE_EXPIRED',
    );
    expect(factors.verifyForUser).not.toHaveBeenCalled();
    expect(records.sessions.size).toBe(0);
  });

  it('does not consume an MFA challenge when its code is invalid', async () => {
    const identity = user({ twoFactorEnabled: true });
    identities.set(identity.id, identity);
    const challenge = (await service.beginSignIn(identity, 'password')) as {
      challengeToken: string;
    };
    factors.verifyForUser.mockRejectedValue(new Error('wrong code'));
    await expect(
      service.completeMfa(challenge.challengeToken, { code: '000000' }),
    ).rejects.toThrow('wrong code');
    expect(records.challenges.size).toBe(1);
    expect(records.sessions.size).toBe(0);
  });
});
