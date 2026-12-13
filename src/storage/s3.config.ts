import { ConfigService } from '@nestjs/config';
import type { S3DiskOptions } from '@nestjs/storage';
import { z } from 'zod';

const settingsSchema = z.object({
  AWS_REGION: z.string().regex(/^[a-z0-9-]+$/),
  AWS_ACCESS_KEY_ID: z.string().trim().min(1),
  AWS_SECRET_ACCESS_KEY_ID: z.string().trim().min(1),
  AWS_BUCKET: z.string().regex(/^[a-zA-Z0-9._-]{3,255}$/),
  AWS_APPLICATION: z
    .string()
    .min(1)
    .max(200)
    .transform((value) => value.replace(/^\/+|\/+$/g, ''))
    .pipe(z.string().regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/)),
  S3_BASE_URL: z.url().refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !url.href.includes('?') &&
      !url.href.includes('#')
    );
  }),
});

export const S3_ENV_NAMES = Object.keys(settingsSchema.shape);

/** Shared by startup validation and the disk factory; errors expose names only. */
export function validateS3Settings(values: Record<string, unknown>) {
  const parsed = settingsSchema.safeParse(values);
  if (!parsed.success) {
    const names = [
      ...new Set(parsed.error.issues.map((issue) => issue.path[0])),
    ];
    throw new Error(`Invalid S3 environment variables: ${names.join(', ')}`);
  }
  return parsed.data;
}

export function createS3Options(config: ConfigService): S3DiskOptions {
  const settings = validateS3Settings(
    Object.fromEntries(S3_ENV_NAMES.map((name) => [name, config.get(name)])),
  );
  const base = new URL(settings.S3_BASE_URL);
  const application = settings.AWS_APPLICATION;
  const basePath = base.pathname.replace(/\/+$/, '');
  // Accept either the bucket/CDN root or an already application-scoped URL.
  base.pathname = basePath.endsWith(`/${application}`)
    ? basePath
    : `${basePath}/${application}`;
  return {
    bucket: settings.AWS_BUCKET,
    region: settings.AWS_REGION,
    credentials: {
      accessKeyId: settings.AWS_ACCESS_KEY_ID,
      // Preserve the project's existing (nonstandard) variable name.
      secretAccessKey: settings.AWS_SECRET_ACCESS_KEY_ID,
    },
    prefix: `${application}/`,
    publicUrl: base.toString().replace(/\/$/, ''),
    serverSideEncryption: 'AES256',
    timeout: '20s',
    retry: 3,
  };
}
