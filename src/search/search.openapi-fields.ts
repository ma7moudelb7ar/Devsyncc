import type { SchemaObject } from '@nestjs/swagger';

const str: SchemaObject = { type: 'string' };

export const searchQueryProperties: NonNullable<SchemaObject['properties']> = {
  type: {
    type: 'string',
    enum: ['Developers', 'Teams', 'Projects'],
    default: 'Developers',
  },
  keyword: {
    type: 'string',
    maxLength: 100,
    default: '',
    description: 'Empty or 2-100 characters. Literal all-word search.',
  },
  page: { type: 'integer', minimum: 1, default: 1 },
  sort: {
    type: 'string',
    default: 'best-match',
    description:
      'Developers: best-match/most-experienced/newest-members/available-first. Teams: best-match/largest-teams/newest-teams. Projects: best-match/newest/oldest. Unknown defaults best-match.',
  },
  skills: {
    ...str,
    description:
      'Comma-separated active skill IDs, at most10 without duplicates.',
  },
  skillsMode: { type: 'string', enum: ['any', 'all'], default: 'any' },
  experience: {
    type: 'string',
    enum: ['Any', '0', '1-2', '3-4', '5-10', '>10'],
    description: 'Developers only; nonoverlapping whole-year ranges.',
  },
  availability: {
    ...str,
    description:
      'Developers only: comma-separated Available,Busy,Not Available.',
  },
  country: { ...str, description: 'Developers only: ISO alpha-2 country.' },
  verifiedOnly: {
    type: 'boolean',
    default: false,
    description: 'Developers only: Admin verified badge.',
  },
  teamSize: {
    type: 'string',
    enum: ['Any', '2-3', '4-6', '7-10'],
    description: 'Teams only.',
  },
  engagementType: {
    type: 'string',
    enum: ['Individual', 'Team'],
    description: 'Projects only; Either matches both.',
  },
  budgetMin: { type: 'number', minimum: 0, exclusiveMinimum: true },
  budgetMax: { type: 'number', minimum: 0, exclusiveMinimum: true },
  currency: {
    type: 'string',
    enum: ['USD', 'EGP'],
    description: 'Required with either budget bound. No conversion.',
  },
  durations: {
    ...str,
    description: 'Projects only: comma-separated estimatedDuration values.',
  },
  publishedWithin: { type: 'string', enum: ['Any', '24h', '7d', '30d'] },
};
