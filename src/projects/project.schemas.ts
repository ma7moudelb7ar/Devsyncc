import { z } from 'zod';
import { ENGAGEMENT_TYPES, PROJECT_DURATIONS } from './project.schema.js';
import { jsonArray, formBoolean } from '../profiles/profile.schemas.js';
const budgetSchema = z
  .object({
    min: z
      .number({ error: 'PROJECT_BUDGET_POSITIVE' })
      .positive('PROJECT_BUDGET_POSITIVE')
      .optional(),
    max: z
      .number({ error: 'PROJECT_BUDGET_POSITIVE' })
      .positive('PROJECT_BUDGET_POSITIVE')
      .optional(),
    currency: z.enum(['USD', 'EGP']),
  })
  .superRefine((value, ctx) => {
    if (value.min === undefined || value.max === undefined)
      ctx.addIssue({ code: 'custom', message: 'PROJECT_BUDGET_PAIR' });
    else if (value.max < value.min)
      ctx.addIssue({
        code: 'custom',
        path: ['max'],
        message: 'PROJECT_BUDGET_ORDER',
      });
  })
  .transform((value) => ({
    min: value.min!,
    max: value.max!,
    currency: value.currency,
  }));
export const saveDraftSchema = z.object({
  title: z
    .string({ error: 'PROJECT_TITLE_REQUIRED' })
    .trim()
    .min(1, 'PROJECT_TITLE_REQUIRED')
    .min(5, 'PROJECT_TITLE_LENGTH')
    .max(100, 'PROJECT_TITLE_LENGTH'),
  description: z
    .string()
    .trim()
    .max(3000, 'PROJECT_DESCRIPTION_LONG')
    .default(''),
  requiredSkills: z.preprocess(
    jsonArray,
    z
      .array(z.string().regex(/^[a-z0-9-]+$/, 'SKILL_INVALID'))
      .max(10, 'PROJECT_SKILLS_LIMIT')
      .refine((v) => new Set(v).size === v.length, 'SKILL_INVALID')
      .default([]),
  ),
  engagementType: z
    .enum(ENGAGEMENT_TYPES, { error: 'PROJECT_ENGAGEMENT_REQUIRED' })
    .optional(),
  budget: z.preprocess((v) => {
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }, budgetSchema.optional()),
  estimatedDuration: z.enum(PROJECT_DURATIONS).optional(),
  preferredSkills: z.preprocess(
    jsonArray,
    z
      .array(z.string().regex(/^[a-z0-9-]+$/, 'SKILL_INVALID'))
      .max(10)
      .refine((v) => new Set(v).size === v.length, 'SKILL_INVALID')
      .default([]),
  ),
  minimumYearsOfExperience: z.preprocess(
    (v) =>
      v === ''
        ? undefined
        : typeof v === 'string' && /^\d+$/.test(v)
          ? Number(v)
          : v,
    z.number().int().min(0).max(50).optional(),
  ),
});
export const publishProjectSchema = saveDraftSchema.extend({
  description: z
    .string({ error: 'PROJECT_DESCRIPTION_REQUIRED' })
    .trim()
    .min(1, 'PROJECT_DESCRIPTION_REQUIRED')
    .min(50, 'PROJECT_DESCRIPTION_SHORT')
    .max(3000, 'PROJECT_DESCRIPTION_LONG'),
  requiredSkills: z.preprocess(
    jsonArray,
    z
      .array(z.string().regex(/^[a-z0-9-]+$/, 'SKILL_INVALID'))
      .min(1, 'PROJECT_SKILLS_REQUIRED')
      .max(10, 'PROJECT_SKILLS_LIMIT')
      .refine((v) => new Set(v).size === v.length, 'SKILL_INVALID'),
  ),
  engagementType: z.enum(ENGAGEMENT_TYPES, {
    error: 'PROJECT_ENGAGEMENT_REQUIRED',
  }),
});
export const publishNewSchema = publishProjectSchema.extend({
  confirm: z.preprocess(formBoolean, z.literal(true)),
  requestId: z.uuid(),
});
export const publishDraftSchema = saveDraftSchema.partial().extend({
  preferredSkills: saveDraftSchema.shape.preferredSkills.optional(),
  description: saveDraftSchema.shape.description.removeDefault().optional(),
  requiredSkills: z.preprocess(
    jsonArray,
    z
      .array(z.string())
      .max(10)
      .refine((v) => new Set(v).size === v.length, 'SKILL_INVALID')
      .optional(),
  ),
  confirm: z.preprocess(formBoolean, z.literal(true)),
  expectedRevision: z.coerce.number().int().min(0),
  retainedFileIds: z.preprocess(
    jsonArray,
    z
      .array(z.uuid())
      .max(10, 'PROJECT_FILES_LIMIT')
      .refine((v) => new Set(v).size === v.length)
      .optional(),
  ),
});
export const editProjectSchema = saveDraftSchema.extend({
  expectedRevision: z.coerce.number().int().min(0),
  retainedFileIds: z.preprocess(
    jsonArray,
    z
      .array(z.uuid())
      .max(10, 'PROJECT_FILES_LIMIT')
      .refine((v) => new Set(v).size === v.length)
      .optional(),
  ),
});
export const closeProjectSchema = z.object({
  outcome: z.enum(['Completed', 'Cancelled']),
  reason: z.string().trim().max(300).default(''),
  confirm: z.literal(true),
});
export const deleteDraftSchema = z.object({ confirm: z.literal(true) });
export const myProjectsSchema = z.object({
  status: z
    .enum(['All', 'Draft', 'Open', 'In Progress', 'Closed', 'Removed'])
    .default('All'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export type EditProjectInput = z.output<typeof editProjectSchema>;
export const listProjectsSchema = z.object({
  search: z.string().trim().max(80).optional().default(''),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SaveDraftInput = z.output<typeof saveDraftSchema>;
export type PublishNewInput = z.output<typeof publishNewSchema>;
export type PublishDraftInput = z.output<typeof publishDraftSchema>;
