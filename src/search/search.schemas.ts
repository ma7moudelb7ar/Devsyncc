import { z } from 'zod';
import { isCountryCode } from '../skills/countries.js';
import { PROJECT_DURATIONS } from '../projects/project.schema.js';
import { AVAILABILITY_VALUES } from '../profiles/profile.schema.js';
const list = z.preprocess(
  (v) =>
    typeof v === 'string'
      ? v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : v,
  z
    .array(z.string())
    .max(10, 'SEARCH_FILTER_INVALID')
    .refine((v) => new Set(v).size === v.length, 'SEARCH_FILTER_INVALID')
    .default([]),
);
const amount = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.coerce.number().positive('PROJECT_BUDGET_POSITIVE').optional(),
);
export const searchSchema = z
  .object({
    type: z.enum(['Developers', 'Teams', 'Projects']).default('Developers'),
    keyword: z
      .string()
      .trim()
      .max(100, 'SEARCH_KEYWORD_INVALID')
      .refine((v) => !v || v.length >= 2, 'SEARCH_KEYWORD_INVALID')
      .default(''),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    sort: z.string().max(100).default('best-match'),
    skills: list,
    skillsMode: z.enum(['any', 'all']).default('any'),
    experience: z
      .enum(['Any', '0', '1-2', '3-4', '5-10', '>10'])
      .default('Any'),
    availability: list.refine(
      (v) =>
        v.every((s) => (AVAILABILITY_VALUES as readonly string[]).includes(s)),
      'SEARCH_FILTER_INVALID',
    ),
    country: z
      .string()
      .refine(isCountryCode, 'SEARCH_FILTER_INVALID')
      .optional(),
    verifiedOnly: z.preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean().default(false),
    ),
    teamSize: z.enum(['Any', '2-3', '4-6', '7-10']).default('Any'),
    engagementType: z.enum(['Individual', 'Team']).optional(),
    budgetMin: amount,
    budgetMax: amount,
    currency: z.enum(['USD', 'EGP']).optional(),
    durations: list.refine(
      (v) =>
        v.every((s) => (PROJECT_DURATIONS as readonly string[]).includes(s)),
      'SEARCH_FILTER_INVALID',
    ),
    publishedWithin: z.enum(['Any', '24h', '7d', '30d']).default('Any'),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string) =>
      ctx.addIssue({
        code: 'custom',
        path: [path],
        message: 'SEARCH_FILTER_INVALID',
      });
    if (v.budgetMin !== undefined || v.budgetMax !== undefined) {
      if (!v.currency) issue('currency');
      if (
        v.budgetMin !== undefined &&
        v.budgetMax !== undefined &&
        v.budgetMin > v.budgetMax
      )
        issue('budgetMax');
    }
    // Inapplicable nondefault filters are rejected rather than silently applied to another type.
    if (v.type !== 'Developers') {
      for (const [key, active] of Object.entries({
        experience: v.experience !== 'Any',
        availability: v.availability.length > 0,
        country: Boolean(v.country),
        verifiedOnly: v.verifiedOnly,
      }))
        if (active) issue(key);
    }
    if (v.type !== 'Teams' && v.teamSize !== 'Any') issue('teamSize');
    if (v.type !== 'Projects')
      for (const [key, active] of Object.entries({
        engagementType: Boolean(v.engagementType),
        budgetMin: v.budgetMin !== undefined,
        budgetMax: v.budgetMax !== undefined,
        currency: Boolean(v.currency),
        durations: v.durations.length > 0,
        publishedWithin: v.publishedWithin !== 'Any',
      }))
        if (active) issue(key);
  });
export type SearchInput = z.output<typeof searchSchema>;
export const SORTS = {
  Developers: [
    'best-match',
    'most-experienced',
    'newest-members',
    'available-first',
  ],
  Teams: ['best-match', 'largest-teams', 'newest-teams'],
  Projects: ['best-match', 'newest', 'oldest'],
} as const;
