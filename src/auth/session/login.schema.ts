import { z } from 'zod';
export const loginSchema = z.object({
  email: z
    .string({ error: 'EMAIL_REQUIRED' })
    .trim()
    .toLowerCase()
    .min(1, 'EMAIL_REQUIRED')
    .pipe(z.email({ error: 'EMAIL_INVALID' })),
  password: z
    .string({ error: 'PASSWORD_REQUIRED' })
    .min(1, 'PASSWORD_REQUIRED'),
});
export const refreshSchema = z.object({
  refreshToken: z
    .string({ error: 'REFRESH_TOKEN_REQUIRED' })
    .min(1, 'REFRESH_TOKEN_REQUIRED')
    .max(8192),
});
export const logoutSchema = z
  .object({ refreshToken: z.string().max(8192).optional() })
  .default({});
export const completeMfaSchema = z.object({
  challengeToken: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().max(32).optional(),
  recoveryCode: z.string().max(128).optional(),
});
