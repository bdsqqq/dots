/**
 * app shortcuts (`NSUserKeyEquivalents`) kept in step between a live defaults domain and a
 * tracked json file. a per-machine baseline (the last state both sides agreed on) says which
 * side changed each key, so UI edits flow to the file, hand edits flow to the system, and
 * deletions work in both directions. operations take explicit deps and know nothing about
 * argv, events, notifications or exit codes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** menu item title -> key string, e.g. { "Go to Folder…": "@o" } (@ ⌘, $ ⇧, ~ ⌥, ^ ⌃). */
export type Shortcuts = Record<string, string>;

export interface Deps {
  /** the live value; an absent key is an empty map, not an error. */
  readLive(domain: string): Shortcuts;
  /** replace only NSUserKeyEquivalents in the domain; an empty map removes the key. */
  writeLive(domain: string, value: Shortcuts): void;
  /** null only when the file does not exist; throws `invalid-file` on anything that is not json. */
  readFile(path: string): Shortcuts | null;
  writeFile(path: string, value: Shortcuts): void;
  /** run `fn` while holding an exclusive lock named by `path`; throws `busy` if it cannot be taken. */
  lock<T>(path: string, fn: () => T): T;
}

export type Input = {
  domain: string;
  /** the tracked, hand-editable file. it must exist: `{}` clears every shortcut, absence is an error. */
  file: string;
  /** last state both sides agreed on. local to one machine, never tracked. */
  baseline: string;
};

export type Plan = {
  /** `unreadable` is treated like `missing`: no deletions are inferred, nothing is destroyed. */
  baseline: "present" | "missing" | "unreadable";
  /** titles whose value moves file -> live (added, changed or removed). */
  toLive: string[];
  /** titles whose value moves live -> file. */
  toFile: string[];
  /** titles both sides changed differently since the baseline. live wins. also listed in toFile. */
  conflicts: string[];
  itemCount: number;
  next: { live: Shortcuts; file: Shortcuts; baseline: Shortcuts };
  /** what was read, so a writer can tell whether either side moved before it wrote. */
  seen: { live: Shortcuts; file: Shortcuts };
};
export type SyncResult = Omit<Plan, "next" | "seen"> & { status: "unchanged" | "synced" | "conflict-resolved" };

export class ShortcutError extends Error {
  code: "invalid-file" | "invalid-live" | "write-failed" | "busy";
  constructor(code: ShortcutError["code"], message: string) { super(message); this.code = code; }
}

// a lone surrogate, which argv and xml would silently turn into U+FFFD (String.isWellFormed needs a newer tsconfig lib).
const wellFormed = (t: string) => !/\p{Surrogate}/u.test(t);

/** titles like `__proto__` and `constructor` are ordinary data here, so every map has no prototype. */
const dict = (src: Shortcuts = {}): Shortcuts => Object.assign(Object.create(null), src);

function validate(value: unknown, code: ShortcutError["code"]): Shortcuts {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ShortcutError(code, "not an object");
  for (const [title, keys] of Object.entries(value)) {
    if (!title || typeof keys !== "string" || !keys) throw new ShortcutError(code, `bad entry for "${title}"`);
    // a lone surrogate cannot survive argv or xml, so it would silently become another title.
    if (!wellFormed(title) || !wellFormed(keys)) throw new ShortcutError(code, "ill-formed unicode");
  }
  return dict(value as Shortcuts);
}
const sorted = (s: Shortcuts): Shortcuts => Object.assign(Object.create(null), Object.fromEntries(Object.entries(s).sort(([a], [b]) => a.localeCompare(b))));
const same = (a: Shortcuts, b: Shortcuts) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const has = (s: Shortcuts, t: string) => Object.hasOwn(s, t);

/** read both sides and decide, per key, who changed it. writes nothing. */
export function plan(deps: Deps, input: Input): Plan {
  const live = validate(deps.readLive(input.domain), "invalid-live");
  // an invalid or missing file fails here, before anything is written to either side.
  const read = deps.readFile(input.file);
  if (read === null) throw new ShortcutError("invalid-file", "the shortcuts file does not exist");
  const file = validate(read, "invalid-file");
  let baseline = dict(), baselineState: Plan["baseline"] = "missing";
  try {
    const b = deps.readFile(input.baseline);
    if (b) { baseline = validate(b, "invalid-file"); baselineState = "present"; }
  } catch { baselineState = "unreadable"; }

  const out: Plan = { baseline: baselineState, toLive: [], toFile: [], conflicts: [], itemCount: 0,
    next: { live: dict(live), file: dict(file), baseline: dict() }, seen: { live: dict(live), file: dict(file) } };
  const set = (side: Shortcuts, title: string, value: string | undefined) => {
    if (value === undefined) delete side[title]; else side[title] = value;
  };
  for (const title of new Set([...Object.keys(live), ...Object.keys(file), ...Object.keys(baseline)])) {
    const [l, f, b] = [live, file, baseline].map(s => (has(s, title) ? s[title] : undefined));
    if (l !== f) {
      if (l === b) { out.toLive.push(title); set(out.next.live, title, f); }
      else if (f === b) { out.toFile.push(title); set(out.next.file, title, l); }
      else { out.conflicts.push(title); out.toFile.push(title); set(out.next.file, title, l); }
    }
    // after this run both sides hold next.live[title]; that is what they now agree on.
    set(out.next.baseline, title, out.next.live[title]);
  }
  out.itemCount = Object.keys(out.next.live).length;
  return out;
}

