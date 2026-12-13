import { z } from 'zod';

const emailSchema = z
  .string({ error: 'EMAIL_REQUIRED' })
  .trim()
  .toLowerCase()
  .superRefine((value, context) => {
    if (!value.length) {
      context.addIssue({ code: 'custom', message: 'EMAIL_REQUIRED' });
    } else if (!z.email().safeParse(value).success) {
      context.addIssue({ code: 'custom', message: 'EMAIL_INVALID' });
    }
  });

const newPasswordSchema = z
  .string({ error: 'NEW_PASSWORD_REQUIRED' })
  .superRefine((value, context) => {
    if (!value.length) {
      context.addIssue({ code: 'custom', message: 'NEW_PASSWORD_REQUIRED' });
    } else if (
      value.length < 8 ||
      !/[A-Z]/.test(value) ||
      !/[a-z]/.test(value) ||
      !/[0-9]/.test(value)
    ) {
      context.addIssue({ code: 'custom', message: 'PASSWORD_WEAK' });
    } else if (Buffer.byteLength(value, 'utf8') > 72) {
      context.addIssue({ code: 'custom', message: 'PASSWORD_TOO_LONG' });
    }
  });

const confirmNewPasswordSchema = z
  .string({ error: 'CONFIRM_NEW_PASSWORD_REQUIRED' })
  .min(1, 'CONFIRM_NEW_PASSWORD_REQUIRED');

export const passwordResetTokenSchema = z
  .string({ error: 'PASSWORD_RESET_LINK_INVALID' })
  .regex(/^[a-f0-9]{64}$/, 'PASSWORD_RESET_LINK_INVALID');

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z
  .object({
    token: passwordResetTokenSchema,
    newPassword: newPasswordSchema,
    confirmNewPassword: confirmNewPasswordSchema,
  })
  .refine(
    (input) =>
      !input.confirmNewPassword.length ||
      input.newPassword === input.confirmNewPassword,
    { path: ['confirmNewPassword'], error: 'PASSWORDS_DO_NOT_MATCH' },
  );

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: 'CURRENT_PASSWORD_REQUIRED' })
      .min(1, 'CURRENT_PASSWORD_REQUIRED')
      .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, {
        error: 'PASSWORD_TOO_LONG',
      }),
    newPassword: newPasswordSchema,
    confirmNewPassword: confirmNewPasswordSchema,
  })
  .refine(
    (input) =>
      !input.confirmNewPassword.length ||
      input.newPassword === input.confirmNewPassword,
    { path: ['confirmNewPassword'], error: 'PASSWORDS_DO_NOT_MATCH' },
  );

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
