/**
 * what verticals keep across a shell restart (a toggle, a warmth): one file,
 * controls.json, one object per vertical id. Registry.qml owns the only
 * reader and writer; a provider reads `registry.saved(id)` and patches its
 * own part with `registry.save(id, patch)`, so two verticals saving at once
 * can't undo each other.
 *
 * program-owned state: read once at startup, never watched, reread or merged
 * with what's on disk; an edit made while the shell runs is overwritten.
 * patches made before the read go over what it finds.
 *
 * pure: the qml writes what `savedNext` returns, one write at a time.
 */
import { stableJson } from "./registry.ts";

export type Saved = { readonly [id: string]: { readonly [key: string]: unknown } };
export type SavedBook = {
  /** what verticals see. */
  readonly all: Saved;
  /** what the file holds, as far as we know; null: not ours to write (unread, or unusable and still in place). */
  readonly disk: Saved | null;
  /** what the running write carries. */
  readonly sent: Saved | null;
  /** ends the text. FileView ignores a setText of the text it last tried, even if that failed: a failure flips this, so a retry differs. */
  readonly end: "" | "\n";
};

export const savedEmpty: SavedBook = { all: {}, disk: null, sent: null, end: "\n" };

function savedWith(book: SavedBook, change: Partial<SavedBook>): SavedBook {
  return Object.assign({}, book, change);
}

function savedObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

/** the file's text, blank for none. an entry that isn't an object fails it all: writing the rest back would drop that entry. */
export function savedParse(text: string): { readonly all: Saved } | { readonly error: string } {
  if (text.trim() === "") return { all: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "not JSON" };
  }
  if (!savedObject(raw)) return { error: "not an object" };
  for (const id of Object.keys(raw)) if (!savedObject(raw[id])) return { error: `"${id}" isn't an object` };
  return { all: raw as Saved };
}

export function savedPatch(book: SavedBook, id: string, patch: Record<string, unknown>): SavedBook {
  return savedWith(book, { all: Object.assign({}, book.all, { [id]: Object.assign({}, book.all[id], patch) }) });
}

/** the file holds `disk` and is ours to write from here on. */
export function savedRead(book: SavedBook, disk: Saved): SavedBook {
  let next = savedWith(book, { all: disk, disk });
  for (const id of Object.keys(book.all)) next = savedPatch(next, id, book.all[id]!);
  return next;
}

/** a write ended. a failed one leaves `all` ahead of `disk`, for the next save to retry. */
export function savedWritten(book: SavedBook, ok: boolean): SavedBook {
  return savedWith(book, ok ? { disk: book.sent, sent: null } : { sent: null, end: book.end === "" ? "\n" : "" });
}

/** the text to write now, "" for nothing: unread, writing already, or no change. */
export function savedNext(book: SavedBook): { readonly book: SavedBook; readonly text: string } {
  if (book.disk === null || book.sent !== null || stableJson(book.all) === stableJson(book.disk)) return { book, text: "" };
  return { book: savedWith(book, { sent: book.all }), text: JSON.stringify(book.all, null, 2) + book.end };
}