/**
 * bring both sides and the baseline to the same state. one run at a time per baseline: a second
 * caller waits, so it can never write a plan made from a state the first has already replaced.
 * live is written first: if that fails nothing else changed. if either side moved between the
 * read and the write (an edit in System Settings, or in an editor), the plan is made again.
 */
export function sync(deps: Deps, input: Input): SyncResult {
  return deps.lock(`${input.baseline}.lock`, () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const p = plan(deps, input);
      const moved = !same(p.seen.live, validate(deps.readLive(input.domain), "invalid-live"))
        || !same(p.seen.file, validate(deps.readFile(input.file) ?? {}, "invalid-file"));
      if (moved) continue;
      return commit(deps, input, p);
    }
    throw new ShortcutError("busy", "shortcuts kept changing while syncing");
  });
}

function commit(deps: Deps, input: Input, p: Plan): SyncResult {
  const { next, seen: _seen, ...summary } = p;
  if (p.toLive.length) {
    try { deps.writeLive(input.domain, sorted(next.live)); } catch { throw new ShortcutError("write-failed", "could not write the live shortcuts"); }
  }
  if (p.toFile.length) {
    try { deps.writeFile(input.file, sorted(next.file)); } catch { throw new ShortcutError("write-failed", "could not write the shortcuts file"); }
  }
  let baselineNow: Shortcuts | null = null;
  try { baselineNow = deps.readFile(input.baseline); } catch { /* rewritten below */ }
  if (p.baseline !== "present" || !baselineNow || !same(baselineNow, next.baseline)) {
    try { deps.writeFile(input.baseline, sorted(next.baseline)); } catch { throw new ShortcutError("write-failed", "could not record the baseline"); }
  }
  const status = p.conflicts.length ? "conflict-resolved" : p.toLive.length || p.toFile.length ? "synced" : "unchanged";
  return { ...summary, status };
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

export const nativeDeps: Deps = {
  readLive(domain) {
    const xml = execFileSync("defaults", ["export", domain, "-"], { encoding: "utf8" });
    // extract one key: NSGlobalDomain also holds <data>/<date> values that cannot be json at all.
    const r = spawnSync("plutil", ["-extract", "NSUserKeyEquivalents", "json", "-o", "-", "-"], { encoding: "utf8", input: xml });
    if (r.status === 0) return JSON.parse(r.stdout);
    if (/No value at that key path/.test(r.stderr)) return {};
    throw new ShortcutError("invalid-live", "plutil could not read the domain");
  },
  writeLive(domain, value) {
    const entries = Object.entries(value);
    if (!entries.length) {
      const r = spawnSync("defaults", ["delete", domain, "NSUserKeyEquivalents"]);
      // a failed delete is fine only if the key really is gone; never report a clear that did not happen.
      if (r.status !== 0 && Object.keys(this.readLive(domain)).length) throw new Error("defaults delete failed");
      return;
    }
    // an xml plist, not `-dict k v`: defaults parses values like "@[" or "@{" as old-style plist syntax and rejects them.
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const xml = `<dict>${entries.map(([k, v]) => `<key>${esc(k)}</key><string>${esc(v)}</string>`).join("")}</dict>`;
    execFileSync("defaults", ["write", domain, "NSUserKeyEquivalents", xml]);
  },
  readFile(path) {
    let text: string;
    try { text = readFileSync(path, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new ShortcutError("invalid-file", "unreadable json"); }
    // JSON `null` is not "no file": returning it would read as absence and clear everything.
    if (parsed === null) throw new ShortcutError("invalid-file", "json null");
    return parsed as Shortcuts;
  },
  writeFile(path, value) {
    // temp + rename: a reader never sees a half-written file.
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
    renameSync(tmp, path);
  },
  lock(path, fn) {
    mkdirSync(dirname(path), { recursive: true });
    const deadline = Date.now() + 10_000;
    for (;;) {
      try { mkdirSync(path); writeFileSync(`${path}/pid`, String(process.pid)); break; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        // a holder that died (or never wrote its pid and is long gone) must not block forever.
        let stale = false;
        try { stale = !alive(Number(readFileSync(`${path}/pid`, "utf8"))); }
        catch { stale = Date.now() - statSync(path).mtimeMs > 5_000 && !readdirSync(path).includes("pid"); }
        if (stale) { rmSync(path, { recursive: true, force: true }); continue; }
        if (Date.now() > deadline) throw new ShortcutError("busy", "another sync is running");
        sleep(100);
      }
    }
    try { return fn(); } finally { rmSync(path, { recursive: true, force: true }); }
  },
};
