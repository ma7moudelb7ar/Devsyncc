import {
  individualApplicationSchema,
  teamApplicationSchema,
  withdrawApplicationSchema,
  acceptApplicationSchema,
} from './application.schemas.js';
import {
  canonicalSearch,
  saveSearchSchema,
} from '../search/saved-search.schemas.js';
import { searchSchema } from '../search/search.schemas.js';
import { namePrefixes } from '../search/search-normalization.js';
describe('Application and saved-search domain boundaries', () => {
  it.each([20, 1500])('accepts exact cover boundary %s', (length) =>
    expect(
      individualApplicationSchema.safeParse({
        coverMessage: 'a'.repeat(length),
      }).success,
    ).toBe(true),
  );
  it.each([0, 19, 1501])('rejects cover boundary %s', (length) =>
    expect(
      individualApplicationSchema.safeParse({
        coverMessage: 'a'.repeat(length),
      }).success,
    ).toBe(false),
  );
  it('trims cover/reason and leaves budget/duration genuinely optional', () => {
    expect(
      individualApplicationSchema.parse({
        coverMessage: '  A valid application cover message  ',
      }),
    ).toEqual({ coverMessage: 'A valid application cover message' });
    expect(
      withdrawApplicationSchema.parse({
        confirm: true,
        reason: '  A personal reason  ',
      }).reason,
    ).toBe('A personal reason');
  });
  it.each([
    'ftp://example.xyz',
    'example.xyz',
    'www.example.com',
    'someone@example.org',
    '<img src=x>',
    'javascript://test',
    'a'.repeat(301),
  ])('rejects links/tags/oversized withdrawal reason %s', (reason) =>
    expect(
      withdrawApplicationSchema.safeParse({ confirm: true, reason }).success,
    ).toBe(false),
  );
  it('requires confirmation and permits exact acceptance message boundary', () => {
    expect(
      acceptApplicationSchema.safeParse({ confirm: false, message: 'Welcome' })
        .success,
    ).toBe(false);
    expect(
      acceptApplicationSchema.safeParse({
        confirm: true,
        message: 'a'.repeat(500),
      }).success,
    ).toBe(true);
    expect(
      acceptApplicationSchema.safeParse({
        confirm: true,
        message: 'a'.repeat(501),
      }).success,
    ).toBe(false);
  });
  it('rejects duplicate team participant IDs including case variants', () => {
    expect(
      teamApplicationSchema.safeParse({
        coverMessage: 'A valid application cover message',
        teamId: '4a7792be-9742-4153-afda-9a1ae1d7cc01',
        participantIds: [
          'abcdefabcdefabcdefabcdef',
          'ABCDEFABCDEFABCDEFABCDEF',
        ],
      }).success,
    ).toBe(false);
  });
  it('canonical duplicate detection ignores label/page/array order and normalizes Arabic/case', () => {
    const a = canonicalSearch(
        searchSchema.parse({
          keyword: ' أَحْمـد ',
          skills: ['nestjs', 'mongodb'],
          page: 2,
        }),
      ),
      b = canonicalSearch(
        searchSchema.parse({
          keyword: 'احمد',
          skills: ['mongodb', 'nestjs'],
          page: 1,
        }),
      );
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.query.page).toBe(1);
    expect(
      canonicalSearch(
        searchSchema.parse({
          keyword: 'احمد',
          sort: 'most-experienced',
          skills: ['mongodb', 'nestjs'],
        }),
      ).fingerprint,
    ).not.toBe(a.fingerprint);
  });
  it.each(['', 'x', 'a'.repeat(61)])(
    'rejects invalid saved-search name %s',
    (name) =>
      expect(saveSearchSchema.safeParse({ name, query: {} }).success).toBe(
        false,
      ),
  );
  it('defaults alerts on and resolves unknown saved sort to best-match', () => {
    const input = saveSearchSchema.parse({
      name: 'My search',
      query: { sort: 'unknown' },
    });
    expect(input.alerts).toBe(true);
    expect(canonicalSearch(input.query).query.sort).toBe('best-match');
  });
  it('materializes only normalized word-start prefixes, including phrase prefixes', () => {
    const prefixes = namePrefixes('أَحْمـد حسن');
    expect(prefixes).toContain('احمد ح');
    expect(prefixes).toContain('حس');
    expect(prefixes).not.toContain('حمد');
    expect(prefixes).not.toContain('ا');
  });
});
