import { model } from 'mongoose';
import { UserRole, UserSchema, UserStatus } from './user.schema.js';

const OfflineUser = model('UserSchemaOfflineTest', UserSchema);

function newUser(overrides: Record<string, unknown> = {}) {
  return new OfflineUser({
    fullName: 'Visitor Name',
    email: 'visitor@example.com',
    passwordHash: 'secret-password-hash',
    role: UserRole.Developer,
    termsAcceptedAt: new Date('2026-11-06T12:00:00.000Z'),
    verificationTokenHash: 'secret-verification-hash',
    verificationExpiresAt: new Date('2026-11-07T12:00:00.000Z'),
    ...overrides,
  });
}

describe('UserSchema (without a database connection)', () => {
  it('normalizes email and trims the full name before persistence', async () => {
    const user = newUser({
      fullName: '  Visitor Name  ',
      email: '  VISITOR@Example.COM  ',
    });

    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.fullName).toBe('Visitor Name');
    expect(user.email).toBe('visitor@example.com');
    expect(user.status).toBe(UserStatus.PendingVerification);
  });

  it('removes password and verification secrets from JSON even on a newly created document', () => {
    const user = newUser();
    expect(user.passwordHash).toBe('secret-password-hash');

    const json = user.toJSON();

    expect(json.email).toBe('visitor@example.com');
    expect(json).not.toHaveProperty('passwordHash');
    expect(json).not.toHaveProperty('verificationTokenHash');
    expect(json).not.toHaveProperty('verificationExpiresAt');
    expect(JSON.stringify(user)).not.toContain('secret-');
  });

  it('excludes secret fields from ordinary database selections', () => {
    for (const name of [
      'passwordHash',
      'verificationTokenHash',
      'verificationExpiresAt',
      'resetTokenHash',
      'resetExpiresAt',
      'googleSubject',
      'authVersion',
    ]) {
      expect(UserSchema.path(name).options.select).toBe(false);
    }
  });

  it('allows an incomplete Google signup without a password, role, or terms acceptance', async () => {
    const user = newUser({
      provider: 'google',
      googleSubject: 'google-subject',
      passwordHash: undefined,
      role: undefined,
      termsAcceptedAt: undefined,
      status: UserStatus.Active,
    });
    await expect(user.validate()).resolves.toBeUndefined();
    expect(user.role).toBeUndefined();
    expect(user.termsAcceptedAt).toBeUndefined();
    expect(user.passwordHash).toBeUndefined();
  });

  it('still requires a password for a manually registered account', async () => {
    await expect(
      newUser({ provider: 'password', passwordHash: undefined }).validate(),
    ).rejects.toHaveProperty('errors.passwordHash');
  });

  it('requires the selected role when a Google signup has accepted terms', async () => {
    await expect(
      newUser({
        provider: 'google',
        role: undefined,
        passwordHash: undefined,
      }).validate(),
    ).rejects.toHaveProperty('errors.role');
  });

  it('declares a unique sparse index for stable Google subjects', () => {
    expect(UserSchema.indexes()).toContainEqual([
      { googleSubject: 1 },
      expect.objectContaining({ unique: true, sparse: true }),
    ]);
  });

  it('strips reset credentials and Google linkage from document JSON', () => {
    const user = newUser({
      resetTokenHash: 'secret-reset-hash',
      resetExpiresAt: new Date(),
      googleSubject: 'secret-google-subject',
      authVersion: 3,
    });
    const json = user.toJSON();
    for (const field of [
      'passwordHash',
      'verificationTokenHash',
      'verificationExpiresAt',
      'resetTokenHash',
      'resetExpiresAt',
      'googleSubject',
      'authVersion',
    ])
      expect(json).not.toHaveProperty(field);
    expect(JSON.stringify(json)).not.toContain('secret-');
  });

  it('declares a unique email index and no TTL that could delete pending accounts', () => {
    const indexes = UserSchema.indexes();
    expect(indexes).toContainEqual([
      { email: 1 },
      expect.objectContaining({ unique: true }),
    ]);
    for (const [, options] of indexes) {
      expect(options).not.toHaveProperty('expireAfterSeconds');
    }
  });

  it.each([UserRole.Developer, UserRole.Client])(
    'accepts the registration role %s',
    async (role) => {
      await expect(newUser({ role }).validate()).resolves.toBeUndefined();
    },
  );

  it.each(['Admin', 'Team Lead', ['Developer', 'Client'], null])(
    'rejects a missing or unsupported role (%j)',
    async (role) => {
      await expect(newUser({ role }).validate()).rejects.toHaveProperty(
        'errors.role',
      );
    },
  );

  it('keeps the registration role immutable on an existing account', () => {
    const user = newUser();
    user.isNew = false;
    user.role = UserRole.Client;

    expect(UserSchema.path('role').options.immutable).toBe(true);
    expect(user.role).toBe(UserRole.Developer);
  });

  it('requires an acceptance timestamp and preserves it on existing accounts', async () => {
    await expect(
      newUser({ termsAcceptedAt: undefined }).validate(),
    ).rejects.toHaveProperty('errors.termsAcceptedAt');
    const user = newUser();
    const acceptedAt = user.termsAcceptedAt;
    user.isNew = false;
    user.termsAcceptedAt = new Date('2026-12-01T00:00:00.000Z');

    expect(user.termsAcceptedAt).toEqual(acceptedAt);
  });
});
