/**
 * match-sorter's ranking, ported: deterministic tiers instead of an opaque
 * fuzzy score, so "why is this first" always has an answer.
 * https://github.com/kentcdodds/match-sorter#this-solution
 *
 * two additions: words also split on `- _ . : /`, not just spaces; and
 * multi-word queries match when every word matches some key, which lets
 * "audio output" find an item titled "output device" keyworded "audio".
 *
 * lowercasing and splitting every field for every key cost 20ms at 100 apps
 * in qml's engine, so items are folded once (foldItem) and a key only compares.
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

/** a field as every query reads it. */
type Folded = {
  readonly raw: string;
  readonly lower: string;
  /** the first character of each word; words split on spaces and `-` here. */
  readonly initials: string;
  /** which characters occur, see maskOf. */
  readonly mask: number;
  readonly maxRanking: number;
};
export type FoldedItem = { readonly fields: readonly Folded[]; readonly mask: number };
type Needle = {
  readonly raw: string;
  readonly lower: string;
  readonly mask: number;
  /** one word: a needle with a separator in it can't start one. */
  readonly oneWord: boolean;
};
/** the whole query, then each of its words if it has several. empty when blank. */
export type Needles = readonly Needle[];

function isSpace(code: number): boolean {
  // the regex only for the rest of unicode: per character it costs too much.
  return code < 128 ? code === 32 || (code >= 9 && code <= 13) : /\s/.test(String.fromCharCode(code));
}

/** space - _ . : / */
function separatesWords(code: number): boolean {
  return code === 45 || code === 95 || code === 46 || code === 58 || code === 47 || isSpace(code);
}

/**
 * one bit per character, 32 of them shared by all of unicode. every tier needs
 * each of the query's characters somewhere in the value, so a bit the value
 * lacks rules it out; a shared bit only lets a value through to be compared.
 */
function maskOf(lower: string): number {
  let mask = 0;
  for (let i = 0; i < lower.length; i++) mask |= 1 << (lower.charCodeAt(i) & 31);
  return mask;
}

function fold(raw: string, maxRanking: number): Folded {
  const lower = raw.toLowerCase();
  let mask = 0;
  let initials = "";
  let starts = true;
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i);
    mask |= 1 << (code & 31);
    // past `-`, ascii has no space: most characters skip the call.
    if (code === 45 || ((code < 45 || code > 127) && isSpace(code))) starts = true;
    else if (starts) {
      initials += lower.charAt(i);
      starts = false;
    }
  }
  return { raw, lower, initials, mask, maxRanking };
}

export function foldItem<T>(item: T, keys: readonly MatchKey<T>[]): FoldedItem {
  const fields: Folded[] = [];
  let mask = 0;
  for (const key of keys) {
    for (const value of key.values(item)) {
      if (!value) continue;
      const field = fold(value, key.maxRanking ?? rankings.CASE_SENSITIVE_EQUAL);
      fields.push(field);
      mask |= field.mask;
    }
  }
  return { fields, mask };
}

function needle(raw: string): Needle {
  const lower = raw.toLowerCase();
  let oneWord = true;
  for (let i = 0; i < lower.length && oneWord; i++) oneWord = !separatesWords(lower.charCodeAt(i));
  return { raw, lower, mask: maskOf(lower), oneWord };
}

export function needles(query: string): Needles {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];
  const words = trimmed.split(/\s+/);
  return words.length < 2 ? [needle(trimmed)] : [needle(trimmed), ...words.map(needle)];
}

/** match-sorter's getClosenessRanking: chars in order, tighter spread ranks higher. */
function closeness(value: string, query: string): number {
  const first = value.indexOf(query.charAt(0));
  if (first < 0) return rankings.NO_MATCH;
  let last = first;
  for (let i = 1; i < query.length; i++) {
    last = value.indexOf(query.charAt(i), last + 1);
    if (last < 0) return rankings.NO_MATCH;
  }
  return rankings.MATCHES + 1 / Math.max(1, last - first);
}

/** rank one field against one needle, case-insensitively except for the top tier. */
function rankField(field: Folded, query: Needle): number {
  if (query.raw.length === 0) return rankings.MATCHES;
  if (query.raw.length > field.raw.length) return rankings.NO_MATCH;
  if (field.raw === query.raw) return rankings.CASE_SENSITIVE_EQUAL;
  const v = field.lower;
  const q = query.lower;
  const first = v.indexOf(q);
  if (first === 0) return v.length === q.length ? rankings.EQUAL : rankings.STARTS_WITH;
  if (first > 0) {
    if (query.oneWord) {
      for (let at = first; at > 0; at = v.indexOf(q, at + 1)) {
        if (separatesWords(v.charCodeAt(at - 1))) return rankings.WORD_STARTS_WITH;
      }
    }
    return rankings.CONTAINS;
  }
  if (q.length === 1) return rankings.NO_MATCH;
  if (field.initials.indexOf(q) >= 0) return rankings.ACRONYM;
  return closeness(v, q);
}

export function rankString(value: string, query: string): number {
  return rankField(fold(value, rankings.CASE_SENSITIVE_EQUAL), needle(query));
}

function bestFieldRank(item: FoldedItem, query: Needle): number {
  let best: number = rankings.NO_MATCH;
  if ((item.mask & query.mask) !== query.mask) return best;
  const fields = item.fields;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field.maxRanking <= best || (field.mask & query.mask) !== query.mask) continue;
    const rank = Math.min(rankField(field, query), field.maxRanking);
    if (rank > best) best = rank;
  }
  return best;
}

/**
 * the whole query ranked as one string, or, for several words, the weakest
 * word's best rank (all words must match). the better of the two wins.
 */
export function rankFolded(item: FoldedItem, query: Needles): number {
  const whole = query[0];
  if (!whole) return rankings.MATCHES;
  const best = bestFieldRank(item, whole);
  if (query.length === 1) return best;
  let weakest: number = rankings.CASE_SENSITIVE_EQUAL;
  for (let i = 1; i < query.length && weakest > best; i++) weakest = Math.min(weakest, bestFieldRank(item, query[i]!));
  return Math.max(best, weakest);
}

/** for items seen once; a list searched on every key folds them first. */
export function rankItem<T>(item: T, keys: readonly MatchKey<T>[], query: string): number {
  return rankFolded(foldItem(item, keys), needles(query));
}
