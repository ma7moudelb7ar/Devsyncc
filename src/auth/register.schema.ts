import { z } from 'zod';
import { UserRole } from '../users/user.schema.js';

export const registerSchema = z
  .object({
    fullName: z
      .string({ error: 'FULL_NAME_REQUIRED' })
      .trim()
      .superRefine((value, context) => {
        if (!value.length) {
          context.addIssue({ code: 'custom', message: 'FULL_NAME_REQUIRED' });
        } else if (value.length < 2 || value.length > 100) {
          context.addIssue({ code: 'custom', message: 'FULL_NAME_LENGTH' });
        }
      }),
    email: z
      .string({ error: 'EMAIL_REQUIRED' })
      .trim()
      .toLowerCase()
      .superRefine((value, context) => {
        if (!value.length) {
          context.addIssue({ code: 'custom', message: 'EMAIL_REQUIRED' });
        } else if (!z.email().safeParse(value).success) {
          context.addIssue({ code: 'custom', message: 'EMAIL_INVALID' });
        }
      }),
    password: z
      .string({ error: 'PASSWORD_REQUIRED' })
      .superRefine((value, context) => {
        if (!value.length) {
          context.addIssue({ code: 'custom', message: 'PASSWORD_REQUIRED' });
        } else if (
          value.length < 8 ||
          !/[A-Z]/.test(value) ||
          !/[a-z]/.test(value) ||
          !/[0-9]/.test(value)
        ) {
          context.addIssue({ code: 'custom', message: 'PASSWORD_WEAK' });
        } else if (Buffer.byteLength(value, 'utf8') > 72) {
          // bcrypt only consumes 72 bytes; reject longer input rather than truncate it.
          context.addIssue({ code: 'custom', message: 'PASSWORD_TOO_LONG' });
        }
      }),
    confirmPassword: z
      .string({ error: 'CONFIRM_PASSWORD_REQUIRED' })
      .min(1, 'CONFIRM_PASSWORD_REQUIRED'),
    role: z.enum(UserRole, { error: 'ROLE_REQUIRED' }),
    acceptTerms: z.literal(true, { error: 'TERMS_NOT_ACCEPTED' }),
  })
  .refine(
    (value) =>
      !value.confirmPassword.length || value.password === value.confirmPassword,
    {
      path: ['confirmPassword'],
      error: 'PASSWORDS_DO_NOT_MATCH',
    },
  );

export type RegisterInput = z.infer<typeof registerSchema>;

export const verificationTokenSchema = z
  .string({ error: 'VERIFICATION_LINK_INVALID' })
  .regex(/^[a-f0-9]{64}$/, 'VERIFICATION_LINK_INVALID');
