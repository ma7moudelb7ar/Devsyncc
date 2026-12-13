import { createHash, randomUUID } from 'node:crypto';
import { HttpException, Module, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthModule } from '../src/auth/auth.module.js';
import { GoogleIdentityVerifier } from '../src/auth/google/google-identity.verifier.js';
import { MongoMfaStore } from '../src/auth/security/mfa-store.js';
import {
  RateLimitService,
  type EmailTicket,
} from '../src/auth/security/rate-limit.service.js';
import {
  SessionRepository,
  type AuthChallenge,
  type AuthSession,
} from '../src/auth/session/session.repository.js';
import { MailService } from '../src/mail/mail.service.js';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
  type PublicUser,
} from '../src/users/user.schema.js';
import { UsersModule } from '../src/users/users.module.js';
import {
  UsersRepository,
  type PendingUserInput,
} from '../src/users/users.repository.js';

type StoredIdentity = IdentityUser & {
  resetTokenHash?: string;
  resetExpiresAt?: Date;
  verificationTokenHash?: string;
  verificationExpiresAt?: Date;
  emailVerifiedAt?: Date;
};

class MemoryIdentities {
  readonly records = new Map<string, StoredIdentity>();
  private nextId = 1;

  add(input: Omit<StoredIdentity, 'id'>): StoredIdentity {
    const identity = {
      ...input,
      id: (this.nextId++).toString(16).padStart(24, '0'),
    };
    this.records.set(identity.id, identity);
    return { ...identity };
  }
  async findIdentityByEmail(email: string): Promise<IdentityUser | null> {
    const identity = [...this.records.values()].find(
      (user) => user.email === email.toLowerCase(),
    );
    return identity ? { ...identity } : null;
  }
  async findIdentityById(id: string): Promise<IdentityUser | null> {
    const identity = this.records.get(id);
    return identity ? { ...identity } : null;
  }
  async existsByEmail(email: string): Promise<boolean> {
    return Boolean(await this.findIdentityByEmail(email));
  }
  async createPending(input: PendingUserInput): Promise<PublicUser> {
    if (await this.existsByEmail(input.email)) throw { code: 11000 };
    const user = this.add({
      ...input,
      role: input.role!,
      status: UserStatus.PendingVerification,
      provider: 'password',
      accountType: 'User',
      authVersion: 0,
      twoFactorEnabled: false,
    });
    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role!,
      status: user.status,
    };
  }
  async replaceVerificationToken(
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const user = this.records.get(id);
    if (
      !user ||
      user.provider !== 'password' ||
      user.status !== UserStatus.PendingVerification
    )
      return false;
    user.verificationTokenHash = tokenHash;
    user.verificationExpiresAt = expiresAt;
    return true;
  }
  async activateByVerificationToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const user = [...this.records.values()].find(
      (entry) =>
        entry.verificationTokenHash === tokenHash &&
        entry.status === UserStatus.PendingVerification &&
        entry.verificationExpiresAt &&
        entry.verificationExpiresAt > now,
    );
    if (!user) return false;
    user.status = UserStatus.Active;
    user.emailVerifiedAt = now;
    delete user.verificationTokenHash;
    delete user.verificationExpiresAt;
    return true;
  }
  async isVerificationExpired(tokenHash: string, now: Date): Promise<boolean> {
    return [...this.records.values()].some(
      (user) =>
        user.verificationTokenHash === tokenHash &&
        user.status === UserStatus.PendingVerification &&
        user.verificationExpiresAt &&
        user.verificationExpiresAt <= now,
    );
  }
  async replaceResetToken(
    id: string,
    oldHash: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const user = this.records.get(id);
    if (
      !user ||
      user.passwordHash !== oldHash ||
      ![UserStatus.Active, UserStatus.PendingVerification].includes(user.status)
    )
      return false;
    user.resetTokenHash = tokenHash;
    user.resetExpiresAt = expiresAt;
    return true;
  }
  async findByResetToken(
    tokenHash: string,
    now: Date,
  ): Promise<IdentityUser | null> {
    const user = [...this.records.values()].find(
      (entry) =>
        entry.provider === 'password' &&
        entry.resetTokenHash === tokenHash &&
        entry.resetExpiresAt &&
        entry.resetExpiresAt > now &&
        [UserStatus.Active, UserStatus.PendingVerification].includes(
          entry.status,
        ),
    );
    return user ? { ...user } : null;
  }
  async consumeResetToken(
    tokenHash: string,
    now: Date,
    passwordHash: string,
  ): Promise<IdentityUser | null> {
    const candidate = await this.findByResetToken(tokenHash, now);
    if (!candidate) return null;
    const user = this.records.get(candidate.id)!;
    if (user.resetTokenHash !== tokenHash) return null;
    user.passwordHash = passwordHash;
    user.authVersion++;
    user.status = UserStatus.Active;
    user.emailVerifiedAt = now;
    delete user.resetTokenHash;
    delete user.resetExpiresAt;
    delete user.verificationTokenHash;
    delete user.verificationExpiresAt;
    return { ...user };
  }
  async changePasswordIfCurrent(
    id: string,
    oldHash: string,
    passwordHash: string,
  ): Promise<boolean> {
    const user = this.records.get(id);
    if (
      !user ||
      user.passwordHash !== oldHash ||
      user.provider !== 'password' ||
      ![UserStatus.Active, UserStatus.Suspended].includes(user.status)
    )
      return false;
    user.passwordHash = passwordHash;
    user.authVersion++;
    delete user.resetTokenHash;
    delete user.resetExpiresAt;
    return true;
  }
  async deleteIdentityIfUnchanged(
    id: string,
    version: number,
  ): Promise<boolean> {
    const user = this.records.get(id);
    if (
      !user ||
      user.authVersion !== version ||
      user.status !== UserStatus.Active ||
      user.accountType !== 'User'
    )
      return false;
    return this.records.delete(id);
  }
}

