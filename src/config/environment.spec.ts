import { validateEnvironment } from './environment.js';

function validEnvironment(overrides: Record<string, unknown> = {}) {
  return {
    DB_URI: 'mongodb://127.0.0.1/dev-sync-test',
    SALT_ROUND: '10',
    EMAIL: 'sender@example.com',
    PASSWORD: 'fake-app-password',
    FRONTEND_URL: 'https://app.example.com',
    SIGNATURE_USER_TOKEN: 'test-user-signing-secret-32-bytes-long',
    SIGNATURE_ADMIN_TOKEN: 'test-admin-signing-secret-32-bytes-long',
    REFRESH_SIGNATURE_USER_TOKEN: 'test-refresh-user-secret-32-bytes-long',
    REFRESH_SIGNATURE_ADMIN_TOKEN: 'test-refresh-admin-secret-32-bytes-long',
    ...overrides,
  };
}

describe('validateEnvironment', () => {
  it('defaults invitation links to the approved local Angular origin', () => {
    expect(
      validateEnvironment(validEnvironment({ FRONTEND_URL: undefined }))
        .FRONTEND_URL,
    ).toBe('http://localhost:4300');
  });
  it.each([
    'not-a-url-secret',
    'ftp://app.example.com',
    'https://user:secret@app.example.com',
    'https://app.example.com/path',
    'https://app.example.com/?q=secret',
    'https://app.example.com/#fragment',
  ])('rejects unsafe invitation origin %s', (FRONTEND_URL) =>
    expect(() =>
      validateEnvironment(validEnvironment({ FRONTEND_URL })),
    ).toThrow('Invalid environment variables: FRONTEND_URL'),
  );
  it.each([undefined, 'http://app.example.com'])(
    'requires a configured HTTPS Angular origin in production (%s)',
    (FRONTEND_URL) => {
      expect(() =>
        validateEnvironment(
          validEnvironment({
            NODE_ENV: 'production',
            APP_URL: 'https://api.example.com',
            FRONTEND_URL,
          }),
        ),
      ).toThrow('Invalid environment variables: FRONTEND_URL');
    },
  );
  it('defaults to a local development URL and numeric port', () => {
    const result = validateEnvironment(validEnvironment());

    expect(result.NODE_ENV).toBe('development');
    expect(result.PORT).toBe(3000);
    expect(result.SALT_ROUND).toBe(10);
    expect(result.APP_URL).toBe('http://localhost:3000');
  });

  it('uses the configured numeric port in the default activation origin', () => {
    const result = validateEnvironment(
      validEnvironment({ PORT: '4500', SALT_ROUND: '12' }),
    );

    expect(result.PORT).toBe(4500);
    expect(result.SALT_ROUND).toBe(12);
    expect(result.APP_URL).toBe('http://localhost:4500');
  });

  it.each([
    'mongodb://127.0.0.1/test',
    'mongodb+srv://cluster.example.com/test',
  ])('accepts supported MongoDB URI schemes (%s)', (DB_URI) => {
    expect(validateEnvironment(validEnvironment({ DB_URI })).DB_URI).toBe(
      DB_URI,
    );
  });

  it.each(['DB_URI', 'SALT_ROUND', 'EMAIL', 'PASSWORD'])(
    'requires %s',
    (name) => {
      expect(() =>
        validateEnvironment(validEnvironment({ [name]: undefined })),
      ).toThrow(`Invalid environment variables: ${name}`);
    },
  );

  it.each(['0', '-1', '65536', '3.5', '', 'not-a-number'])(
    'rejects invalid PORT %j',
    (PORT) => {
      expect(() => validateEnvironment(validEnvironment({ PORT }))).toThrow(
        'Invalid environment variables: PORT',
      );
    },
  );

  it.each(['3', '16', '10.5', '', 'not-a-number'])(
    'rejects unsafe or invalid SALT_ROUND %j',
    (SALT_ROUND) => {
      expect(() =>
        validateEnvironment(validEnvironment({ SALT_ROUND })),
      ).toThrow('Invalid environment variables: SALT_ROUND');
    },
  );

  it.each([
    { DB_URI: 'https://db.example.com' },
    { DB_URI: 'mongodb://invalid uri' },
    { EMAIL: 'not-an-email' },
    { PASSWORD: '' },
  ])('rejects invalid required settings (%j)', (invalid) => {
    expect(() => validateEnvironment(validEnvironment(invalid))).toThrow(
      'Invalid environment variables:',
    );
  });

  it('allows an explicit HTTPS origin in production', () => {
    const result = validateEnvironment(
      validEnvironment({
        NODE_ENV: 'production',
        APP_URL: 'https://api.example.com',
      }),
    );
    expect(result.APP_URL).toBe('https://api.example.com');
  });

  it('requires APP_URL in production rather than sending localhost activation links', () => {
    expect(() =>
      validateEnvironment(validEnvironment({ NODE_ENV: 'production' })),
    ).toThrow('Invalid environment variables: APP_URL');
  });

  it('requires HTTPS for the production activation endpoint', () => {
    expect(() =>
      validateEnvironment(
        validEnvironment({
          NODE_ENV: 'production',
          APP_URL: 'http://api.example.com',
        }),
      ),
    ).toThrow('Invalid environment variables: APP_URL');
  });

  it.each([
    'not-a-url',
    '//api.example.com',
    'ftp://api.example.com',
    'file:///tmp',
    'https://username:password@api.example.com',
    'https://api.example.com/path',
    'https://api.example.com/?token=secret',
    'https://api.example.com/#fragment',
  ])(
    'rejects unsafe APP_URL %s through the sanitized validation error',
    (APP_URL) => {
      expect(() => validateEnvironment(validEnvironment({ APP_URL }))).toThrow(
        'Invalid environment variables: APP_URL',
      );
    },
  );

  it('reports invalid variable names without disclosing their values', () => {
    let error: unknown;
    try {
      validateEnvironment(
        validEnvironment({
          DB_URI: 'db-secret-that-is-not-a-uri',
          EMAIL: 'email-secret-that-is-not-an-email',
          PASSWORD: '',
          APP_URL: 'https://secret-user:secret-password@api.example.com',
        }),
      );
    } catch (caught: unknown) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('DB_URI');
    expect((error as Error).message).toContain('EMAIL');
    expect((error as Error).message).toContain('PASSWORD');
    expect((error as Error).message).toContain('APP_URL');
    expect((error as Error).message).not.toContain('secret');
  });

  it('preserves the other existing environment variable names and values', () => {
    const existing = {
      OBSERVE_APP_KEY: 'fake-observe-key',
      OBSERVE_APP_SECRET: 'fake-observe-secret',
      EMAIL_TEST: 'recipient@example.com',
      SIGNATURE_ADMIN_TOKEN: 'fake-admin-signature',
      SIGNATURE_USER_TOKEN: 'fake-user-signature',
      REFRESH_SIGNATURE_USER_TOKEN: 'fake-user-refresh-signature',
      REFRESH_SIGNATURE_ADMIN_TOKEN: 'fake-admin-refresh-signature',
      BEARER_USER: 'fake-user-bearer',
      BEARER_ADMIN: 'fake-admin-bearer',
      WEB_CLIENT_ID: 'fake-client-id',
      AWS_REGION: 'test-region',
      AWS_ACCESS_KEY_ID: 'fake-access-key',
      AWS_SECRET_ACCESS_KEY_ID: 'fake-secret-access-key',
      AWS_BUCKET: 'fake-bucket',
      AWS_APPLICATION: 'fake-application',
      S3_BASE_URL: 'https://storage.example.com',
    };

    expect(validateEnvironment(validEnvironment(existing))).toMatchObject(
      existing,
    );
  });
});
