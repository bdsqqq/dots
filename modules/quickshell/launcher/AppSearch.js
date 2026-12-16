.pragma library

// GENERATED from app-search.ts by build-app-search.ts. edit the .ts, then rerun.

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

/** lower is better; `noMatch` drops the app. */

const noMatch = -1;

function normalize(text) {
  return (text ?? "").toLowerCase().trim();
}

const wordBoundary = /[\s\-_.]+/;

/**
 * name prefix beats a word inside the name, which beats a substring of the
 * name, which beats generic name/keywords. an empty query matches everything
 * equally so the list falls back to alphabetical.
 */
function rank(app, query) {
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
function filter(apps, query) {
  const ranked = [];
  for (const app of apps) {
    const r = rank(app, query);
    if (r !== noMatch) ranked.push({ app, rank: r });
  }
  ranked.sort((a, b) => a.rank - b.rank || normalize(a.app.name).localeCompare(normalize(b.app.name)));
  return ranked.map((entry) => entry.app);
}
