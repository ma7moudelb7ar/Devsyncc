import { z } from 'zod';
import { formBoolean } from '../profiles/profile.schemas.js';
export const saveTeamSchema = z.object({
  name: z.string().trim().min(3).max(60),
  description: z.string().trim().max(1000).default(''),
  removeLogo: z.preprocess(formBoolean, z.boolean()).default(false),
  appearInRecommendations: z.preprocess(formBoolean, z.boolean()).optional(),
});
export type SaveTeamInput = z.output<typeof saveTeamSchema>;
export const inviteSchema = z.object({
  matchingExposureId: z.uuid().optional(),
  developerId: z
    .string()
    .regex(/^[a-fA-F0-9]{24}$/)
    .transform((v) => v.toLowerCase()),
  message: z.string().trim().max(300).default(''),
});
export const respondSchema = z.object({
  response: z.enum(['Accept', 'Decline']),
});
export const invitationPreferencesSchema = z.object({
  teamInvitationEmails: z.boolean(),
});
export const confirmTeamActionSchema = z.object({ confirm: z.literal(true) });
export const transferLeadershipSchema = confirmTeamActionSchema.extend({
  memberId: z
    .string()
    .regex(/^[a-fA-F0-9]{24}$/)
    .transform((v) => v.toLowerCase()),
});
export const disbandTeamSchema = z.object({
  teamName: z
    .string({ error: 'TEAM_NAME_CONFIRM_REQUIRED' })
    .min(1, 'TEAM_NAME_CONFIRM_REQUIRED'),
  confirm: z.literal(true),
});
export const membershipPreferencesSchema = z.object({
  teamMembershipEmails: z.boolean(),
});
