/**
 * which apps match a search, in what order. the launcher's qml loads the
 * generated AppSearch.js; this file is the source, so the ranking is typed
 * and tested outside the shell.
 *
 * erasable syntax only: `node:module`'s stripTypeScriptTypes turns this into
 * the qml library verbatim (see build-app-search.ts), so no enums, namespaces
 * or parameter properties.
 */

/** the fields search reads. extra fields (id, icon) pass through untouched. */
export type Searchable = {
  readonly name: string;
  readonly genericName?: string | null | undefined;
  readonly keywords?: readonly string[] | null | undefined;
};

/** lower is better; `noMatch` drops the app. */
export type Rank = 0 | 1 | 2 | 3 | 4;
export const noMatch = -1;

function normalize(text: string | null | undefined): string {
  return (text ?? "").toLowerCase().trim();
}

const wordBoundary = /[\s\-_.]+/;

/**
 * name prefix beats a word inside the name, which beats a substring of the
 * name, which beats generic name/keywords. an empty query matches everything
 * equally so the list falls back to alphabetical.
 */
export function rank(app: Searchable, query: string): Rank | typeof noMatch {
  const q = normalize(query);
  if (q.length === 0) return 0;

  const name = normalize(app.name);
  if (name.startsWith(q)) return 0;
  if (name.split(wordBoundary).some((word) => word.startsWith(q))) return 1;
  if (name.includes(q)) return 2;

  const extra = [app.genericName, ...(app.keywords ?? [])].map(normalize);
  if (extra.some((text) => text.startsWith(q))) return 3;
  if (extra.some((text) => text.includes(q))) return 4;
  return noMatch;
}

/** returns a new array; the input is never reordered. */
export function filter<T extends Searchable>(apps: readonly T[], query: string): T[] {
  const ranked: { app: T; rank: Rank }[] = [];
  for (const app of apps) {
    const r = rank(app, query);
    if (r !== noMatch) ranked.push({ app, rank: r });
  }
  ranked.sort((a, b) => a.rank - b.rank || normalize(a.app.name).localeCompare(normalize(b.app.name)));
  return ranked.map((entry) => entry.app);
}
