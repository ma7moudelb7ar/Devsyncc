import { z } from 'zod';
import { UserRole } from '../../users/user.schema.js';

const idToken = z
  .string({ error: 'GOOGLE_ID_TOKEN_REQUIRED' })
  .min(1, 'GOOGLE_ID_TOKEN_REQUIRED')
  .max(16_384, 'GOOGLE_ID_TOKEN_REQUIRED');

export const googleLoginSchema = z.object({ idToken });
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;

export const completeGoogleRegistrationSchema = z.object({
  idToken,
  role: z.enum(UserRole, { error: 'ROLE_REQUIRED' }),
  acceptTerms: z.literal(true, { error: 'TERMS_NOT_ACCEPTED' }),
});
export type CompleteGoogleRegistrationInput = z.infer<
  typeof completeGoogleRegistrationSchema
>;
