import { ConfigService } from '@nestjs/config';
import {
  createS3Options,
  S3_ENV_NAMES,
  validateS3Settings,
} from './s3.config.js';

const settings = {
  AWS_REGION: 'eu-west-1',
  AWS_ACCESS_KEY_ID: 'test-access-id',
  AWS_SECRET_ACCESS_KEY_ID: 'test-secret-value',
  AWS_BUCKET: 'devsync-test',
  AWS_APPLICATION: 'dev-sync',
  S3_BASE_URL: 'https://media.example.com',
};

describe('S3 configuration', () => {
  it('maps all six existing names explicitly, including the nonstandard secret variable', () => {
    expect(
      createS3Options(
        new ConfigService({
          ...settings,
          AWS_SECRET_ACCESS_KEY: 'wrong-name-must-not-be-used',
        }),
      ),
    ).toEqual({
      bucket: 'devsync-test',
      region: 'eu-west-1',
      prefix: 'dev-sync/',
      publicUrl: 'https://media.example.com/dev-sync',
      credentials: {
        accessKeyId: 'test-access-id',
        secretAccessKey: 'test-secret-value',
      },
      timeout: '20s',
      retry: 3,
      serverSideEncryption: 'AES256',
    });
  });

  it('does not duplicate an application prefix already present in S3_BASE_URL', () => {
    const options = createS3Options(
      new ConfigService({
        ...settings,
        AWS_APPLICATION: '/dev-sync/',
        S3_BASE_URL: 'https://media.example.com/dev-sync/',
      }),
    );
    expect(options.prefix).toBe('dev-sync/');
    expect(options.publicUrl).toBe('https://media.example.com/dev-sync');
  });

  it.each(S3_ENV_NAMES)(
    'requires %s without exposing configuration values',
    (name) => {
      expect(() =>
        validateS3Settings({ ...settings, [name]: undefined }),
      ).toThrow(`Invalid S3 environment variables: ${name}`);
    },
  );

  it.each([
    { AWS_REGION: 'region-with-unsafe/slash' },
    { AWS_BUCKET: 'invalid/bucket' },
    { AWS_APPLICATION: '../other-app' },
    { AWS_APPLICATION: 'app//nested' },
    { AWS_APPLICATION: '/' },
    { S3_BASE_URL: 'http://media.example.com' },
    { S3_BASE_URL: 'https://secret-user:secret-pass@media.example.com' },
    { S3_BASE_URL: 'https://media.example.com?token=secret' },
    { S3_BASE_URL: 'https://media.example.com/#private' },
    { S3_BASE_URL: 'not-a-url-with-secret-pass' },
    { S3_BASE_URL: 'https://media.example.com?' },
    { S3_BASE_URL: 'https://media.example.com#' },
  ])('rejects invalid settings with sanitized diagnostics: %j', (invalid) => {
    let caught: unknown;
    try {
      validateS3Settings({ ...settings, ...invalid });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(Object.keys(invalid)[0]);
    expect((caught as Error).message).not.toMatch(
      /test-secret-value|secret-user|secret-pass|token=secret/,
    );
  });
});
