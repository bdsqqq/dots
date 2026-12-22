/**
 * what verticals keep across a shell restart (a toggle, a warmth): one file,
 * controls.json, one object per vertical id. Registry.qml owns the only
 * reader and writer; a provider reads `registry.saved(id)` and patches its
 * own part with `registry.save(id, patch)`, so two verticals saving at once
 * can't undo each other.
 *
 * a person may edit the file too. an edit that parses is adopted, with only
 * the patches not yet on disk over it; one that doesn't is never written
 * over, and the last good values stay until it parses again.
 *
 * pure: the qml does what `savedNext` says, one read or write at a time.
 * after every write, and every change on disk, the next step is a read: a
 * patch goes over what the file holds, not over what it held.
 */
import { stableJson } from "./registry.ts";

export type Saved = { readonly [id: string]: { readonly [key: string]: unknown } };
export type SavedBook = {
  /** the first read is over, whatever it found. */
  readonly ready: boolean;
  /** what verticals see: the file's last good values under `mine`. */
  readonly all: Saved;
  /** what the file held when it last parsed, or was last written. */
  readonly disk: Saved;
  /** patches no finished or running write carries. */
  readonly mine: Saved;
  /** the running write: its patches and all it writes. */
  readonly sent: { readonly mine: Saved; readonly all: Saved } | null;
  readonly reading: boolean;
  /** the file may have changed since it was read. */
  readonly stale: boolean;
  /** a write failed: nothing until the next patch or change on disk. */
  readonly held: boolean;
  /** why the file can't be used, "" if it can. */
  readonly broken: string;
};

/** the first read is already running: Registry.qml's FileView starts it. */
export const savedEmpty: SavedBook = { ready: false, all: {}, disk: {}, mine: {}, sent: null, reading: true, stale: false, held: false, broken: "" };

function savedWith(book: SavedBook, change: Partial<SavedBook>): SavedBook {
  return Object.assign({}, book, change);
}

function savedObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

function savedSame(a: Saved, b: Saved): boolean {
  return stableJson(a) === stableJson(b);
}

/** `under` with `over`'s keys over its own, per vertical. */
function savedOver(under: Saved, over: Saved): Saved {
  const out: Record<string, Saved[string]> = Object.assign({}, under);
  for (const id of Object.keys(over)) out[id] = Object.assign({}, under[id], over[id]);
  return out;
}

/** the file's text. an entry that isn't an object fails it all: writing the rest back would drop that entry. */
export function savedParse(text: string): { readonly all: Saved } | { readonly error: string } {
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
  const one = { [id]: patch };
  const all = savedOver(book.all, one);
  // the same again after a failed write still asks for another try.
  if (!book.held && book.all[id] !== undefined && savedSame(all, book.all)) return book;
  return savedWith(book, { all, mine: savedOver(book.mine, one), held: false });
}

/** the file changed on disk, maybe by our own write. */
export function savedTouched(book: SavedBook): SavedBook {
  return savedWith(book, { stale: true, held: false });
}

/** a read ended; null: no such file. */
export function savedRead(book: SavedBook, text: string | null): SavedBook {
  // nothing in it to lose: values stay, and the next patch writes them all.
  if (text === null || text.trim() === "")
    return savedWith(book, { ready: true, disk: {}, reading: false, broken: "" });
  const got = savedParse(text);
  if ("error" in got) return savedUnread(book, got.error);
  const kept = book.ready && book.broken === "" && savedSame(got.all, book.disk);
  return savedWith(book, {
    ready: true,
    all: kept ? book.all : savedOver(got.all, book.mine),
    disk: got.all,
    reading: false,
    broken: "",
  });
}

/** the file is there but can't be used: patches stay in memory. */
export function savedUnread(book: SavedBook, reason: string): SavedBook {
  return savedWith(book, { ready: true, reading: false, broken: reason });
}

/** a write ended. a failed one keeps its patches for the next. */
export function savedWritten(book: SavedBook, ok: boolean): SavedBook {
  const sent = book.sent ?? { mine: {}, all: book.disk };
  return ok
    ? savedWith(book, { disk: sent.all, sent: null, stale: true })
    : savedWith(book, { mine: savedOver(sent.mine, book.mine), sent: null, stale: true, held: true });
}

/** what to do now: read the file, write `text`, or (false, "") nothing. */
export function savedNext(book: SavedBook): { readonly book: SavedBook; readonly read: boolean; readonly text: string } {
  const nothing = { read: false, text: "" };
  if (book.reading || book.sent !== null || book.held) return Object.assign({ book }, nothing);
  if (book.stale) return { book: savedWith(book, { reading: true, stale: false }), read: true, text: "" };
  if (!book.ready || book.broken !== "" || Object.keys(book.mine).length === 0) return Object.assign({ book }, nothing);
  // patched back to what's there already.
  if (savedSame(book.all, book.disk)) return Object.assign({ book: savedWith(book, { mine: {} }) }, nothing);
  return {
    book: savedWith(book, { mine: {}, sent: { mine: book.mine, all: book.all } }),
    read: false,
    text: JSON.stringify(book.all, null, 2) + "\n",
  };
}
