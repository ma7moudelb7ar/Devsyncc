import { z } from 'zod';

export const resendVerificationSchema = z
  .object({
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
      })
      .optional(),
    verificationToken: z
      .string({ error: 'VERIFICATION_LINK_INVALID' })
      .regex(/^[a-f0-9]{64}$/, 'VERIFICATION_LINK_INVALID')
      .optional(),
  })
  .superRefine((value, context) => {
    if (!value.email && !value.verificationToken)
      context.addIssue({
        code: 'custom',
        path: ['email'],
        message: 'EMAIL_REQUIRED',
      });
  });

export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;

export const deleteAccountSchema = z.object({
  currentPassword: z
    .string({ error: 'DELETE_CURRENT_PASSWORD_REQUIRED' })
    .optional(),
  googleIdToken: z
    .string({ error: 'DELETE_GOOGLE_CONFIRMATION_REQUIRED' })
    .max(16_384)
    .optional(),
  code: z.string().max(128).optional(),
  recoveryCode: z.string().max(128).optional(),
  confirmDeletion: z.literal(true, { error: 'DELETE_CONFIRMATION_REQUIRED' }),
});

export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
