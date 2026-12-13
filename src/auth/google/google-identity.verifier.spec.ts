import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleIdentityVerifier } from './google-identity.verifier.js';

const mocks = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));

vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    verifyIdToken = mocks.verifyIdToken;
  },
}));

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    sub: 'google-subject',
    email: ' SARA@example.com ',
    email_verified: true,
    name: ' Sara Hassan ',
    iat: Math.floor(Date.now() / 1000) - 30,
    ...overrides,
  };
}

describe('GoogleIdentityVerifier', () => {
  let verifier: GoogleIdentityVerifier;

  beforeEach(() => {
    mocks.verifyIdToken.mockReset();
    mocks.verifyIdToken.mockResolvedValue({ getPayload: () => validPayload() });
    verifier = new GoogleIdentityVerifier(
      new ConfigService({ WEB_CLIENT_ID: 'expected-web-client' }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('allows startup without Google configuration and fails only the Google feature without a network call', async () => {
    vi.stubEnv('WEB_CLIENT_ID', undefined);
    const unconfigured = new GoogleIdentityVerifier(new ConfigService({}));
    let caught: unknown;
    try {
      await unconfigured.verify('proof');
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(503);
    expect((caught as HttpException).getResponse()).toMatchObject({
      code: 'GOOGLE_SIGN_IN_FAILED',
    });
    expect(mocks.verifyIdToken).not.toHaveBeenCalled();
  });

  async function expectCode(promise: Promise<unknown>, code: string) {
    let caught: unknown;
    try {
      await promise;
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(401);
    expect((caught as HttpException).getResponse()).toMatchObject({ code });
    return caught as HttpException;
  }

  it('delegates cryptographic verification with the existing WEB_CLIENT_ID audience', async () => {
    const result = await verifier.verify('google-id-token');
    expect(mocks.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'google-id-token',
      audience: 'expected-web-client',
    });
    expect(result).toMatchObject({
      subject: 'google-subject',
      email: 'sara@example.com',
      fullName: 'Sara Hassan',
    });
    expect(result.issuedAt).toBeTypeOf('number');
  });

  it('sanitizes SDK errors without preserving the credential or original error cause', async () => {
    const secret = 'sensitive-google-id-token';
    const original = new Error(`Token validation failed: ${secret}`);
    mocks.verifyIdToken.mockRejectedValue(original);
    const error = await expectCode(
      verifier.verify(secret),
      'GOOGLE_SIGN_IN_FAILED',
    );
    expect(error).not.toBe(original);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error.getResponse())).not.toContain(secret);
    expect(error.stack).not.toContain(secret);
  });

  it.each([
    ['missing email', { email: undefined }],
    ['unverified email', { email_verified: false }],
    ['string verified flag', { email_verified: 'true' }],
    ['invalid email', { email: 'invalid-address' }],
  ])('rejects %s', async (_label, overrides) => {
    mocks.verifyIdToken.mockResolvedValue({
      getPayload: () => validPayload(overrides),
    });
    await expectCode(verifier.verify('proof'), 'GOOGLE_EMAIL_UNVERIFIED');
  });

  it.each([
    ['missing subject', { sub: undefined }],
    ['empty subject', { sub: '' }],
    ['oversized subject', { sub: 'a'.repeat(256) }],
    ['missing issue time', { iat: undefined }],
    ['invalid issue time', { iat: Number.NaN }],
    ['future issue time', { iat: Math.floor(Date.now() / 1000) + 60 }],
  ])('rejects %s', async (_label, overrides) => {
    mocks.verifyIdToken.mockResolvedValue({
      getPayload: () => validPayload(overrides),
    });
    await expectCode(verifier.verify('proof'), 'GOOGLE_SIGN_IN_FAILED');
  });

  it('rejects an empty verified ticket payload', async () => {
    mocks.verifyIdToken.mockResolvedValue({ getPayload: () => undefined });
    await expectCode(verifier.verify('proof'), 'GOOGLE_SIGN_IN_FAILED');
  });

  it.each([undefined, '', 'A'])(
    'uses a safe profile fallback when Google name %s cannot satisfy the user schema',
    async (name) => {
      mocks.verifyIdToken.mockResolvedValue({
        getPayload: () => validPayload({ name }),
      });
      expect(await verifier.verify('proof')).toMatchObject({
        fullName: 'Google User',
      });
    },
  );

  it('bounds a long Google profile name to the existing full-name storage limit', async () => {
    mocks.verifyIdToken.mockResolvedValue({
      getPayload: () => validPayload({ name: 'A'.repeat(101) }),
    });
    expect((await verifier.verify('proof')).fullName).toHaveLength(100);
  });
});
