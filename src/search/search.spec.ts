import { normalizeSearch, searchScore } from './search-normalization.js';
import { searchSchema } from './search.schemas.js';
describe('Shared search rules', () => {
  it('normalizes Arabic marks, tatweel, Alef, Ya, Ta Marbuta and both digit sets', () => {
    expect(normalizeSearch(' إِبْراهـيم مُبَرمجة ١٢٣ ۴۵۶ ى ')).toBe(
      'ابراهيم مبرمجه 123 456 ي',
    );
  });
  it('matches literal case-insensitive words across fields and ranks name above skills above description', () => {
    const fields = {
      primary: normalizeSearch('Sara'),
      skills: 'nestjs mongodb',
      secondary: 'backend api',
    };
    expect(searchScore(['sara', 'mongodb', 'api'], fields)).toBe(18);
    expect(searchScore(['sara', 'missing'], fields)).toBeNull();
    expect(searchScore(['.*'], fields)).toBeNull();
  });
  it.each(['a', 'x'.repeat(101)])('rejects keyword length %s', (keyword) =>
    expect(searchSchema.safeParse({ keyword }).success).toBe(false),
  );
  it.each([
    { budgetMin: 0 },
    { budgetMin: 100 },
    { budgetMin: 100, budgetMax: 50, currency: 'USD' },
    { currency: 'EUR' },
    { skills: 'nestjs,nestjs' },
    { skillsMode: 'sometimes' },
    { country: 'XX' },
    { type: 'Projects', experience: '1-2' },
    { type: 'Teams', durations: '1 to 3 months' },
    { type: 'Developers', budgetMin: 10, currency: 'USD' },
  ])('rejects invalid/cross-type filters %j', (extra) =>
    expect(searchSchema.safeParse({ type: 'Projects', ...extra }).success).toBe(
      false,
    ),
  );
  it('accepts one-sided project budgets with currency and whitespace browsing', () => {
    expect(
      searchSchema.parse({
        type: 'Projects',
        keyword: '  ',
        budgetMin: '100',
        currency: 'EGP',
      }),
    ).toMatchObject({ keyword: '', budgetMin: 100, page: 1 });
  });
  it.each(['0', '1-2', '3-4', '5-10', '>10'])(
    'accepts disjoint experience bucket %s',
    (experience) =>
      expect(searchSchema.safeParse({ experience }).success).toBe(true),
  );
});
