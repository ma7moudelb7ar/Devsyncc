import { HttpException } from '@nestjs/common';
import {
  UserRole,
  UserStatus,
  type IdentityUser,
} from '../../users/user.schema.js';
import { UsersRepository } from '../../users/users.repository.js';
import { SessionService } from '../session/session.service.js';
import { GoogleAuthService } from './google-auth.service.js';
import { GoogleIdentityVerifier } from './google-identity.verifier.js';

const googleIdentity = {
  subject: 'google-subject-1',
  email: 'sara@example.com',
  fullName: 'Sara Hassan',
  issuedAt: 1_800_000_000,
};

function account(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    id: 'user-1',
    email: googleIdentity.email,
    fullName: googleIdentity.fullName,
    role: UserRole.Developer,
    status: UserStatus.Active,
    provider: 'google',
    googleSubject: googleIdentity.subject,
    accountType: 'User',
    termsAcceptedAt: new Date('2026-01-01'),
    twoFactorEnabled: false,
    authVersion: 0,
    ...overrides,
  };
}

describe('GoogleAuthService', () => {
  const sessionResult = {
    code: 'LOGIN_SUCCESS',
    accessToken: 'test-access',
    refreshToken: 'test-refresh',
    nextAction: 'user-dashboard',
  };
  let service: GoogleAuthService;
  let verifier: { verify: ReturnType<typeof vi.fn> };
  let users: {
    findIdentityByGoogleSubject: ReturnType<typeof vi.fn>;
    findIdentityByEmail: ReturnType<typeof vi.fn>;
    findIdentityById: ReturnType<typeof vi.fn>;
    createGoogleIdentity: ReturnType<typeof vi.fn>;
    linkPendingGoogleIdentity: ReturnType<typeof vi.fn>;
    completeGoogleRegistration: ReturnType<typeof vi.fn>;
  };
  let sessions: { beginSignIn: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    verifier = { verify: vi.fn().mockResolvedValue(googleIdentity) };
    users = {
      findIdentityByGoogleSubject: vi.fn().mockResolvedValue(null),
      findIdentityByEmail: vi.fn().mockResolvedValue(null),
      findIdentityById: vi.fn().mockResolvedValue(null),
      createGoogleIdentity: vi.fn(),
      linkPendingGoogleIdentity: vi.fn(),
      completeGoogleRegistration: vi.fn(),
    };
    sessions = { beginSignIn: vi.fn().mockResolvedValue(sessionResult) };
    service = new GoogleAuthService(
      verifier as unknown as GoogleIdentityVerifier,
      users as unknown as UsersRepository,
      sessions as unknown as SessionService,
    );
  });

  async function expectApiError(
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
    const exception = caught as HttpException;
    expect(exception.getStatus()).toBe(status);
    expect(exception.getResponse()).toMatchObject({ code });
  }

  it('loads a returning Google account by stable subject and delegates session creation', async () => {
    const user = account();
    users.findIdentityByGoogleSubject.mockResolvedValue(user);
    expect(await service.login('google-proof')).toEqual(sessionResult);
    expect(verifier.verify).toHaveBeenCalledWith('google-proof');
    expect(users.findIdentityByGoogleSubject).toHaveBeenCalledWith(
      googleIdentity.subject,
    );
    expect(users.findIdentityByEmail).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).toHaveBeenCalledWith(user, 'google');
  });

  it('creates an incomplete verified Google account without issuing platform tokens', async () => {
    const user = account({ role: undefined, termsAcceptedAt: undefined });
    users.createGoogleIdentity.mockResolvedValue(user);
    const result = await service.login('google-proof');
    expect(users.createGoogleIdentity).toHaveBeenCalledWith({
      subject: googleIdentity.subject,
      email: googleIdentity.email,
      fullName: googleIdentity.fullName,
    });
    expect(result).toMatchObject({
      code: 'GOOGLE_REGISTRATION_REQUIRED',
      nextAction: 'complete-registration',
      user: { id: user.id, email: user.email, fullName: user.fullName },
    });
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('accessToken');
    expect(result).not.toHaveProperty('refreshToken');
    expect(result).toHaveProperty('user');
    const publicUser = (result as { user: Record<string, unknown> }).user;
    expect(publicUser).not.toHaveProperty('googleSubject');
    expect(publicUser).not.toHaveProperty('authVersion');
  });

  it('returns the same completion step when an unfinished Google user signs in again', async () => {
    users.findIdentityByGoogleSubject.mockResolvedValue(
      account({ role: undefined, termsAcceptedAt: undefined }),
    );
    expect(await service.login('proof')).toMatchObject({
      nextAction: 'complete-registration',
    });
    expect(users.createGoogleIdentity).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('refuses to link an active manual account automatically', async () => {
    users.findIdentityByEmail.mockResolvedValue(
      account({ provider: 'password', googleSubject: undefined }),
    );
    await expectApiError(
      service.login('proof'),
      409,
      'GOOGLE_PASSWORD_ACCOUNT_EXISTS',
    );
    expect(users.linkPendingGoogleIdentity).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('converts a pending manual account through the atomic repository boundary and retains its role', async () => {
    const pending = account({
      provider: 'password',
      status: UserStatus.PendingVerification,
      googleSubject: undefined,
      role: UserRole.Client,
    });
    const converted = account({ role: UserRole.Client });
    users.findIdentityByEmail.mockResolvedValue(pending);
    users.linkPendingGoogleIdentity.mockResolvedValue(converted);
    expect(await service.login('proof')).toEqual(sessionResult);
    expect(users.linkPendingGoogleIdentity).toHaveBeenCalledWith(
      pending.id,
      googleIdentity.subject,
      googleIdentity.email,
    );
    expect(sessions.beginSignIn).toHaveBeenCalledWith(converted, 'google');
  });

  it('passes suspended accounts to the shared limited-session flow', async () => {
    const user = account({ status: 'Suspended' as UserStatus });
    users.findIdentityByGoogleSubject.mockResolvedValue(user);
    await service.login('proof');
    expect(sessions.beginSignIn).toHaveBeenCalledWith(user, 'google');
  });

  it('passes two-factor users to the shared challenge flow rather than bypassing it', async () => {
    const user = account({ twoFactorEnabled: true });
    users.findIdentityByGoogleSubject.mockResolvedValue(user);
    sessions.beginSignIn.mockResolvedValue({
      code: 'TWO_FACTOR_REQUIRED',
      challengeToken: 'challenge',
    });
    expect(await service.login('proof')).toMatchObject({
      code: 'TWO_FACTOR_REQUIRED',
    });
    expect(sessions.beginSignIn).toHaveBeenCalledWith(user, 'google');
  });

  it('performs no account lookup or session creation when Google proof fails', async () => {
    verifier.verify.mockRejectedValue(new Error('invalid Google proof'));
    await expect(service.login('proof')).rejects.toThrow(
      'invalid Google proof',
    );
    expect(users.findIdentityByGoogleSubject).not.toHaveBeenCalled();
    expect(users.createGoogleIdentity).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('does not match another Google subject using email alone', async () => {
    users.findIdentityByEmail.mockResolvedValue(
      account({ googleSubject: 'different-subject' }),
    );
    await expectApiError(service.login('proof'), 401, 'GOOGLE_SIGN_IN_FAILED');
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('recovers from a concurrent Google signup that wins the unique index', async () => {
    const user = account();
    users.createGoogleIdentity.mockRejectedValue({ code: 11000 });
    users.findIdentityByGoogleSubject
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(user);
    expect(await service.login('proof')).toEqual(sessionResult);
    expect(sessions.beginSignIn).toHaveBeenCalledWith(user, 'google');
  });

  it('does not link an active manual account that wins a concurrent email signup', async () => {
    users.createGoogleIdentity.mockRejectedValue({ code: 11000 });
    users.findIdentityByEmail
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(account({ provider: 'password' }));
    await expectApiError(
      service.login('proof'),
      409,
      'GOOGLE_PASSWORD_ACCOUNT_EXISTS',
    );
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('rejects activation when manual verification wins the conversion race', async () => {
    users.findIdentityByEmail.mockResolvedValue(
      account({ provider: 'password', status: UserStatus.PendingVerification }),
    );
    users.linkPendingGoogleIdentity.mockResolvedValue(null);
    users.findIdentityById.mockResolvedValue(
      account({ provider: 'password', googleSubject: undefined }),
    );
    await expectApiError(
      service.login('proof'),
      409,
      'GOOGLE_PASSWORD_ACCOUNT_EXISTS',
    );
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('accepts a conversion completed by another request for the same subject', async () => {
    const converted = account();
    users.findIdentityByEmail.mockResolvedValue(
      account({ provider: 'password', status: UserStatus.PendingVerification }),
    );
    users.linkPendingGoogleIdentity.mockResolvedValue(null);
    users.findIdentityById.mockResolvedValue(converted);
    expect(await service.login('proof')).toEqual(sessionResult);
    expect(sessions.beginSignIn).toHaveBeenCalledWith(converted, 'google');
  });

  it('does not disguise persistence failures as duplicate signup races', async () => {
    users.createGoogleIdentity.mockRejectedValue(
      new Error('database unavailable'),
    );
    await expect(service.login('proof')).rejects.toThrow(
      'database unavailable',
    );
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('completes registration only after re-verifying Google identity and then delegates sign-in', async () => {
    const pending = account({ role: undefined, termsAcceptedAt: undefined });
    const completed = account({ role: UserRole.Client });
    users.findIdentityByGoogleSubject.mockResolvedValue(pending);
    users.completeGoogleRegistration.mockResolvedValue(completed);
    expect(
      await service.complete({
        idToken: 'new-proof',
        role: UserRole.Client,
        acceptTerms: true,
      }),
    ).toEqual(sessionResult);
    expect(verifier.verify).toHaveBeenCalledWith('new-proof');
    expect(users.completeGoogleRegistration).toHaveBeenCalledWith(
      pending.id,
      UserRole.Client,
    );
    expect(sessions.beginSignIn).toHaveBeenCalledWith(completed, 'google');
  });

  it('does not create an account from the completion route without an existing linked signup', async () => {
    await expectApiError(
      service.complete({
        idToken: 'proof',
        role: UserRole.Client,
        acceptTerms: true,
      }),
      401,
      'GOOGLE_SIGN_IN_FAILED',
    );
    expect(users.createGoogleIdentity).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('does not allow completion to change an already selected role', async () => {
    users.findIdentityByGoogleSubject.mockResolvedValue(account());
    await expectApiError(
      service.complete({
        idToken: 'proof',
        role: UserRole.Client,
        acceptTerms: true,
      }),
      409,
      'GOOGLE_REGISTRATION_ALREADY_COMPLETED',
    );
    expect(users.completeGoogleRegistration).not.toHaveBeenCalled();
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });

  it('rejects a losing simultaneous completion without changing the winner role', async () => {
    users.findIdentityByGoogleSubject.mockResolvedValue(
      account({ role: undefined, termsAcceptedAt: undefined }),
    );
    users.completeGoogleRegistration.mockResolvedValue(null);
    await expectApiError(
      service.complete({
        idToken: 'proof',
        role: UserRole.Client,
        acceptTerms: true,
      }),
      409,
      'GOOGLE_REGISTRATION_ALREADY_COMPLETED',
    );
    expect(sessions.beginSignIn).not.toHaveBeenCalled();
  });
});
