/** Shared by directory search and future typeahead/chat search. Literal substring
 * matching only: no stemming, transliteration, synonyms or regex from the caller. */
export function normalizeSearch(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىئ]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (c) =>
      String(c.charCodeAt(0) - (c.charCodeAt(0) >= 0x6f0 ? 0x6f0 : 0x660)),
    )
    .replace(/\s+/g, ' ')
    .trim();
}
export function searchScore(
  words: string[],
  fields: { primary: string; skills: string; secondary: string },
) {
  let score = 0;
  for (const word of words) {
    const rank = fields.primary.includes(word)
      ? 10
      : fields.skills.includes(word)
        ? 6
        : fields.secondary.includes(word)
          ? 2
          : 0;
    if (!rank) return null;
    score += rank;
  }
  return score;
}
/** Materialized exact normalized phrase prefixes beginning at a word boundary. */
export function namePrefixes(value: string) {
  const text = normalizeSearch(value),
    values = new Set<string>();
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    const suffix = text.slice(match.index);
    for (let n = 2; n <= Math.min(100, suffix.length); n++)
      values.add(suffix.slice(0, n));
  }
  return [...values];
}
