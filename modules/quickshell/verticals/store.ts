/**
 * what verticals keep across a shell restart (a toggle, a warmth): one file,
 * controls.json, one object per vertical id. Registry.qml owns the only
 * reader and writer; a provider reads `registry.saved(id)` and patches its
 * own part with `registry.save(id, patch)`, so two verticals saving at once
 * can't undo each other.
 *
 * pure: the qml does the reading and writing. nothing is written before the
 * file was read once (an early patch goes over what the file held), and one
 * write runs at a time; patches made meanwhile go out together in the next.
 */
import { stableJson } from "./registry.ts";

export type Saved = { readonly [id: string]: { readonly [key: string]: unknown } };
export type SavedBook = {
  /** the file was read, or there is none. */
  readonly ready: boolean;
  readonly all: Saved;
  readonly writing: boolean;
  /** `all` holds something no finished or running write carries. */
  readonly dirty: boolean;
};

export const savedEmpty: SavedBook = { ready: false, all: {}, writing: false, dirty: false };

function savedObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

/** the file's text, "" for none. unreadable text or entries count as absent. */
export function savedParse(text: string): Saved {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (_) {
    return {};
  }
  const out: Record<string, Record<string, unknown>> = {};
  if (savedObject(raw)) for (const id of Object.keys(raw)) { const v = raw[id]; if (savedObject(v)) out[id] = v; }
  return out;
}

export function savedPatch(book: SavedBook, id: string, patch: Record<string, unknown>): SavedBook {
  const before = book.all[id];
  const next = Object.assign({}, before, patch);
  if (before !== undefined && stableJson(before) === stableJson(next)) return book;
  const all = Object.assign({}, book.all, { [id]: next });
  return { ready: book.ready, all, writing: book.writing, dirty: true };
}

/** the first read: patches made before it win over what the file held. */
export function savedLoaded(book: SavedBook, text: string): SavedBook {
  if (book.ready) return book;
  let next: SavedBook = { ready: true, all: savedParse(text), writing: false, dirty: false };
  for (const id of Object.keys(book.all)) next = savedPatch(next, id, book.all[id]!);
  return next;
}

/** what to write now, "" for nothing: not read yet, already writing, or unchanged. */
export function savedWrite(book: SavedBook): { readonly book: SavedBook; readonly text: string } {
  if (!book.ready || book.writing || !book.dirty) return { book, text: "" };
  return { book: { ready: true, all: book.all, writing: true, dirty: false }, text: JSON.stringify(book.all, null, 2) + "\n" };
}

/** a write ended. a failed one leaves its values to the next patch's write. */
export function savedWritten(book: SavedBook, ok: boolean): SavedBook {
  return { ready: book.ready, all: book.all, writing: false, dirty: book.dirty || !ok };
}
