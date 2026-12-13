import { AuthenticationStorage, MfaService } from '@nestjs/authentication';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createConnection,
  Types,
  type Connection,
  type Model,
  type mongo,
  type InferSchemaType,
} from 'mongoose';
import {
  USER_MODEL,
  UserRole,
  UserSchema,
  UserStatus,
  type User,
} from '../src/users/user.schema.js';
import { UsersRepository } from '../src/users/users.repository.js';
import {
  AuthChallengeSchema,
  AuthSessionSchema,
  CHALLENGE_MODEL,
  SESSION_MODEL,
  SessionRepository,
  type AuthChallenge,
  type AuthSession,
} from '../src/auth/session/session.repository.js';
import {
  SECURITY_MODEL,
  SecurityStateRepository,
  SecurityStateSchema,
  type SecurityState,
} from '../src/auth/security/security-state.repository.js';
import {
  MFA_MODEL,
  MfaSchema,
  MongoMfaStore,
} from '../src/auth/security/mfa-store.js';

// Only this spawned, isolated MongoDB is used. These tests never import the
// application module, load .env, call Google, or send an email.
describe('Identity persistence against isolated MongoDB', () => {
  let server: MongoMemoryServer | undefined;
  let connection: Connection | undefined;
  let userModel: Model<User>;
  let sessionModel: Model<AuthSession>;
  let challengeModel: Model<AuthChallenge>;
  let securityModel: Model<SecurityState>;
  let rawMfa: mongo.Collection<{
    _id: string;
    totp?: { secret: string; confirmed: boolean };
  }>;
  let users: UsersRepository;
  let sessions: SessionRepository;
  let security: SecurityStateRepository;
  let mfa: MongoMfaStore;

  beforeAll(async () => {
    const cachedBinary = resolve(
      'node_modules/.cache/mongodb-memory-server/mongod-x64-win32-8.2.6.exe',
    );
    const useCachedBinary =
      process.platform === 'win32' && existsSync(cachedBinary);
    server = await MongoMemoryServer.create({
      binary: {
        version: useCachedBinary ? '8.2.6' : '8.0.18',
        ...(useCachedBinary ? { systemBinary: cachedBinary } : {}),
        downloadDir: resolve('.tmp/mongodb-binaries'),
      },
      instance: { dbName: 'devsync-isolated-test' },
    });
    connection = await createConnection(server.getUri(), {
      dbName: 'devsync-isolated-test',
      serverSelectionTimeoutMS: 5000,
    }).asPromise();
    userModel = connection.model<User>(USER_MODEL, UserSchema);
    sessionModel = connection.model<AuthSession>(
      SESSION_MODEL,
      AuthSessionSchema,
    );
    challengeModel = connection.model<AuthChallenge>(
      CHALLENGE_MODEL,
      AuthChallengeSchema,
    );
    securityModel = connection.model<SecurityState>(
      SECURITY_MODEL,
      SecurityStateSchema,
    );
    const mfaModel = connection.model<InferSchemaType<typeof MfaSchema>>(
      MFA_MODEL,
      MfaSchema,
    );
    rawMfa = connection.db!.collection(mfaModel.collection.name);
    users = new UsersRepository(userModel);
    sessions = new SessionRepository(sessionModel, challengeModel);
    security = new SecurityStateRepository(securityModel);
    mfa = new MongoMfaStore(mfaModel);
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    await users.onModuleInit();
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(connection!.models).map((model) =>
        model.deleteMany({}).exec(),
      ),
    );
  });

  afterAll(async () => {
    await connection?.close();
    await server?.stop();
  }, 30_000);

  async function localUser(overrides: Partial<User> = {}) {
    return userModel.create({
      fullName: 'Test Visitor',
      email: `${randomUUID()}@example.com`,
      passwordHash: 'old-password-hash',
      role: UserRole.Developer,
      status: UserStatus.Active,
      termsAcceptedAt: new Date(),
      ...overrides,
    });
  }

  async function session(
    id: string,
    userId = 'user-1',
    overrides: Partial<AuthSession> = {},
  ) {
    await sessions.create({
      _id: id,
      userId,
      authVersion: 0,
      refreshHash: 'old-refresh-hash',
      expiresAt: new Date(Date.now() + 3_600_000),
      method: 'password',
      mfa: false,
      ...overrides,
    });
  }

  it('backfills legacy US-01 rows without overwriting existing identity values', async () => {
    const legacy = new Types.ObjectId();
    const partial = new Types.ObjectId();
    const rawUsers = connection!.db!.collection(userModel.collection.name);
    await rawUsers.insertMany([
      {
        _id: legacy,
        fullName: 'Legacy Visitor',
        email: 'legacy@example.com',
        passwordHash: 'legacy-hash',
        role: 'Developer',
        status: 'Active',
        termsAcceptedAt: new Date(),
      },
      {
        _id: partial,
        fullName: 'Google Visitor',
        email: 'google@example.com',
        provider: 'google',
        authVersion: 7,
        accountType: 'Admin',
        status: 'Active',
      },
    ]);
    await users.onModuleInit();
    expect(await rawUsers.findOne({ _id: legacy })).toMatchObject({
      provider: 'password',
      authVersion: 0,
      accountType: 'User',
      twoFactorEnabled: false,
    });
    expect(await rawUsers.findOne({ _id: partial })).toMatchObject({
      provider: 'google',
      authVersion: 7,
      accountType: 'Admin',
      twoFactorEnabled: false,
    });
    const identity = await users.findIdentityById(legacy.toString());
    expect(identity?.passwordHash).toBe('legacy-hash');
  });

  it('creates a Google identity without password/role/terms, then persists immutable signup choices exactly once', async () => {
    const identity = await users.createGoogleIdentity({
      subject: 'google-subject',
      email: 'google@example.com',
      fullName: 'Google Visitor',
    });
    expect(identity).toMatchObject({
      provider: 'google',
      status: UserStatus.Active,
    });
    expect(identity.role).toBeUndefined();
    expect(identity.passwordHash).toBeUndefined();
    const winners = await Promise.all([
      users.completeGoogleRegistration(identity.id, UserRole.Developer),
      users.completeGoogleRegistration(identity.id, UserRole.Client),
    ]);
    const completed = winners.filter((value) => value !== null);
    expect(completed).toHaveLength(1);
    expect(completed[0]?.termsAcceptedAt).toBeInstanceOf(Date);
    const chosenRole = completed[0]!.role;
    await userModel.updateOne(
      { _id: identity.id },
      {
        $set: {
          role:
            chosenRole === UserRole.Developer
              ? UserRole.Client
              : UserRole.Developer,
          termsAcceptedAt: new Date(0),
        },
      },
    );
    const saved = await users.findIdentityById(identity.id);
    expect(saved?.role).toBe(chosenRole);
    expect(saved?.termsAcceptedAt?.getTime()).toBe(
      completed[0]!.termsAcceptedAt!.getTime(),
    );
    expect(
      await users.completeGoogleRegistration(identity.id, UserRole.Client),
    ).toBeNull();
  });

  it('converts only the matching pending local account to Google and removes its local credentials and old links', async () => {
    const account = await localUser({
      status: UserStatus.PendingVerification,
      verificationTokenHash: 'verification-digest',
      verificationExpiresAt: new Date(Date.now() + 86_400_000),
      resetTokenHash: 'reset-digest',
      resetExpiresAt: new Date(Date.now() + 3_600_000),
    });
    const result = await users.linkPendingGoogleIdentity(
      account.id,
      'google-subject',
      account.email,
    );
    expect(result).toMatchObject({
      provider: 'google',
      status: UserStatus.Active,
      role: UserRole.Developer,
      authVersion: 1,
    });
    const raw = await userModel.collection.findOne({ _id: account._id });
    for (const key of [
      'passwordHash',
      'verificationTokenHash',
      'verificationExpiresAt',
      'resetTokenHash',
      'resetExpiresAt',
    ])
      expect(raw).not.toHaveProperty(key);
    expect(
      await users.linkPendingGoogleIdentity(
        account.id,
        'another-subject',
        account.email,
      ),
    ).toBeNull();
  });

  it('enforces case-insensitive email uniqueness during simultaneous registrations', async () => {
    const input = {
      fullName: 'Concurrent Visitor',
      passwordHash: 'hash',
      role: UserRole.Developer,
      termsAcceptedAt: new Date(),
      verificationTokenHash: 'digest',
      verificationExpiresAt: new Date(Date.now() + 86_400_000),
    };
    const attempts = await Promise.allSettled([
      users.createPending({ ...input, email: 'visitor@example.com' }),
      users.createPending({ ...input, email: ' VISITOR@EXAMPLE.COM ' }),
    ]);
    expect(
      attempts.filter((value) => value.status === 'fulfilled'),
    ).toHaveLength(1);
    const failure = attempts.find((value) => value.status === 'rejected');
    expect(failure).toMatchObject({
      status: 'rejected',
      reason: { code: 11000 },
    });
    expect(await userModel.countDocuments()).toBe(1);
  });

  it('lets exactly one parallel request activate an account and removes the consumed verification fields', async () => {
    const now = new Date();
    const account = await localUser({
      status: UserStatus.PendingVerification,
      verificationTokenHash: 'verification-digest',
      verificationExpiresAt: new Date(now.getTime() + 60_000),
    });
    const attempts = await Promise.all(
      Array.from({ length: 6 }, () =>
        users.activateByVerificationToken('verification-digest', now),
      ),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const raw = await userModel.collection.findOne({ _id: account._id });
    expect(raw?.status).toBe(UserStatus.Active);
    expect(raw?.emailVerifiedAt).toEqual(now);
    expect(raw).not.toHaveProperty('verificationTokenHash');
    expect(raw).not.toHaveProperty('verificationExpiresAt');
  });

  it('rejects verification at the exact expiry boundary without activating the account', async () => {
    const now = new Date();
    const account = await localUser({
      status: UserStatus.PendingVerification,
      verificationTokenHash: 'verification-digest',
      verificationExpiresAt: now,
    });
    expect(
      await users.activateByVerificationToken('verification-digest', now),
    ).toBe(false);
    expect(await users.isVerificationExpired('verification-digest', now)).toBe(
      true,
    );
    expect(
      (await users.findPendingByVerificationTokenHash('verification-digest'))
        ?.id,
    ).toBe(account.id);
    expect(
      await users.findPendingByVerificationTokenHash('superseded-digest'),
    ).toBeNull();
    expect((await users.findIdentityById(account.id))?.status).toBe(
      UserStatus.PendingVerification,
    );
  });

  it('replaces reset links only when the original password still matches', async () => {
    const now = new Date();
    const account = await localUser({
      resetTokenHash: 'old-reset',
      resetExpiresAt: new Date(now.getTime() + 60_000),
    });
    expect(
      await users.replaceResetToken(
        account.id,
        'stale-password-hash',
        'new-reset',
        new Date(now.getTime() + 3_600_000),
      ),
    ).toBe(false);
    expect(await users.findByResetToken('old-reset', now)).not.toBeNull();
    expect(
      await users.replaceResetToken(
        account.id,
        'old-password-hash',
        'new-reset',
        new Date(now.getTime() + 3_600_000),
      ),
    ).toBe(true);
    expect(await users.findByResetToken('old-reset', now)).toBeNull();
    expect((await users.findByResetToken('new-reset', now))?.id).toBe(
      account.id,
    );
  });

  it('atomically consumes a reset, activates a pending account, retains the chosen role, and increments authVersion', async () => {
    const now = new Date();
    const account = await localUser({
      role: UserRole.Client,
      status: UserStatus.PendingVerification,
      verificationTokenHash: 'verification-digest',
      verificationExpiresAt: new Date(now.getTime() + 86_400_000),
      resetTokenHash: 'reset-digest',
      resetExpiresAt: new Date(now.getTime() + 3_600_000),
    });
    const reset = await users.consumeResetToken(
      'reset-digest',
      now,
      'new-password-hash',
    );
    expect(reset).toMatchObject({
      id: account.id,
      status: UserStatus.Active,
      role: UserRole.Client,
      passwordHash: 'new-password-hash',
      authVersion: 1,
    });
    expect(
      await users.consumeResetToken('reset-digest', now, 'attacker-hash'),
    ).toBeNull();
    const raw = await userModel.collection.findOne({ _id: account._id });
    expect(raw?.emailVerifiedAt).toEqual(now);
    for (const key of [
      'verificationTokenHash',
      'verificationExpiresAt',
      'resetTokenHash',
      'resetExpiresAt',
    ])
      expect(raw).not.toHaveProperty(key);
  });

  it('rejects expired resets at the exact boundary and refuses resets for suspended accounts', async () => {
    const now = new Date();
    const expired = await localUser({
      resetTokenHash: 'expired-reset',
      resetExpiresAt: now,
    });
    const suspended = await localUser({
      status: UserStatus.Suspended,
      resetTokenHash: 'suspended-reset',
      resetExpiresAt: new Date(now.getTime() + 60_000),
    });
    expect(await users.findByResetToken('expired-reset', now)).toBeNull();
    expect(
      await users.consumeResetToken('expired-reset', now, 'new-hash'),
    ).toBeNull();
    expect(await users.findByResetToken('suspended-reset', now)).toBeNull();
    expect(
      await users.consumeResetToken('suspended-reset', now, 'new-hash'),
    ).toBeNull();
    expect((await users.findIdentityById(expired.id))?.passwordHash).toBe(
      'old-password-hash',
    );
    expect((await users.findIdentityById(suspended.id))?.status).toBe(
      UserStatus.Suspended,
    );
  });

  it('allows only one concurrent reset consumer', async () => {
    const now = new Date();
    const account = await localUser({
      resetTokenHash: 'reset-digest',
      resetExpiresAt: new Date(now.getTime() + 60_000),
    });
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        users.consumeResetToken('reset-digest', now, `new-hash-${index}`),
      ),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect((await users.findIdentityById(account.id))?.authVersion).toBe(1);
  });

  it('uses a password CAS for concurrent changes and invalidates outstanding reset links', async () => {
    const account = await localUser({
      resetTokenHash: 'reset-digest',
      resetExpiresAt: new Date(Date.now() + 60_000),
    });
    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        users.changePasswordIfCurrent(
          account.id,
          'old-password-hash',
          `new-hash-${index}`,
        ),
      ),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const saved = await users.findIdentityById(account.id);
    expect(saved?.authVersion).toBe(1);
    expect(saved?.passwordHash).not.toBe('old-password-hash');
    expect(await users.findByResetToken('reset-digest', new Date())).toBeNull();
  });

  it('allows only one concurrent refresh-token rotation', async () => {
    await session('session-1');
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        sessions.rotate(
          'session-1',
          'old-refresh-hash',
          `new-refresh-hash-${index}`,
        ),
      ),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect((await sessions.find('session-1'))?.refreshHash).toMatch(
      /^new-refresh-hash-/,
    );
    expect(
      await sessions.rotate('session-1', 'old-refresh-hash', 'replay-hash'),
    ).toBe(false);
  });

  it('revokes other sessions, keeps the current session at the new authVersion, and removes pending challenges', async () => {
    await Promise.all([
      session('current'),
      session('other'),
      session('foreign', 'other-user'),
    ]);
    await sessions.createChallenge({
      _id: 'pending-mfa',
      userId: 'user-1',
      authVersion: 0,
      method: 'password',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await sessions.revokeAll('user-1', 'current', 4);
    expect(await sessions.find('current')).toMatchObject({
      authVersion: 4,
      refreshHash: 'old-refresh-hash',
    });
    expect(await sessions.find('other')).toBeNull();
    expect(await sessions.find('foreign')).not.toBeNull();
    expect(await sessions.findChallenge('pending-mfa')).toBeNull();
    expect(
      await connection!
        .db!.collection<{ _id: string; refreshHash?: string }>(
          sessionModel.collection.name,
        )
        .findOne({ _id: 'other' }),
    ).not.toHaveProperty('refreshHash');
    await sessions.revoke('current');
    expect(
      await sessions.rotate('current', 'old-refresh-hash', 'new-hash'),
    ).toBe(false);
  });

  it('grants exactly one email-send lease and rejects stale commit attempts', async () => {
    const now = Date.now();
    const leases = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        security.acquire('email-key', `lease-${index}`, now),
      ),
    );
    const winners = leases.filter((lease) => lease !== null);
    expect(winners).toHaveLength(1);
    expect(await security.commitEmail('email-key', 'wrong-owner', now)).toBe(
      false,
    );
    expect(
      await security.commitEmail('email-key', winners[0]!.leaseId!, now),
    ).toBe(true);
    const state = await security.read('email-key');
    expect(state?.events).toEqual([now]);
    expect(state?.nextAllowedAt).toBe(now + 60_000);
    expect(state).not.toHaveProperty('leaseId');
  });

  it('starts an initial verification cooldown without counting an hourly resend', async () => {
    const now = Date.now();
    await security.seedEmailCooldown('initial-email-key', now);
    const state = await security.read('initial-email-key');
    expect(state?.nextAllowedAt).toBe(now + 60000);
    expect(state?.events).toEqual([]);
  });

  it('does not count a failed email attempt or alter the previous cooldown when releasing its reservation', async () => {
    const now = Date.now();
    await security.acquire('email-key', 'successful', now);
    await security.commitEmail('email-key', 'successful', now);
    await security.acquire('email-key', 'failed-send', now + 61_000);
    await security.release('email-key', 'failed-send');
    expect(await security.read('email-key')).toMatchObject({
      events: [now],
      nextAllowedAt: now + 60_000,
      leaseUntil: 0,
    });
    expect(
      await security.acquire('email-key', 'retry', now + 61_000),
    ).not.toBeNull();
  });

  it('sets the failed-attempt lock to fifteen minutes after the fifth failure', async () => {
    const now = Date.now();
    for (let index = 0; index < 5; index++)
      await security.failure('login-key', now + index * 60_000);
    const state = await security.read('login-key');
    expect(state?.events).toHaveLength(5);
    expect(state?.blockedUntil).toBe(now + 4 * 60_000 + 15 * 60_000);
    await security.clear('login-key');
    expect(await security.read('login-key')).toBeNull();
  });

  it('never lowers an already claimed TOTP step when a stale authenticator record is saved', async () => {
    await mfa.saveTotp('user-1', { secret: 'sealed-secret', confirmed: true });
    expect(await mfa.claimTotpStep('user-1', 100)).toBe(true);
    await mfa.saveTotp('user-1', {
      secret: 'sealed-secret',
      confirmed: true,
      lastUsedStep: 1,
    });
    expect((await mfa.getTotp('user-1'))?.lastUsedStep).toBe(100);
    expect(await mfa.claimTotpStep('user-1', 100)).toBe(false);
    expect(await mfa.claimTotpStep('user-1', 101)).toBe(true);
  });

  it('makes TOTP steps and recovery codes single-use across parallel requests', async () => {
    await mfa.saveTotp('user-1', { secret: 'sealed-secret', confirmed: true });
    const totp = await Promise.all(
      Array.from({ length: 6 }, () => mfa.claimTotpStep('user-1', 100)),
    );
    expect(totp.filter(Boolean)).toHaveLength(1);
    await mfa.saveRecoveryCodes('user-1', ['recovery-hash']);
    const recovery = await Promise.all(
      Array.from({ length: 6 }, () =>
        mfa.consumeRecoveryCode('user-1', 'recovery-hash'),
      ),
    );
    expect(recovery.filter(Boolean)).toHaveLength(1);
    expect(await mfa.countRecoveryCodes('user-1')).toBe(0);
  });

  it('treats absent array fields in aggregation-upserted MFA rows as empty and atomically counts failures', async () => {
    await rawMfa.insertOne({
      _id: 'partial-mfa',
      totp: { secret: 'sealed-secret', confirmed: true },
    });
    expect(await mfa.countRecoveryCodes('partial-mfa')).toBe(0);
    expect(await mfa.countMfaFailures('partial-mfa', 900_000, Date.now())).toBe(
      0,
    );
    const now = Date.now();
    const counts = await Promise.all(
      Array.from({ length: 6 }, () =>
        mfa.recordMfaFailure('parallel-attempts', 900_000, now),
      ),
    );
    expect(counts.sort((left, right) => left - right)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(await mfa.countMfaFailures('parallel-attempts', 900_000, now)).toBe(
      6,
    );
  });

  it('supports the first-party MFA verifier with encrypted secrets, replay prevention, and single-use recovery codes', async () => {
    let clock = Math.floor(Date.now() / 30_000) * 30_000 + 1000;
    const storage = new AuthenticationStorage();
    storage.registerSource({ mfa });
    const verifier = new MfaService(storage, {
      mfa: {
        encryption: { keys: [Buffer.alloc(32, 7)] },
        issuer: 'DevSync Test',
        maxAttempts: 5,
        lockoutWindow: '15m',
        recoveryCodes: 2,
        now: () => clock,
      },
    });
    const enrollment = await verifier.enroll('user-1', 'test@example.com');
    const stored = await mfa.getTotp('user-1');
    expect(stored?.secret).toMatch(/^v1\./);
    expect(stored?.secret).not.toBe(enrollment.secret);
    expect(
      await verifier.confirm('user-1', totpCode(enrollment.secret, clock)),
    ).toBe(true);
    expect(await verifier.isEnrolled('user-1')).toBe(true);
    clock += 30_000;
    const code = totpCode(enrollment.secret, clock);
    expect(await verifier.verifyTotp('user-1', code)).toBe(true);
    expect(await verifier.verifyTotp('user-1', code)).toBe(false);
    const recovery = await verifier.generateRecoveryCodes('user-1');
    expect(await verifier.verifyRecoveryCode('user-1', recovery[0]!)).toBe(
      true,
    );
    expect(await verifier.verifyRecoveryCode('user-1', recovery[0]!)).toBe(
      false,
    );
    expect(await verifier.remainingRecoveryCodes('user-1')).toBe(1);
  });
});

// Independent RFC 6238 test oracle; production TOTP remains first-party Nest.
function totpCode(base32: string, now: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = base32
    .split('')
    .map((character) =>
      alphabet.indexOf(character).toString(2).padStart(5, '0'),
    )
    .join('');
  const key = Buffer.from(
    Array.from({ length: Math.floor(bits.length / 8) }, (_, index) =>
      Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2),
    ),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  return String(
    (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000,
  ).padStart(6, '0');
}