class MemorySessions {
  readonly records = new Map<string, AuthSession>();
  readonly challenges = new Map<string, AuthChallenge>();
  async create(session: AuthSession) {
    this.records.set(session._id, { ...session });
  }
  async find(id: string): Promise<AuthSession | null> {
    const session = this.records.get(id);
    return session && !session.revokedAt && session.expiresAt > new Date()
      ? { ...session }
      : null;
  }
  async rotate(id: string, oldHash: string, newHash: string): Promise<boolean> {
    const session = this.records.get(id);
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.refreshHash !== oldHash ||
      oldHash === newHash
    )
      return false;
    session.refreshHash = newHash;
    return true;
  }
  async revoke(id: string) {
    const session = this.records.get(id);
    if (session) {
      session.revokedAt = new Date();
      session.refreshHash = '';
    }
  }
  async revokeAll(userId: string, except?: string, version?: number) {
    for (const session of this.records.values()) {
      if (session.userId !== userId) continue;
      if (session._id !== except) await this.revoke(session._id);
      else if (version !== undefined && !session.revokedAt)
        session.authVersion = version;
    }
    for (const [id, challenge] of this.challenges)
      if (challenge.userId === userId) this.challenges.delete(id);
  }
  async createChallenge(challenge: AuthChallenge) {
    this.challenges.set(challenge._id, { ...challenge });
  }
  async findChallenge(id: string): Promise<AuthChallenge | null> {
    const challenge = this.challenges.get(id);
    return challenge && challenge.expiresAt > new Date()
      ? { ...challenge }
      : null;
  }
  async consumeChallenge(id: string): Promise<boolean> {
    return Boolean(await this.findChallenge(id)) && this.challenges.delete(id);
  }
  async purgeUser(userId: string) {
    for (const [id, session] of this.records)
      if (session.userId === userId) this.records.delete(id);
    for (const [id, challenge] of this.challenges)
      if (challenge.userId === userId) this.challenges.delete(id);
  }
}

