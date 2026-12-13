import { chatSnippet } from './chat-snippet.js';
it('returns original Arabic text offsets for normalized prefix matches near the result', () => {
  const prefix = 'unrelated '.repeat(30),
    text = prefix + 'إِنشاء التصميم ١٢٣';
  const result = chatSnippet(text, ['انشا', 'التص', '123']);
  expect(result.snippet).toContain('إِنشاء');
  expect(
    result.highlights.map((r) => result.snippet.slice(r.start, r.end)),
  ).toEqual(['إِنشاء', 'التصميم', '١٢٣']);
});
it('keeps hostile markup as plain source text and never emits highlight HTML', () => {
  const result = chatSnippet('<script>alert(1)</script> agreement', [
    'agreement',
  ]);
  expect(result).not.toHaveProperty('html');
  expect(result.highlights).toHaveLength(1);
  expect(
    result.snippet.slice(
      result.highlights[0]!.start,
      result.highlights[0]!.end,
    ),
  ).toBe('agreement');
});
