/**
 * app shortcuts (`NSUserKeyEquivalents`) kept in step between a live defaults domain and a
 * tracked json file. a per-machine baseline (the last state both sides agreed on) says which
 * side changed each key, so UI edits flow to the file, hand edits flow to the system, and
 * deletions work in both directions. operations take explicit deps and know nothing about
 * argv, events, notifications or exit codes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** menu item title -> key string, e.g. { "Go to Folder…": "@o" } (@ ⌘, $ ⇧, ~ ⌥, ^ ⌃). */
export type Shortcuts = Record<string, string>;

export interface Deps {
  /** the live value; an absent key is an empty map, not an error. */
  readLive(domain: string): Shortcuts;
  /** replace only NSUserKeyEquivalents in the domain; an empty map removes the key. */
  writeLive(domain: string, value: Shortcuts): void;
  /** null when the file does not exist; throws on unreadable json. */
  readFile(path: string): Shortcuts | null;
  writeFile(path: string, value: Shortcuts): void;
}

export type Input = {
  domain: string;
  /** the tracked, hand-editable file. */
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
};
export type SyncResult = Omit<Plan, "next"> & { status: "unchanged" | "synced" | "conflict-resolved" };

export class ShortcutError extends Error {
  code: "invalid-file" | "invalid-live" | "write-failed";
  constructor(code: ShortcutError["code"], message: string) { super(message); this.code = code; }
}

function validate(value: unknown, code: ShortcutError["code"]): Shortcuts {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ShortcutError(code, "not an object");
  for (const [title, keys] of Object.entries(value)) {
    if (!title || typeof keys !== "string" || !keys) throw new ShortcutError(code, `bad entry for "${title}"`);
  }
  return value as Shortcuts;
}
const sorted = (s: Shortcuts): Shortcuts => Object.fromEntries(Object.entries(s).sort(([a], [b]) => a.localeCompare(b)));
const same = (a: Shortcuts, b: Shortcuts) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** read both sides and decide, per key, who changed it. writes nothing. */
export function plan(deps: Deps, input: Input): Plan {
  const live = validate(deps.readLive(input.domain), "invalid-live");
  // an invalid file fails here, before anything is written to either side.
  const file = validate(deps.readFile(input.file) ?? {}, "invalid-file");
  let baseline: Shortcuts = {}, baselineState: Plan["baseline"] = "missing";
  try {
    const read = deps.readFile(input.baseline);
    if (read) { baseline = validate(read, "invalid-file"); baselineState = "present"; }
  } catch { baselineState = "unreadable"; }

  const out: Plan = { baseline: baselineState, toLive: [], toFile: [], conflicts: [], itemCount: 0,
    next: { live: { ...live }, file: { ...file }, baseline: {} } };

  const set = (side: Shortcuts, title: string, value: string | undefined) => {
    if (value === undefined) delete side[title]; else side[title] = value;
  };
  for (const title of new Set([...Object.keys(live), ...Object.keys(file), ...Object.keys(baseline)])) {
    const [l, f, b] = [live[title], file[title], baseline[title]];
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
 * bring both sides and the baseline to the same state. live is written first: if that fails,
 * nothing else changed and the next run re-plans from the same inputs. running it again after a
 * partial failure is safe because each step converges on the same agreed state.
 */
export function sync(deps: Deps, input: Input): SyncResult {
  const p = plan(deps, input);
  const { next, ...summary } = p;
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
      spawnSync("defaults", ["delete", domain, "NSUserKeyEquivalents"]); // absent already is fine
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
    try { return JSON.parse(text); } catch { throw new ShortcutError("invalid-file", "unreadable json"); }
  },
  writeFile(path, value) {
    // temp + rename: a reader never sees a half-written file.
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
    renameSync(tmp, path);
  },
};