// The HTTP boundary uses real password/session/JWT services while replacing
// persistence and external delivery. Persistent Mongo query semantics have
// separate repository tests; this fake reproduces their CAS and expiry rules.
class MemoryLimits {
  private readonly email = new Map<
    string,
    { events: number[]; nextAllowedAt: number; leaseId?: string }
  >();
  private readonly failures = new Map<string, number[]>();
  async markVerificationEmailSent(email: string) {
    this.email.set(`resend-verification:${email}`, {
      events: [],
      nextAllowedAt: Date.now() + 60000,
    });
  }
  async reserveEmail(scope: string, email: string): Promise<EmailTicket> {
    const key = `${scope}:${email}`;
    const state = this.email.get(key) ?? { events: [], nextAllowedAt: 0 };
    state.events = state.events.filter((at) => at > Date.now() - 3_600_000);
    if (
      state.leaseId ||
      state.nextAllowedAt > Date.now() ||
      state.events.length >= 5
    ) {
      throw new HttpException({ code: 'EMAIL_COOLDOWN' }, 429);
    }
    state.leaseId = randomUUID();
    this.email.set(key, state);
    return { key, leaseId: state.leaseId };
  }
  async commitEmail(ticket: EmailTicket) {
    const state = this.email.get(ticket.key)!;
    if (state.leaseId !== ticket.leaseId) throw new Error('Lease mismatch');
    state.events.push(Date.now());
    state.nextAllowedAt = Date.now() + 60_000;
    delete state.leaseId;
  }
  async rollbackEmail(ticket: EmailTicket) {
    const state = this.email.get(ticket.key);
    if (state?.leaseId === ticket.leaseId) delete state.leaseId;
  }
  async assertNotBlocked(scope: string, identity: string) {
    const events = (this.failures.get(`${scope}:${identity}`) ?? []).filter(
      (at) => at > Date.now() - 900_000,
    );
    if (events.length >= 5)
      throw new HttpException({ code: 'TOO_MANY_ATTEMPTS' }, 429);
  }
  async recordFailure(scope: string, identity: string) {
    const key = `${scope}:${identity}`;
    this.failures.set(key, [
      ...(this.failures.get(key) ?? []).filter(
        (at) => at > Date.now() - 900_000,
      ),
      Date.now(),
    ]);
  }
  async clearFailures(scope: string, identity: string) {
    this.failures.delete(`${scope}:${identity}`);
  }
}

@Module({
  providers: [
    { provide: UsersRepository, useValue: {} },
    { provide: SessionRepository, useValue: {} },
    { provide: MongoMfaStore, useValue: {} },
  ],
  exports: [UsersRepository, SessionRepository, MongoMfaStore],
})
class IdentityTestUsersModule {}

type LoginReply = {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
};

