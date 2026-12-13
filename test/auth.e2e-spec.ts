import { createHash } from 'node:crypto';
import { Module, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcrypt';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AuthModule } from '../src/auth/auth.module.js';
import { MailService } from '../src/mail/mail.service.js';
import { UsersModule } from '../src/users/users.module.js';
import { UsersRepository } from '../src/users/users.repository.js';
import { GoogleIdentityVerifier } from '../src/auth/google/google-identity.verifier.js';
import { RateLimitService } from '../src/auth/security/rate-limit.service.js';
import { TwoFactorService } from '../src/auth/security/two-factor.service.js';
import { SessionService } from '../src/auth/session/session.service.js';

type PendingAccount = {
  fullName: string;
  email: string;
  role: 'Developer' | 'Client';
  passwordHash: string;
  termsAcceptedAt: Date;
  verificationTokenHash?: string;
  verificationExpiresAt?: Date;
};

type StoredAccount = PendingAccount & {
  id: string;
  status: 'Pending Verification' | 'Active';
  emailVerifiedAt?: Date;
};

// A deterministic persistence boundary keeps HTTP tests off the configured
// database. Production Mongoose queries and schema have separate unit tests.
class InMemoryUsersRepository {
  readonly accounts = new Map<string, StoredAccount>();

  async existsByEmail(email: string): Promise<boolean> {
    return this.accounts.has(email.toLowerCase());
  }

  async createPending(input: PendingAccount) {
    const email = input.email.toLowerCase();
    if (this.accounts.has(email)) {
      throw { code: 11000, keyPattern: { email: 1 }, keyValue: { email } };
    }

    const account: StoredAccount = {
      ...input,
      id: String(this.accounts.size + 1),
      email,
      status: 'Pending Verification',
    };
    this.accounts.set(email, account);
    return {
      id: account.id,
      fullName: account.fullName,
      email: account.email,
      role: account.role,
      status: account.status,
    };
  }

  async activateByVerificationToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const account = [...this.accounts.values()].find(
      (candidate) =>
        candidate.verificationTokenHash === tokenHash &&
        candidate.status === 'Pending Verification' &&
        candidate.verificationExpiresAt !== undefined &&
        candidate.verificationExpiresAt > now,
    );
    if (!account) return false;

    account.status = 'Active';
    account.emailVerifiedAt = now;
    delete account.verificationTokenHash;
    delete account.verificationExpiresAt;
    return true;
  }

  async isVerificationExpired(tokenHash: string, now: Date): Promise<boolean> {
    return [...this.accounts.values()].some(
      (account) =>
        account.verificationTokenHash === tokenHash &&
        account.status === 'Pending Verification' &&
        account.verificationExpiresAt !== undefined &&
        account.verificationExpiresAt <= now,
    );
  }
}

@Module({
  providers: [UsersRepository],
  exports: [UsersRepository],
})
class TestUsersModule {}

function registration(overrides: Record<string, unknown> = {}) {
  return {
    fullName: '  Sara Hassan  ',
    email: ' SARA@example.com ',
    password: 'StrongPass9',
    confirmPassword: 'StrongPass9',
    role: 'Developer',
    acceptTerms: true,
    ...overrides,
  };
}

