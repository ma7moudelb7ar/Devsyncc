import { z } from 'zod';

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\/\S+$/),
    SALT_ROUND: z.coerce.number().int().min(4).max(15),
    EMAIL: z.email(),
    PASSWORD: z.string().min(1),
    SIGNATURE_USER_TOKEN: z.string().min(1),
    SIGNATURE_ADMIN_TOKEN: z.string().min(1),
    REFRESH_SIGNATURE_USER_TOKEN: z.string().min(1),
    REFRESH_SIGNATURE_ADMIN_TOKEN: z.string().min(1),
    BEARER_USER: z.string().min(1).optional(),
    BEARER_ADMIN: z.string().min(1).optional(),
    WEB_CLIENT_ID: z.string().min(1).optional(),
    TOTP_ENCRYPTION_KEY: z.string().min(32).optional(),
    APP_URL: z.url().optional(),
    FRONTEND_URL: z.url().optional(),
    SAVED_SEARCH_ALERT_TIME: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
      .default('09:00'),
    SAVED_SEARCH_ALERT_TIMEZONE: z
      .string()
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      })
      .default('Africa/Cairo'),
    CLAMAV_HOST: z
      .string()
      .min(1)
      .regex(/^[a-zA-Z0-9.:-]+$/)
      .default('127.0.0.1'),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    CLAMAV_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(120000)
      .default(30000),
    PROJECT_FILES_PRIVATE: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    FIREBASE_PUSH_ENABLED: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    FIREBASE_PROJECT_ID: z.string().trim().min(1).optional(),
    MODERATION_FILES_PRIVATE: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    GOOGLE_APPLICATION_CREDENTIALS: z.string().trim().min(1).optional(),
    CHAT_FILES_PRIVATE: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    CHAT_STORAGE_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(10485760)
      .max(10737418240)
      .default(524288000),
  })
  .superRefine((value, context) => {
    if (
      value.FIREBASE_PUSH_ENABLED &&
      (!value.FIREBASE_PROJECT_ID || !value.GOOGLE_APPLICATION_CREDENTIALS)
    )
      context.addIssue({
        code: 'custom',
        path: ['FIREBASE_PUSH_ENABLED'],
        message:
          'Firebase project ID and application credentials path are required when enabled',
      });
    if (value.NODE_ENV === 'production' && !value.FRONTEND_URL)
      context.addIssue({
        code: 'custom',
        path: ['FRONTEND_URL'],
        message: 'Required in production',
      });
    if (value.FRONTEND_URL && URL.canParse(value.FRONTEND_URL)) {
      const url = new URL(value.FRONTEND_URL);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/' ||
        (value.NODE_ENV === 'production' && url.protocol !== 'https:')
      )
        context.addIssue({
          code: 'custom',
          path: ['FRONTEND_URL'],
          message:
            'Must be a safe HTTP(S) origin; HTTPS required in production',
        });
    }
    if (value.NODE_ENV === 'production' && !value.APP_URL) {
      context.addIssue({
        code: 'custom',
        path: ['APP_URL'],
        message: 'Required in production',
      });
    }
    if (value.NODE_ENV === 'production') {
      for (const key of [
        'SIGNATURE_USER_TOKEN',
        'SIGNATURE_ADMIN_TOKEN',
        'REFRESH_SIGNATURE_USER_TOKEN',
        'REFRESH_SIGNATURE_ADMIN_TOKEN',
      ] as const) {
        if (Buffer.byteLength(value[key], 'utf8') < 32)
          context.addIssue({
            code: 'custom',
            path: [key],
            message: 'Use a random secret of at least 32 bytes in production',
          });
      }
    }
    if (value.APP_URL && URL.canParse(value.APP_URL)) {
      const url = new URL(value.APP_URL);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/'
      ) {
        context.addIssue({
          code: 'custom',
          path: ['APP_URL'],
          message:
            'Must be an HTTP(S) origin without credentials, query, or path',
        });
      }
      if (value.NODE_ENV === 'production' && url.protocol !== 'https:') {
        context.addIssue({
          code: 'custom',
          path: ['APP_URL'],
          message: 'Must use HTTPS in production',
        });
      }
    }
  });

export function validateEnvironment(environment: Record<string, unknown>) {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    // Only expose variable names; validation output must never include their values.
    const keys = [
      ...new Set(result.error.issues.map((issue) => issue.path.join('.'))),
    ];
    throw new Error(`Invalid environment variables: ${keys.join(', ')}`);
  }
  return {
    ...environment,
    ...result.data,
    APP_URL: result.data.APP_URL ?? `http://localhost:${result.data.PORT}`,
    FRONTEND_URL: result.data.FRONTEND_URL ?? 'http://localhost:4300',
  };
}