describe('Identity lifecycle across HTTP endpoints', () => {
  let app: INestApplication<App>;
  let users: MemoryIdentities;
  let sessions: MemorySessions;
  let encodedPassword: string;
  let mail: {
    enqueue: ReturnType<typeof vi.fn>;
    sendVerificationEmail: ReturnType<typeof vi.fn>;
    sendPasswordResetEmail: ReturnType<typeof vi.fn>;
    sendGoogleSignInReminder: ReturnType<typeof vi.fn>;
    sendPasswordChangedEmail: ReturnType<typeof vi.fn>;
    sendAccountDeletedEmail: ReturnType<typeof vi.fn>;
  };
  let mfaStore: { deleteUser: ReturnType<typeof vi.fn> };

  beforeAll(async () => {
    encodedPassword = await hash('OriginalPass9', 4);
  });
  beforeEach(async () => {
    users = new MemoryIdentities();
    sessions = new MemorySessions();
    mail = {
      // Inline executor isolates delivery/state rules; real async dispatch is tested separately.
      enqueue: vi.fn(async (_kind, operation: () => Promise<void>) =>
        operation(),
      ),
      sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendGoogleSignInReminder: vi.fn().mockResolvedValue(undefined),
      sendPasswordChangedEmail: vi.fn().mockResolvedValue(undefined),
      sendAccountDeletedEmail: vi.fn().mockResolvedValue(undefined),
    };
    mfaStore = { deleteUser: vi.fn().mockResolvedValue(undefined) };
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              SALT_ROUND: 4,
              APP_URL: 'http://localhost:5000',
              EMAIL: 'sender@gmail.com',
              PASSWORD: 'test-app-password',
              SIGNATURE_USER_TOKEN: 'test-user-secret',
              SIGNATURE_ADMIN_TOKEN: 'test-admin-secret',
              REFRESH_SIGNATURE_USER_TOKEN: 'test-user-refresh-secret',
              REFRESH_SIGNATURE_ADMIN_TOKEN: 'test-admin-refresh-secret',
              BEARER_USER: 'UserScheme',
              BEARER_ADMIN: 'AdminScheme',
              WEB_CLIENT_ID: 'test-client.apps.googleusercontent.com',
            }),
          ],
        }),
        AuthModule,
      ],
    })
      .overrideModule(UsersModule)
      .useModule(IdentityTestUsersModule)
      .overrideProvider(UsersRepository)
      .useValue(users)
      .overrideProvider(SessionRepository)
      .useValue(sessions)
      .overrideProvider(MongoMfaStore)
      .useValue(mfaStore)
      .overrideProvider(RateLimitService)
      .useValue(new MemoryLimits())
      .overrideProvider(MailService)
      .useValue(mail)
      .overrideProvider(GoogleIdentityVerifier)
      .useValue({
        verify: vi
          .fn()
          .mockRejectedValue(
            new Error('No Google requests allowed in HTTP tests'),
          ),
      })
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    await app.init();
  });
  afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function seed(overrides: Partial<StoredIdentity> = {}) {
    return users.add({
      fullName: 'Sara Hassan',
      email: 'sara@example.com',
      role: UserRole.Developer,
      status: UserStatus.Active,
      provider: 'password',
      accountType: 'User',
      passwordHash: encodedPassword,
      authVersion: 0,
      twoFactorEnabled: false,
      termsAcceptedAt: new Date(),
      ...overrides,
    });
  }
  function login(email = 'sara@example.com', password = 'OriginalPass9') {
    return request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
  }
  async function signedIn(email = 'sara@example.com'): Promise<LoginReply> {
    return (await login(email).expect(200)).body as LoginReply;
  }
  function me(accessToken: string) {
    return request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
  }
  function refresh(refreshToken: string) {
    return request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken });
  }
  function emailedToken(kind: 'reset' | 'verification'): string {
    const send =
      kind === 'reset'
        ? mail.sendPasswordResetEmail
        : mail.sendVerificationEmail;
    const call = send.mock.calls[send.mock.calls.length - 1]! as [
      string,
      string,
    ];
    return new URL(call[1]).searchParams.get('token')!;
  }

  it('logs in with normalized email, authenticates me, and returns no stored secrets', async () => {
    seed();
    const reply = await login(' SARA@example.com ').expect(200);
    expect(reply.body).toMatchObject({
      code: 'LOGIN_SUCCESS',
      tokenType: 'Bearer',
      nextAction: 'user-dashboard',
      user: { permissions: 'full' },
    });
    expect(reply.body.accessToken).toBeTruthy();
    expect(reply.body.refreshToken).toBeTruthy();
    expect((await me(reply.body.accessToken).expect(200)).body.user.email).toBe(
      'sara@example.com',
    );
    expect(JSON.stringify(reply.body)).not.toContain(encodedPassword);
    expect(JSON.stringify(reply.body)).not.toContain('passwordHash');
  });

  it('rotates immediately, rejects the old refresh token, and revokes that session family on replay', async () => {
    seed();
    const first = await signedIn();
    const rotated = await refresh(first.refreshToken).expect(200);
    expect(rotated.body.refreshToken).not.toBe(first.refreshToken);
    await me(rotated.body.accessToken).expect(200);
    await refresh(first.refreshToken).expect(401);
    await refresh(rotated.body.refreshToken).expect(401);
    await me(rotated.body.accessToken).expect(401);
  });

  it('logs out only the current device, while another device remains authenticated', async () => {
    seed();
    const first = await signedIn();
    const second = await signedIn();
    const logout = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .send({ refreshToken: first.refreshToken })
      .expect(200);
    expect(logout.body).toMatchObject({
      code: 'LOGOUT_SUCCESS',
      clearDeviceData: true,
    });
    await me(first.accessToken).expect(401);
    await refresh(first.refreshToken).expect(401);
    await me(second.accessToken).expect(200);
    await request(app.getHttpServer())
      .post('/auth/logout')
      .send({})
      .expect(200);
  });

  it('denies unverified login without issuing tokens', async () => {
    seed({ status: UserStatus.PendingVerification });
    const reply = await login().expect(403);
    expect(reply.body).toMatchObject({
      code: 'EMAIL_NOT_VERIFIED',
      nextAction: 'resend-verification',
    });
    expect(reply.body.accessToken).toBeUndefined();
    expect(sessions.records.size).toBe(0);
  });

  it('returns restricted access and suspension information for a suspended account', async () => {
    seed({
      status: UserStatus.Suspended,
      suspension: { reason: 'Review', message: 'Contact support' },
    });
    const reply = await login().expect(200);
    expect(reply.body.user).toMatchObject({
      permissions: 'limited',
      status: 'Suspended',
      suspension: { reason: 'Review' },
    });
    await request(app.getHttpServer())
      .get('/auth/delete-account/eligibility')
      .set('Authorization', `Bearer ${reply.body.accessToken}`)
      .expect(403);
  });

  it('uses admin routing and account-specific token keys', async () => {
    seed({ accountType: 'Admin' });
    const admin = await login().expect(200);
    expect(admin.body.nextAction).toBe('admin-dashboard');
    const payload = JSON.parse(
      Buffer.from(
        (admin.body.accessToken as string).split('.')[1]!,
        'base64url',
      ).toString('utf8'),
    ) as { kind: string };
    expect(payload.kind).toBe('Admin');
    await me(admin.body.accessToken).expect(200);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `AdminScheme ${admin.body.accessToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `UserScheme ${admin.body.accessToken}`)
      .expect(401);
  });

  it('returns the same error for an unknown email and a wrong password', async () => {
    seed();
    const unknown = await login('unknown@example.com').expect(401);
    const wrong = await login('sara@example.com', 'WrongPassword9').expect(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('blocks the sixth login attempt after five wrong passwords', async () => {
    seed();
    for (let count = 0; count < 5; count++)
      await login('sara@example.com', 'WrongPassword9').expect(401);
    const blocked = await login().expect(429);
    expect(blocked.body.code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('resets the password once and invalidates every existing device and refresh token', async () => {
    const identity = seed();
    const first = await signedIn();
    const second = await signedIn();
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .expect(200);
    const token = emailedToken('reset');
    const resetUrl = new URL(mail.sendPasswordResetEmail.mock.lastCall![1]);
    expect(resetUrl.pathname).toBe('/reset-password');
    await request(app.getHttpServer())
      .get(`${resetUrl.pathname}${resetUrl.search}`)
      .expect('Content-Type', /text\/html/)
      .expect(200);
    const inspect = await request(app.getHttpServer())
      .get(`/auth/reset-password?token=${token}`)
      .expect(200);
    expect(inspect.body.code).toBe('PASSWORD_RESET_LINK_VALID');
    const reset = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({
        token,
        newPassword: 'ChangedPass9',
        confirmNewPassword: 'ChangedPass9',
      })
      .expect(200);
    expect(reset.body.code).toBe('PASSWORD_RESET_SUCCESS');
    await me(first.accessToken).expect(401);
    await me(second.accessToken).expect(401);
    await refresh(first.refreshToken).expect(401);
    await refresh(second.refreshToken).expect(401);
    await login().expect(401);
    await login(identity.email, 'ChangedPass9').expect(200);
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({
        token,
        newPassword: 'AnotherPass9',
        confirmNewPassword: 'AnotherPass9',
      })
      .expect(400);
    expect(mail.sendPasswordChangedEmail).toHaveBeenCalledWith(identity.email);
  });

  it('activates a pending account when its reset link is consumed, invalidating the old verification link', async () => {
    const verificationToken = 'a'.repeat(64);
    const identity = seed({
      status: UserStatus.PendingVerification,
      verificationTokenHash: createHash('sha256')
        .update(verificationToken)
        .digest('hex'),
      verificationExpiresAt: new Date(Date.now() + 86_400_000),
    });
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: identity.email })
      .expect(200);
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({
        token: emailedToken('reset'),
        newPassword: 'ChangedPass9',
        confirmNewPassword: 'ChangedPass9',
      })
      .expect(200);
    await login(identity.email, 'ChangedPass9').expect(200);
    await request(app.getHttpServer())
      .get(`/auth/verify-email?token=${verificationToken}`)
      .expect(400);
  });

  it('keeps only the initiating session after changing a password, including that session refresh', async () => {
    seed();
    const current = await signedIn();
    const other = await signedIn();
    const change = await request(app.getHttpServer())
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${current.accessToken}`)
      .send({
        currentPassword: 'OriginalPass9',
        newPassword: 'ChangedPass9',
        confirmNewPassword: 'ChangedPass9',
      })
      .expect(200);
    expect(change.body.code).toBe('PASSWORD_CHANGED');
    await me(current.accessToken).expect(200);
    await me(other.accessToken).expect(401);
    await refresh(other.refreshToken).expect(401);
    await refresh(current.refreshToken).expect(200);
    await login().expect(401);
    await login('sara@example.com', 'ChangedPass9').expect(200);
  });

  it('permanently deletes identity, invalidates all devices, and permits email reuse', async () => {
    const user = seed();
    const first = await signedIn();
    const second = await signedIn();
    const eligibility = await request(app.getHttpServer())
      .get('/auth/delete-account/eligibility')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
    expect(eligibility.body.canDelete).toBe(true);
    const deleted = await request(app.getHttpServer())
      .delete('/auth/account')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .send({ currentPassword: 'OriginalPass9', confirmDeletion: true })
      .expect(200);
    expect(deleted.body.code).toBe('ACCOUNT_DELETED');
    expect(users.records.size).toBe(0);
    expect(sessions.records.size).toBe(0);
    expect(mfaStore.deleteUser).toHaveBeenCalledWith(user.id);
    await me(first.accessToken).expect(401);
    await me(second.accessToken).expect(401);
    await refresh(first.refreshToken).expect(401);
    await refresh(second.refreshToken).expect(401);
    await login().expect(401);
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        fullName: 'Sara Again',
        email: user.email,
        password: 'NewAccountPass9',
        confirmPassword: 'NewAccountPass9',
        role: 'Client',
        acceptTerms: true,
      })
      .expect(201);
    expect(users.records.size).toBe(1);
    expect([...users.records.keys()][0]).not.toBe(user.id);
    expect(mail.sendAccountDeletedEmail).toHaveBeenCalledWith(user.email);
  });

  it('enforces the deletion confirmation and password without affecting login attempts', async () => {
    seed();
    const current = await signedIn();
    await request(app.getHttpServer())
      .delete('/auth/account')
      .set('Authorization', `Bearer ${current.accessToken}`)
      .send({ currentPassword: 'OriginalPass9', confirmDeletion: false })
      .expect(400);
    for (let count = 0; count < 5; count++) {
      await request(app.getHttpServer())
        .delete('/auth/account')
        .set('Authorization', `Bearer ${current.accessToken}`)
        .send({ currentPassword: 'WrongPass9', confirmDeletion: true })
        .expect(400);
    }
    await request(app.getHttpServer())
      .delete('/auth/account')
      .set('Authorization', `Bearer ${current.accessToken}`)
      .send({ currentPassword: 'OriginalPass9', confirmDeletion: true })
      .expect(429);
    await login().expect(200);
    expect(users.records.size).toBe(1);
  });

  it('resends neutrally, enforces cooldown, and replaces only the previous pending link', async () => {
    const oldToken = 'a'.repeat(64);
    seed({
      status: UserStatus.PendingVerification,
      verificationTokenHash: createHash('sha256')
        .update(oldToken)
        .digest('hex'),
      verificationExpiresAt: new Date(Date.now() + 86_400_000),
    });
    const pending = await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: 'SARA@example.com' })
      .expect(200);
    const unknown = await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: 'unknown@example.com' })
      .expect(200);
    expect(pending.body).toEqual(unknown.body);
    expect(mail.sendVerificationEmail).toHaveBeenCalledTimes(1);
    await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: 'sara@example.com' })
      .expect(429);
    await request(app.getHttpServer())
      .get(`/auth/verify-email?token=${oldToken}`)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/auth/verify-email?token=${emailedToken('verification')}`)
      .expect(200);
  });

  it('preserves the old verification link and releases resend usage when dispatch rejects the request', async () => {
    const oldToken = 'a'.repeat(64);
    seed({
      status: UserStatus.PendingVerification,
      verificationTokenHash: createHash('sha256')
        .update(oldToken)
        .digest('hex'),
      verificationExpiresAt: new Date(Date.now() + 86_400_000),
    });
    mail.enqueue.mockRejectedValueOnce(new Error('Dispatch is unavailable'));
    const failed = await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: 'sara@example.com' })
      .expect(503);
    expect(failed.body.code).toBe('VERIFICATION_RESEND_DELIVERY_FAILED');
    await request(app.getHttpServer())
      .get(`/auth/verify-email?token=${oldToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: 'sara@example.com' })
      .expect(200);
  });
});
