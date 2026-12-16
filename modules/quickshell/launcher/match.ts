/**
 * match-sorter's ranking, ported: deterministic tiers instead of an opaque
 * fuzzy score, so "why is this first" always has an answer.
 * https://github.com/kentcdodds/match-sorter#this-solution
 *
 * two additions: words also split on `- _ . : /`, not just spaces; and
 * multi-word queries match when every word matches some key, which lets
 * "audio output" find an item titled "output device" keyworded "audio".
 */

/** higher is better. MATCHES carries a fractional closeness bonus in (1, 2). */
export const rankings = {
  CASE_SENSITIVE_EQUAL: 7,
  EQUAL: 6,
  STARTS_WITH: 5,
  WORD_STARTS_WITH: 4,
  CONTAINS: 3,
  ACRONYM: 2,
  MATCHES: 1,
  NO_MATCH: 0,
} as const;

/** a searchable field. maxRanking caps weaker fields (tags, keywords) below titles. */
export type MatchKey<T> = {
  readonly values: (item: T) => readonly (string | null | undefined)[];
  readonly maxRanking?: number;
};

const wordSeparator = /[\s\-_.:/]+/;

function acronym(value: string): string {
  return value
    .split(/[\s-]+/)
    .map((word) => word.charAt(0))
    .join("");
}

/** match-sorter's getClosenessRanking: chars in order, tighter spread ranks higher. */
function closeness(value: string, query: string): number {
  let inOrder = 0;
  let position = 0;
  const find = (char: string): number => {
    for (let i = position; i < value.length; i++) {
      if (value[i] === char) {
        inOrder += 1;
        return i + 1;
      }
    }
    return -1;
  };
  const first = find(query.charAt(0));
  if (first < 0) return rankings.NO_MATCH;
  position = first;
  for (let i = 1; i < query.length; i++) {
    position = find(query.charAt(i));
    if (position < 0) return rankings.NO_MATCH;
  }
  const spread = Math.max(1, position - first);
  return rankings.MATCHES + (inOrder / query.length) * (1 / spread);
}

/** rank one string against one query, case-insensitively except for the top tier. */
export function rankString(value: string, query: string): number {
  if (query.length === 0) return rankings.MATCHES;
  if (query.length > value.length) return rankings.NO_MATCH;
  if (value === query) return rankings.CASE_SENSITIVE_EQUAL;
  const v = value.toLowerCase();
  const q = query.toLowerCase();
  if (v === q) return rankings.EQUAL;
  if (v.startsWith(q)) return rankings.STARTS_WITH;
  if (v.split(wordSeparator).some((word) => word.startsWith(q))) return rankings.WORD_STARTS_WITH;
  if (v.includes(q)) return rankings.CONTAINS;
  if (q.length === 1) return rankings.NO_MATCH;
  if (acronym(v).includes(q)) return rankings.ACRONYM;
  return closeness(v, q);
}

function bestKeyRank<T>(item: T, keys: readonly MatchKey<T>[], query: string): number {
  let best: number = rankings.NO_MATCH;
  for (const key of keys) {
    for (const value of key.values(item)) {
      if (!value) continue;
      const rank = Math.min(rankString(value, query), key.maxRanking ?? rankings.CASE_SENSITIVE_EQUAL);
      if (rank > best) best = rank;
    }
  }
  return best;
}

/**
 * the whole query ranked as one string, or, for several words, the weakest
 * word's best rank (all words must match). the better of the two wins.
 */
export function rankItem<T>(item: T, keys: readonly MatchKey<T>[], query: string): number {
  const trimmed = query.trim();
  if (trimmed.length === 0) return rankings.MATCHES;
  const whole = bestKeyRank(item, keys, trimmed);
  const words = trimmed.split(/\s+/);
  if (words.length < 2) return whole;
  let weakest: number = rankings.CASE_SENSITIVE_EQUAL;
  for (const word of words) {
    weakest = Math.min(weakest, bestKeyRank(item, keys, word));
    if (weakest === rankings.NO_MATCH) break;
  }
  return Math.max(whole, weakest);
}
