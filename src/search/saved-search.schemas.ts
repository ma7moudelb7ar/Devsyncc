import { z } from 'zod';
import { createHash } from 'node:crypto';
import { searchSchema, SORTS, type SearchInput } from './search.schemas.js';
import { normalizeSearch } from './search-normalization.js';
export const saveSearchSchema = z.object({
  name: z
    .string({ error: 'SAVED_SEARCH_NAME_REQUIRED' })
    .trim()
    .min(1, 'SAVED_SEARCH_NAME_REQUIRED')
    .min(2, 'SAVED_SEARCH_NAME_LENGTH')
    .max(60, 'SAVED_SEARCH_NAME_LENGTH'),
  query: searchSchema,
  alerts: z.boolean().default(true),
});
export const toggleSearchAlertsSchema = z.object({ alerts: z.boolean() });
export const deleteSearchSchema = z.object({ confirm: z.literal(true) });
export function canonicalSearch(input: SearchInput) {
  const query = {
    ...input,
    page: 1,
    sort: (SORTS[input.type] as readonly string[]).includes(input.sort)
      ? input.sort
      : 'best-match',
  };
  const normalized = {
    ...query,
    keyword: normalizeSearch(query.keyword),
    skills: [...query.skills].sort(),
    availability: [...query.availability].sort(),
    durations: [...query.durations].sort(),
  };
  return {
    query,
    fingerprint: createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex'),
  };
}
export type SaveSearchInput = z.output<typeof saveSearchSchema>;
