import { normalizeSearch } from '../search/search-normalization.js';
/** Offsets refer to original UTF-16 text, never normalized text or HTML. */
export function chatSnippet(source: string, words: string[]) {
  const matches = [...source.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].filter((match) =>
    words.some((word) => normalizeSearch(match[0]).startsWith(word)),
  );
  const first = matches[0]?.index ?? 0;
  const start = Math.max(0, first - 40),
    end = Math.min(source.length, Math.max(start + 120, first + 60));
  return {
    snippet: source.slice(start, end),
    highlights: matches
      .filter(
        (match) => match.index >= start && match.index + match[0].length <= end,
      )
      .map((match) => ({
        start: match.index - start,
        end: match.index + match[0].length - start,
      })),
  };
}
