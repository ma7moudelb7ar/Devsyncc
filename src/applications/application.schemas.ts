import { z } from 'zod';
import { APPLICATION_STATUSES } from './application.schema.js';
import { PROJECT_DURATIONS } from '../projects/project.schema.js';
const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
export const individualApplicationSchema = z.object({
  matchingExposureId: z.uuid().optional(),
  coverMessage: z
    .string({ error: 'APPLICATION_COVER_REQUIRED' })
    .trim()
    .min(1, 'APPLICATION_COVER_REQUIRED')
    .min(20, 'APPLICATION_COVER_SHORT')
    .max(1500, 'APPLICATION_COVER_LONG'),
  proposedBudget: z
    .object({
      amount: z
        .number({ error: 'PROJECT_BUDGET_POSITIVE' })
        .positive('PROJECT_BUDGET_POSITIVE'),
      currency: z.enum(['USD', 'EGP'], {
        error: 'APPLICATION_CURRENCY_REQUIRED',
      }),
    })
    .optional(),
  estimatedDuration: z.enum(PROJECT_DURATIONS).optional(),
});
export const teamApplicationSchema = individualApplicationSchema.extend({
  teamId: z.uuid(),
  participantIds: z
    .array(objectId)
    .min(2, 'APPLICATION_PARTICIPANTS_INVALID')
    .max(10, 'APPLICATION_PARTICIPANTS_INVALID')
    .refine(
      (ids) => new Set(ids.map((v) => v.toLowerCase())).size === ids.length,
      'APPLICATION_PARTICIPANTS_INVALID',
    )
    .transform((ids) => ids.map((v) => v.toLowerCase())),
});
export const withdrawApplicationSchema = z.object({
  confirm: z.literal(true),
  reason: z
    .string()
    .trim()
    .max(300, 'APPLICATION_REASON_INVALID')
    .refine(
      (v) =>
        !/(?:\b[a-z][a-z0-9+.-]*:\/\/|www\.|\b[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}]{2,}\b|<[^>]*>)/iu.test(
          v,
        ),
      'APPLICATION_REASON_INVALID',
    )
    .default(''),
});
export const acceptApplicationSchema = z.object({
  confirm: z.literal(true),
  message: z.string().trim().max(500, 'APPLICATION_MESSAGE_LONG').default(''),
});
export const rejectApplicationSchema = withdrawApplicationSchema.extend({
  reason: z
    .string()
    .trim()
    .max(500, 'APPLICATION_REJECTION_REASON_LONG')
    .refine(
      (v) =>
        !/(?:\b[a-z][a-z0-9+.-]*:\/\/|www\.|\b[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}]{2,}\b|<[^>]*>)/iu.test(
          v,
        ),
      'APPLICATION_REJECTION_REASON_CONTENT',
    )
    .default(''),
});
export const applicationListSchema = z.object({
  status: z.enum(['All', ...APPLICATION_STATUSES]).default('All'),
  type: z.enum(['All', 'Individual', 'Team']).default('All'),
  sort: z
    .enum([
      'newest',
      'oldest',
      'status-changed',
      'lowest-budget',
      'highest-budget',
    ])
    .default('newest'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export const projectApplicationsSchema = applicationListSchema.extend({
  status: z.enum(['All', ...APPLICATION_STATUSES]).default('Pending'),
});
export type ApplicationInput = z.output<typeof individualApplicationSchema>;
export type TeamApplicationInput = z.output<typeof teamApplicationSchema>;
export type ApplicationListInput = z.output<typeof applicationListSchema>;
