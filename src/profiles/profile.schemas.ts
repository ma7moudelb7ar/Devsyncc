import { z } from 'zod';
import { isCountryCode } from '../skills/countries.js';
import { AVAILABILITY_VALUES } from './profile.schema.js';

export function jsonArray(value: unknown) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
export function formBoolean(value: unknown) {
  return value === 'true' ? true : value === 'false' ? false : value;
}
export const httpLink = z
  .string()
  .trim()
  .max(2048, 'PROFILE_LINK_INVALID')
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  }, 'PROFILE_LINK_INVALID');
const skillIds = (minCode: string, max: number, maxCode: string) =>
  z.preprocess(
    jsonArray,
    z
      .array(z.string().regex(/^[a-z0-9-]+$/, 'SKILL_INVALID'), {
        error: minCode,
      })
      .min(1, minCode)
      .max(max, maxCode)
      .refine(
        (values) => new Set(values).size === values.length,
        'SKILL_INVALID',
      ),
  );
export const saveProfileSchema = z.object({
  fullName: z
    .string({ error: 'PROFILE_FULL_NAME_REQUIRED' })
    .trim()
    .min(1, 'PROFILE_FULL_NAME_REQUIRED')
    .max(100, 'PROFILE_FULL_NAME_LONG'),
  headline: z
    .string({ error: 'HEADLINE_REQUIRED' })
    .trim()
    .min(1, 'HEADLINE_REQUIRED')
    .max(80, 'HEADLINE_LONG'),
  about: z.string().trim().max(1000, 'ABOUT_LONG').optional().default(''),
  skills: skillIds('SKILLS_REQUIRED', 20, 'SKILLS_LIMIT'),
  yearsOfExperience: z.preprocess(
    (value) =>
      typeof value === 'string'
        ? value.trim() === ''
          ? undefined
          : Number(value)
        : value,
    z
      .number({
        error: (issue) =>
          issue.input === undefined
            ? 'EXPERIENCE_REQUIRED'
            : 'EXPERIENCE_INVALID',
      })
      .int('EXPERIENCE_INVALID')
      .min(0, 'EXPERIENCE_INVALID')
      .max(50, 'EXPERIENCE_INVALID'),
  ),
  country: z
    .string()
    .trim()
    .refine((value) => value === '' || isCountryCode(value), 'COUNTRY_INVALID')
    .optional()
    .default(''),
  links: z
    .preprocess(jsonArray, z.array(httpLink).max(3, 'PROFILE_LINK_INVALID'))
    .optional()
    .default([]),
  appearInRecommendations: z
    .preprocess(formBoolean, z.boolean({ error: 'RECOMMENDATIONS_INVALID' }))
    .optional(),
  removePhoto: z.preprocess(formBoolean, z.boolean()).optional().default(false),
});
export const availabilitySchema = z.object({
  availability: z.enum(AVAILABILITY_VALUES, { error: 'AVAILABILITY_INVALID' }),
});
export const addPortfolioSchema = z.object({
  title: z
    .string({ error: 'PORTFOLIO_TITLE_REQUIRED' })
    .trim()
    .min(1, 'PORTFOLIO_TITLE_REQUIRED')
    .max(100, 'PORTFOLIO_TITLE_LONG'),
  description: z
    .string()
    .trim()
    .max(1000, 'PORTFOLIO_DESCRIPTION_LONG')
    .optional()
    .default(''),
  technologies: skillIds('TECHNOLOGIES_REQUIRED', 10, 'TECHNOLOGIES_LIMIT'),
  projectLink: z
    .union([httpLink, z.literal('')])
    .optional()
    .default(''),
  sourceCodeLink: z
    .union([httpLink, z.literal('')])
    .optional()
    .default(''),
});
export type SaveProfileInput = z.output<typeof saveProfileSchema>;
export type AddPortfolioInput = z.output<typeof addPortfolioSchema>;
export const editPortfolioSchema = addPortfolioSchema.extend({
  retainedImageIds: z
    .preprocess(
      jsonArray,
      z
        .array(z.string().regex(/^[a-f0-9]{32}$/))
        .max(5)
        .refine((v) => new Set(v).size === v.length),
    )
    .default([]),
  // Retained IDs and new:0, new:1... define the final order and cover.
  imageOrder: z
    .preprocess(
      jsonArray,
      z
        .array(z.string())
        .max(5)
        .refine((v) => new Set(v).size === v.length),
    )
    .optional(),
});
export type EditPortfolioInput = z.output<typeof editPortfolioSchema>;
export const deletePortfolioSchema = z.object({
  confirmDeletion: z.literal(true),
});
export const saveClientSchema = saveProfileSchema
  .pick({ fullName: true, about: true, country: true, removePhoto: true })
  .extend({
    companyName: z.string().trim().max(100).default(''),
    website: z.union([httpLink, z.literal('')]).default(''),
  });
export type SaveClientInput = z.output<typeof saveClientSchema>;
