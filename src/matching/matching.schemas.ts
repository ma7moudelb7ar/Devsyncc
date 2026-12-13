import { z } from 'zod';
export const FACTORS = [
  'requiredSkills',
  'preferredSkills',
  'experience',
  'availability',
  'quality',
] as const;
export type Weights = Record<(typeof FACTORS)[number], number>;
export const DEFAULT_WEIGHTS: Weights = {
  requiredSkills: 50,
  preferredSkills: 10,
  experience: 15,
  availability: 15,
  quality: 10,
};
export const weightsSchema = z
  .object({
    requiredSkills: z
      .number({ error: 'MATCH_WEIGHT_INVALID' })
      .int('MATCH_WEIGHT_INVALID')
      .min(30, 'MATCH_REQUIRED_WEIGHT_MIN')
      .max(100, 'MATCH_WEIGHT_INVALID')
      .multipleOf(5, 'MATCH_WEIGHT_INVALID'),
    preferredSkills: z
      .number({ error: 'MATCH_WEIGHT_INVALID' })
      .int('MATCH_WEIGHT_INVALID')
      .min(0, 'MATCH_WEIGHT_INVALID')
      .max(100, 'MATCH_WEIGHT_INVALID')
      .multipleOf(5, 'MATCH_WEIGHT_INVALID'),
    experience: z
      .number({ error: 'MATCH_WEIGHT_INVALID' })
      .int('MATCH_WEIGHT_INVALID')
      .min(0, 'MATCH_WEIGHT_INVALID')
      .max(100, 'MATCH_WEIGHT_INVALID')
      .multipleOf(5, 'MATCH_WEIGHT_INVALID'),
    availability: z
      .number({ error: 'MATCH_WEIGHT_INVALID' })
      .int('MATCH_WEIGHT_INVALID')
      .min(0, 'MATCH_WEIGHT_INVALID')
      .max(100, 'MATCH_WEIGHT_INVALID')
      .multipleOf(5, 'MATCH_WEIGHT_INVALID'),
    quality: z
      .number({ error: 'MATCH_WEIGHT_INVALID' })
      .int('MATCH_WEIGHT_INVALID')
      .min(0, 'MATCH_WEIGHT_INVALID')
      .max(100, 'MATCH_WEIGHT_INVALID')
      .multipleOf(5, 'MATCH_WEIGHT_INVALID'),
  })
  .strict()
  .refine(
    (v) => Object.values(v).reduce((a, b) => a + b, 0) === 100,
    'MATCH_WEIGHT_TOTAL',
  );
export const weightChange = z
  .object({
    weights: weightsSchema,
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export const resetWeights = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    confirm: z.literal(true),
  })
  .strict();
export const rankQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    type: z.enum(['All', 'Developers', 'Teams']).default('All'),
    teamId: z.uuid().optional(),
  })
  .strict();
export const missingInput = z
  .object({
    projectId: z.uuid().optional(),
    skills: z
      .array(z.string())
      .min(1)
      .max(5)
      .refine((v) => new Set(v).size === v.length)
      .optional(),
    page: z.number().int().min(1).default(1),
  })
  .strict()
  .refine(
    (v) => Boolean(v.projectId) !== Boolean(v.skills),
    'MATCH_TARGET_REQUIRED',
  );
export const feedbackInput = z
  .object({
    exposureId: z.uuid(),
    value: z.enum(['Good', 'Bad']),
    reason: z
      .enum([
        'Skills',
        'Experience',
        'Availability',
        'Budget',
        'NotInterested',
        'Other',
      ])
      .optional(),
    comment: z
      .string()
      .trim()
      .max(300, 'MATCH_FEEDBACK_COMMENT_LONG')
      .default(''),
    expectedRevision: z.number().int().nonnegative().default(0),
  })
  .strict()
  .refine(
    (v) => v.value === 'Bad' || (!v.reason && !v.comment),
    'Reasons belong to negative feedback',
  );
export const feedbackRemove = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    undo: z.boolean().default(false),
  })
  .strict();
export const matchingDefaults = z
  .object({
    weights: weightsSchema,
    expectedVersion: z.number().int().nonnegative(),
    reason: z.string().trim().min(10).max(500),
    confirm: z.literal(true),
  })
  .strict();