describe('Registration and email verification (HTTP)', () => {
  let app: INestApplication<App>;
  let users: InMemoryUsersRepository;
  let sendVerificationEmail: ReturnType<
    typeof vi.fn<(email: string, verificationUrl: string) => Promise<void>>
  >;

  beforeEach(async () => {
    users = new InMemoryUsersRepository();
    sendVerificationEmail = vi.fn().mockResolvedValue(undefined);

    const moduleFixture = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              SALT_ROUND: 4,
              APP_URL: 'http://localhost:3000',
              EMAIL: 'sender@gmail.com',
              PASSWORD: 'test-app-password',
            }),
          ],
        }),
        AuthModule,
      ],
    })
      .overrideModule(UsersModule)
      .useModule(TestUsersModule)
      .overrideProvider(UsersRepository)
      .useValue(users)
      .overrideProvider(MailService)
      .useValue({
        sendVerificationEmail,
        enqueue: async (_kind: string, operation: () => Promise<void>) =>
          operation(),
      })
      .overrideProvider(SessionService)
      .useValue({})
      .overrideProvider(RateLimitService)
      .useValue({
        markVerificationEmailSent: vi.fn().mockResolvedValue(undefined),
      })
      .overrideProvider(TwoFactorService)
      .useValue({})
      .overrideProvider(GoogleIdentityVerifier)
      .useValue({})
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function storedAccount(): StoredAccount {
    const account = users.accounts.get('sara@example.com');
    expect(account).toBeDefined();
    return account!;
  }

  function emailedLink(): URL {
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    return new URL(sendVerificationEmail.mock.calls[0]![1]);
  }

  function verify(url: URL) {
    return request(app.getHttpServer()).get(url.pathname + url.search);
  }

  it.each(['Developer', 'Client'] as const)(
    'creates a pending %s with normalized fields, bcrypt and a private verification token',
    async (role) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-06T12:00:00.000Z'));

      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .set('Host', 'attacker.example')
        .send(registration({ role }))
        .expect(201);

      expect(response.body).toMatchObject({
        code: 'REGISTRATION_SUCCESS',
        message: {
          en: 'Your account was created. A verification link will arrive in your email shortly',
          ar: expect.any(String),
        },
        user: {
          fullName: 'Sara Hassan',
          email: 'sara@example.com',
          role,
          status: 'Pending Verification',
        },
        nextAction: 'verify-email',
      });
      expect(response.body.user.id).toBeTruthy();

      const account = storedAccount();
      expect(await bcrypt.compare('StrongPass9', account.passwordHash)).toBe(
        true,
      );
      expect(account.passwordHash).not.toBe('StrongPass9');
      expect(account.termsAcceptedAt).toEqual(new Date());

      const url = emailedLink();
      expect(url.origin).toBe('http://localhost:3000');
      expect(url.pathname).toBe('/auth/verify-email');
      const token = url.searchParams.get('token')!;
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(account.verificationTokenHash).toBe(
        createHash('sha256').update(token).digest('hex'),
      );
      expect(account.verificationExpiresAt).toEqual(
        new Date(Date.now() + 24 * 60 * 60 * 1000),
      );
      expect(sendVerificationEmail).toHaveBeenCalledWith(
        'sara@example.com',
        url.toString(),
      );

      const serialized = JSON.stringify(response.body);
      for (const secret of [
        'StrongPass9',
        account.passwordHash,
        account.verificationTokenHash!,
        token,
        'confirmPassword',
        'accessToken',
        'refreshToken',
      ]) {
        expect(serialized).not.toContain(secret);
      }
      expect(JSON.stringify(account)).not.toContain(token);
    },
  );

  it.each(['Pending Verification', 'Active'] as const)(
    'rejects a case-insensitive duplicate email for a %s account without sending again',
    async (status) => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration())
        .expect(201);
      if (status === 'Active') await verify(emailedLink()).expect(200);

      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration({ email: 'SARA@EXAMPLE.COM' }))
        .expect(409);

      expect(response.body.code).toBe('EMAIL_ALREADY_REGISTERED');
      expect(response.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'email',
            message: expect.objectContaining({
              en: 'This email is already registered',
              ar: expect.any(String),
            }),
          }),
        ]),
      );
      expect(users.accounts.size).toBe(1);
      expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    },
  );

  it('handles a database duplicate-key race after the email precheck', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(201);
    vi.spyOn(users, 'existsByEmail').mockResolvedValue(false);

    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(409);

    expect(response.body.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(users.accounts.size).toBe(1);
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
  });

  it('returns a bilingual error for every missing required field', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({})
      .expect(400);

    expect(response.body.code).toBe('VALIDATION_FAILED');
    for (const field of [
      'fullName',
      'email',
      'password',
      'confirmPassword',
      'role',
      'acceptTerms',
    ]) {
      expect(response.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field,
            code: expect.any(String),
            message: { en: expect.any(String), ar: expect.any(String) },
          }),
        ]),
      );
    }
    expect(users.accounts.size).toBe(0);
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['fullName', '  ', 'Full name is required'],
    ['fullName', 'A', 'Full name must be between 2 and 100 characters'],
    [
      'fullName',
      'A'.repeat(101),
      'Full name must be between 2 and 100 characters',
    ],
    ['email', '', 'Email is required'],
    ['email', 'not-an-email', 'Please enter a valid email address'],
    ['password', '', 'Password is required'],
    ['confirmPassword', '', 'Please confirm your password'],
    ['confirmPassword', 'OtherPass9', 'Passwords do not match'],
    ['role', '', 'Please choose your role'],
    ['role', 'Admin', 'Please choose your role'],
    ['role', ['Developer', 'Client'], 'Please choose your role'],
    ['acceptTerms', false, 'You must accept the Terms and Privacy Policy'],
    ['acceptTerms', 'true', 'You must accept the Terms and Privacy Policy'],
  ])('rejects invalid %s input %j', async (field, value, expectedMessage) => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration({ [field as string]: value }))
      .expect(400);

    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(response.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field,
          message: expect.objectContaining({ en: expectedMessage }),
        }),
      ]),
    );
    expect(users.accounts.size).toBe(0);
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it.each(['Aa1xxxx', 'lowercase9', 'UPPERCASE9', 'NoNumbersHere'])(
    'rejects a weak password %j',
    async (password) => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration({ password, confirmPassword: password }))
        .expect(400);

      expect(response.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'password',
            message: expect.objectContaining({
              en: 'Password must be at least 8 characters and include uppercase, lowercase and a number',
            }),
          }),
        ]),
      );
      expect(users.accounts.size).toBe(0);
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    },
  );

  it.each(['Aa1xxxxx', 'Aa1' + 'x'.repeat(69), 'Aa1' + 'ع'.repeat(34) + 'x'])(
    'accepts a valid password at its character or UTF-8 byte boundary',
    async (password) => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration({ password, confirmPassword: password }))
        .expect(201);

      expect(await bcrypt.compare(password, storedAccount().passwordHash)).toBe(
        true,
      );
    },
  );

  it.each(['Aa1' + 'x'.repeat(70), 'Aa1' + 'ع'.repeat(35)])(
    'rejects passwords over bcrypt’s 72-byte limit without truncation',
    async (password) => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration({ password, confirmPassword: password }))
        .expect(400);

      expect(response.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'password' }),
        ]),
      );
      expect(users.accounts.size).toBe(0);
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    },
  );

  it.each(['عل', 'A'.repeat(100)])(
    'accepts the full-name length boundary after trimming',
    async (fullName) => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration({ fullName: `  ${fullName}  ` }))
        .expect(201);

      expect(response.body.user.fullName).toBe(fullName);
    },
  );

  it('preserves password whitespace and requires an exact confirmation', async () => {
    const password = ' Aa1xxxx';
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration({ password, confirmPassword: password }))
      .expect(201);

    const { passwordHash } = storedAccount();
    expect(await bcrypt.compare(password, passwordHash)).toBe(true);
    expect(await bcrypt.compare(password.trim(), passwordHash)).toBe(false);
  });

  it('ignores privilege and credential fields supplied by the client', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send(
        registration({
          status: 'Active',
          isAdmin: true,
          passwordHash: 'attacker-controlled',
          verificationTokenHash: 'attacker-controlled',
        }),
      )
      .expect(201);

    expect(response.body.user.status).toBe('Pending Verification');
    expect(storedAccount()).not.toHaveProperty('isAdmin');
    expect(storedAccount().passwordHash).not.toBe('attacker-controlled');
    expect(storedAccount().verificationTokenHash).not.toBe(
      'attacker-controlled',
    );
  });

  it('retains the pending account when background dispatch is unavailable', async () => {
    vi.spyOn(app.get(MailService), 'enqueue').mockRejectedValue(
      new Error('Dispatch unavailable'),
    );

    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(503);

    expect(response.body).toMatchObject({
      code: 'VERIFICATION_EMAIL_FAILED',
      accountStatus: 'Pending Verification',
      nextAction: 'resend-verification',
      message: { en: expect.any(String), ar: expect.any(String) },
    });
    expect(storedAccount().status).toBe('Pending Verification');
    expect(users.accounts.size).toBe(1);
    expect(JSON.stringify(response.body)).not.toContain('Dispatch unavailable');
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');

    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(409);
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('activates once and then rejects replay with no automatic login', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(201);
    const link = emailedLink();

    const response = await verify(link).expect(200);
    expect(response.body).toMatchObject({
      code: 'EMAIL_VERIFIED',
      message: {
        en: 'Your email is verified. You can now log in',
        ar: expect.any(String),
      },
      nextAction: 'login',
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body).not.toHaveProperty('accessToken');
    expect(response.body).not.toHaveProperty('refreshToken');
    expect(storedAccount().status).toBe('Active');
    expect(storedAccount().emailVerifiedAt).toBeInstanceOf(Date);
    expect(storedAccount().verificationTokenHash).toBeUndefined();
    expect(storedAccount().verificationExpiresAt).toBeUndefined();

    const replay = await verify(link).expect(400);
    expect(replay.body.code).toBe('VERIFICATION_LINK_INVALID');
    expect(replay.headers['cache-control']).toBe('no-store');
    expect(replay.headers['referrer-policy']).toBe('no-referrer');
    expect(storedAccount().status).toBe('Active');
  });

  it('allows only one of two simultaneous uses of a verification link', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(201);
    const link = emailedLink();

    const responses = await Promise.all([verify(link), verify(link)]);
    expect(
      responses
        .map((response) => response.status)
        .sort((left, right) => left - right),
    ).toEqual([200, 400]);
    expect(storedAccount().status).toBe('Active');
  });

  it('accepts a link just before expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-06T12:00:00.000Z'));
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(201);
    const link = emailedLink();

    vi.setSystemTime(storedAccount().verificationExpiresAt!.getTime() - 1);
    await verify(link).expect(200);
    expect(storedAccount().status).toBe('Active');
  });

  it.each([0, 1, 60_000])(
    'rejects a verification link at or after 24 hours (%i ms past expiry)',
    async (pastExpiry) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-06T12:00:00.000Z'));
      await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration())
        .expect(201);
      const link = emailedLink();

      vi.setSystemTime(
        storedAccount().verificationExpiresAt!.getTime() + pastExpiry,
      );
      const response = await verify(link).expect(410);
      expect(response.body).toMatchObject({
        code: 'VERIFICATION_LINK_EXPIRED',
        message: { en: 'This link has expired', ar: expect.any(String) },
        nextAction: 'resend-verification',
      });
      expect(storedAccount().status).toBe('Pending Verification');
      expect(users.accounts.size).toBe(1);
    },
  );

  it.each([
    '/auth/verify-email',
    '/auth/verify-email?token=',
    '/auth/verify-email?token=malformed',
    `/auth/verify-email?token=${'a'.repeat(64)}`,
    `/auth/verify-email?token=${'a'.repeat(64)}&token=${'b'.repeat(64)}`,
  ])(
    'rejects an invalid link without changing any account: %s',
    async (url) => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send(registration())
        .expect(201);

      const response = await request(app.getHttpServer()).get(url).expect(400);
      expect(response.body).toMatchObject({
        code: 'VERIFICATION_LINK_INVALID',
        message: {
          en: 'This link is invalid or already used',
          ar: expect.any(String),
        },
      });
      expect(storedAccount().status).toBe('Pending Verification');
      expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a link superseded by a newer verification token', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(registration())
      .expect(201);
    const oldLink = emailedLink();
    const replacement = 'b'.repeat(64);
    storedAccount().verificationTokenHash = createHash('sha256')
      .update(replacement)
      .digest('hex');

    const response = await verify(oldLink).expect(400);
    expect(response.body.code).toBe('VERIFICATION_LINK_INVALID');
    expect(storedAccount().status).toBe('Pending Verification');

    const newLink = new URL(oldLink);
    newLink.searchParams.set('token', replacement);
    await verify(newLink).expect(200);
    expect(storedAccount().status).toBe('Active');
  });
});
