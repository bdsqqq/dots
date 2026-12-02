import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativeDeps, plan, ShortcutError, sync, type Deps, type Shortcuts } from "./core.ts";
import { main, message, parse } from "./cli.ts";
import { createEventLogger, type ServiceEvent } from "../service-events/events.ts";

const onMac = { skip: process.platform !== "darwin" && "uses defaults and plutil" };
// a scratch domain, never NSGlobalDomain: tests must not touch real shortcuts.
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "shortcuts-"));
  const domain = `poc.macos-shortcuts.test.${process.pid}.${Math.random().toString(36).slice(2)}`;
  const input = { domain, file: join(dir, "app-shortcuts.json"), baseline: join(dir, "state", "baseline.json") };
  return {
    ...input, input,
    live: () => nativeDeps.readLive(domain),
    setLive: (v: Shortcuts) => nativeDeps.writeLive(domain, v),
    file: () => JSON.parse(readFileSync(input.file, "utf8")) as Shortcuts,
    setFile: (v: unknown) => writeFileSync(input.file, typeof v === "string" ? v : JSON.stringify(v)),
    base: () => JSON.parse(readFileSync(input.baseline, "utf8")) as Shortcuts,
    done: () => { try { execFileSync("defaults", ["delete", domain]); } catch { /* never written */ } },
  };
};
const keys = { "Go to Folder…": "@o", Back: "@←", Open: "@↩" };
// characters that defaults would otherwise parse as plist syntax or markup.
const awkward = { "Quote \"Me\"": "@\"", "A & B <c>": "@[", "Braces": "@{", "Paren (x)": "@(", Backslash: "@\\" };

test("first run on a fresh machine: the file seeds live, nothing is deleted", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys);
    const r = sync(nativeDeps, f.input);
    assert.deepEqual([r.status, r.baseline, r.toLive.length, r.toFile.length], ["synced", "missing", 3, 0]);
    assert.deepEqual(f.live(), keys);
    assert.deepEqual(f.base(), keys);
  } finally { f.done(); }
});

test("first run with an existing system: both sides are unioned, live wins a disagreement", onMac, () => {
  const f = fixture();
  try {
    f.setLive({ Back: "@x", "UI Only": "@~u" });
    f.setFile({ Back: "@←", "File Only": "@~f" });
    const r = sync(nativeDeps, f.input);
    assert.equal(r.status, "conflict-resolved");
    assert.deepEqual(r.conflicts, ["Back"]);
    assert.deepEqual(f.live(), { Back: "@x", "UI Only": "@~u", "File Only": "@~f" });
    assert.deepEqual(f.file(), f.live());
  } finally { f.done(); }
});

test("a UI edit flows to the file; unchanged runs afterwards write nothing", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    f.setLive({ ...keys, "UI Add": "@~a" });
    const r = sync(nativeDeps, f.input);
    assert.deepEqual([r.status, r.toFile, r.toLive], ["synced", ["UI Add"], []]);
    assert.deepEqual(f.file(), { ...keys, "UI Add": "@~a" });
    const mtimes = [f.input.file, f.input.baseline].map(p => statSync(p, { bigint: true }).mtimeNs);
    assert.equal(sync(nativeDeps, f.input).status, "unchanged");
    assert.deepEqual([f.input.file, f.input.baseline].map(p => statSync(p, { bigint: true }).mtimeNs), mtimes);
  } finally { f.done(); }
});

test("a hand edit of the file flows to the system: add, change and delete", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    const { Open: _gone, ...rest } = keys;
    f.setFile({ ...rest, Back: "@[", "Hand Add": "@~h" });
    const r = sync(nativeDeps, f.input);
    assert.deepEqual(r.toLive.sort(), ["Back", "Hand Add", "Open"]);
    assert.deepEqual(f.live(), { ...rest, Back: "@[", "Hand Add": "@~h" });
    assert.deepEqual(f.base(), f.live());
  } finally { f.done(); }
});

test("a UI deletion flows to the file and is not restored by the next sync", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    const { Open: _gone, ...rest } = keys;
    f.setLive(rest);
    assert.equal(sync(nativeDeps, f.input).status, "synced");
    assert.deepEqual(f.file(), rest);
    assert.deepEqual(f.live(), rest);
  } finally { f.done(); }
});

test("deleting every shortcut removes the live key instead of leaving an empty dict", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    f.setFile({});
    sync(nativeDeps, f.input);
    assert.deepEqual(f.live(), {});
    assert.equal(sync(nativeDeps, f.input).status, "unchanged");
  } finally { f.done(); }
});

test("edits to different keys on both sides merge", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    f.setLive({ ...keys, "UI Add": "@~a" });
    f.setFile({ ...keys, "Hand Add": "@~h" });
    const r = sync(nativeDeps, f.input);
    assert.deepEqual([r.status, r.toFile, r.toLive], ["synced", ["UI Add"], ["Hand Add"]]);
    const merged = { ...keys, "UI Add": "@~a", "Hand Add": "@~h" };
    assert.deepEqual([f.live(), f.file(), f.base()], [merged, merged, merged]);
  } finally { f.done(); }
});

test("the same key changed differently on both sides: live wins and it is reported", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    f.setLive({ ...keys, Back: "@1" });
    f.setFile({ ...keys, Back: "@2" });
    const r = sync(nativeDeps, f.input);
    assert.deepEqual([r.status, r.conflicts], ["conflict-resolved", ["Back"]]);
    assert.equal(f.file().Back, "@1");
    assert.equal(f.live().Back, "@1");
  } finally { f.done(); }
});

test("an invalid hand edit fails before either side or the baseline changes", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    f.setLive({ ...keys, "UI Add": "@~a" });
    for (const bad of ["{nope", '{"Back": 3}', "[]", '{"": "@x"}']) {
      f.setFile(bad);
      assert.throws(() => sync(nativeDeps, f.input), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-file", bad);
    }
    assert.deepEqual(f.live(), { ...keys, "UI Add": "@~a" });
    assert.deepEqual(f.base(), keys);
    assert.equal(readFileSync(f.input.file, "utf8"), '{"": "@x"}');
  } finally { f.done(); }
});

test("a missing or corrupt baseline never infers deletions", onMac, () => {
  for (const corrupt of [false, true]) {
    const f = fixture();
    try {
      f.setFile(keys); sync(nativeDeps, f.input);
      f.setLive({ ...keys, "UI Add": "@~a" });
      writeFileSync(f.input.baseline, corrupt ? "{nope" : "{}");
      if (!corrupt) execFileSync("rm", ["-f", f.input.baseline]);
      const r = sync(nativeDeps, f.input);
      assert.equal(r.baseline, corrupt ? "unreadable" : "missing");
      assert.deepEqual(f.live(), { ...keys, "UI Add": "@~a" });
      assert.deepEqual(f.file(), { ...keys, "UI Add": "@~a" });
      assert.deepEqual(f.base(), f.file());
    } finally { f.done(); }
  }
});

test("a failed live write leaves the file, the baseline and the next run intact", () => {
  const files = new Map<string, Shortcuts>([["f", { A: "@a", B: "@b" }], ["b", { A: "@a" }]]);
  let live: Shortcuts = { A: "@a" }, failWrites = true;
  const deps: Deps = {
    readLive: () => live,
    writeLive: (_d, v) => { if (failWrites) throw new Error("boom"); live = v; },
    readFile: p => files.get(p) ?? null,
    lock: (_p, fn) => fn(),
    writeFile: (p, v) => void files.set(p, v),
  };
  const input = { domain: "d", file: "f", baseline: "b" };
  assert.throws(() => sync(deps, input), (e: unknown) => e instanceof ShortcutError && e.code === "write-failed");
  assert.deepEqual({ ...files.get("f") }, { A: "@a", B: "@b" });
  assert.deepEqual({ ...files.get("b") }, { A: "@a" });
  failWrites = false;
  assert.equal(sync(deps, input).status, "synced");
  assert.deepEqual([{ ...live }, { ...files.get("b") }], [{ A: "@a", B: "@b" }, { A: "@a", B: "@b" }]);
});

test("running sync twice is a no-op the second time, whatever the first did", onMac, () => {
  const f = fixture();
  try {
    f.setLive({ A: "@a", C: "@c" }); f.setFile({ A: "@z", B: "@b" });
    sync(nativeDeps, f.input);
    assert.equal(sync(nativeDeps, f.input).status, "unchanged");
  } finally { f.done(); }
});

test("plan writes nothing", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); f.setLive({ Back: "@x" });
    const p = plan(nativeDeps, f.input);
    assert.deepEqual(p.conflicts, ["Back"]);
    assert.deepEqual(f.live(), { Back: "@x" });
    assert.throws(() => readFileSync(f.input.baseline));
  } finally { f.done(); }
});

test("reads NSUserKeyEquivalents from a domain holding data and date values; writes only that key", onMac, () => {
  const f = fixture();
  try {
    execFileSync("defaults", ["write", f.domain, "blob", "-data", "deadbeef"]);
    execFileSync("defaults", ["write", f.domain, "when", "-date", "2026-12-02 00:00:00 +0000"]);
    assert.deepEqual(f.live(), {});
    f.setLive({ Back: "@←" });
    assert.deepEqual(f.live(), { Back: "@←" });
    f.setLive({});
    assert.equal(execFileSync("defaults", ["read", f.domain, "blob"], { encoding: "utf8" }).trim().length > 0, true);
  } finally { f.done(); }
});

test("cli: one event per run, with the direction and the reason", onMac, () => {
  const f = fixture(), events: ServiceEvent[] = [], sent: string[] = [];
  const log = createEventLogger("macos-shortcuts", { sink: e => events.push(e) });
  const run = (...a: string[]) => main([...a, "--file", f.input.file, "--domain", f.domain, "--baseline", f.input.baseline], nativeDeps, log, m => sent.push(m));
  try {
    f.setFile(keys);
    assert.equal(run("sync", "--notify"), 0);          // file -> live
    f.setLive({ ...keys, "UI Add": "@~a" });
    assert.equal(run("sync", "--notify"), 0);          // live -> file
    assert.equal(run("sync", "--notify"), 0);          // nothing
    f.setFile({ ...keys, "UI Add": "@~b" });
    f.setLive({ ...keys, "UI Add": "@~c" });
    assert.equal(run("sync", "--notify"), 0);          // conflict
    f.setFile("{nope");
    assert.equal(run("sync", "--notify"), 1);          // invalid
    assert.equal(run("bogus"), 2);
    assert.deepEqual(events.map(e => [e.operation, e.outcome, e.context.reasonCode, e.context.toFileCount, e.context.toLiveCount]), [
      ["shortcuts.sync", "succeeded", "synced", 0, 3],
      ["shortcuts.sync", "succeeded", "synced", 1, 0],
      ["shortcuts.sync", "skipped", "unchanged", 0, 0],
      ["shortcuts.sync", "degraded", "conflict_resolved", 1, 0],
      ["shortcuts.sync", "failed", "invalid_file", undefined, undefined],
    ]);
    assert.deepEqual(sent, [
      "applied 3 shortcut changes from app-shortcuts.json",
      "saved 1 shortcut change to app-shortcuts.json",
      "saved 1 shortcut change to app-shortcuts.json (1 edited in both places: the system won)",
    ]);
  } finally { f.done(); }
});

test("cli: --notify is opt-in, and status reports drift without changing anything", onMac, () => {
  const f = fixture(), sent: string[] = [];
  const log = createEventLogger("macos-shortcuts", { sink: () => {} });
  const run = (...a: string[]) => main([...a, "--file", f.input.file, "--domain", f.domain, "--baseline", f.input.baseline], nativeDeps, log, m => sent.push(m));
  try {
    f.setFile(keys);
    assert.equal(run("status"), 0);
    assert.deepEqual(f.live(), {});
    assert.equal(run("sync"), 0);
    assert.deepEqual(sent, []);
    assert.deepEqual(f.live(), keys);
  } finally { f.done(); }
});

test("cli parsing: baseline defaults outside the repo; bad flags are usage errors", () => {
  assert.match(parse(["sync", "--file", "x"]).baseline, /\.local\/state\/macos-shortcuts\/NSGlobalDomain\.json$/);
  for (const bad of [[], ["capture", "--file", "x"], ["sync"], ["sync", "--file"], ["sync", "--file", "x", "--nope", "1"]]) {
    assert.throws(() => parse(bad), /usage|needs/, bad.join(" "));
  }
  assert.equal(message({ toFile: [], toLive: [], conflicts: [], baseline: "present" }), undefined);
});

test("awkward titles and keys survive a round trip through real defaults", onMac, () => {
  const f = fixture();
  try {
    f.setLive(awkward);
    assert.deepEqual(f.live(), awkward);
    f.setFile(awkward);
    assert.equal(sync(nativeDeps, f.input).status, "unchanged"); // already equal; the baseline is still recorded
    assert.deepEqual(f.base(), awkward);
    f.setFile({ ...awkward, Extra: "@~e" });
    assert.equal(sync(nativeDeps, f.input).status, "synced");
    assert.deepEqual(f.live(), { ...awkward, Extra: "@~e" });
    assert.equal(sync(nativeDeps, f.input).status, "unchanged");
  } finally { f.done(); }
});

test("S1: a missing or null tracked file is an error that changes nothing; {} is the way to clear", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    for (const bad of ["null", "false", "0", '"x"']) {
      f.setFile(bad);
      assert.throws(() => sync(nativeDeps, f.input), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-file", bad);
      assert.deepEqual(f.live(), keys);
    }
    execFileSync("rm", ["-f", f.input.file]);
    assert.throws(() => sync(nativeDeps, f.input), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-file");
    assert.deepEqual([f.live(), f.base()], [keys, keys]);
    f.setFile({});
    assert.equal(sync(nativeDeps, f.input).status, "synced");
    assert.deepEqual(f.live(), {});
  } finally { f.done(); }
});

test("S2: overlapping syncs cannot erase an edit another run saved", onMac, () => {
  const f = fixture();
  try {
    f.setFile(keys); sync(nativeDeps, f.input);
    // a second caller arrives while the first holds the lock and is about to write.
    let nested: unknown;
    const racing: Deps = { ...nativeDeps, writeLive: (d, v) => {
      try { sync({ ...nativeDeps, lock: (_p, fn) => fn() }, f.input); } catch (e) { nested = e; }
      nativeDeps.writeLive(d, v);
    } };
    f.setFile({ ...keys, Mine: "@~m" });
    sync(racing, f.input);
    assert.equal(nested, undefined);
    assert.deepEqual([f.live(), f.file(), f.base()].map(s => s.Mine), ["@~m", "@~m", "@~m"]);
    // and the real lock really excludes a second holder
    const dir = join(mkdtempSync(join(tmpdir(), "lock-")), "x.lock");  // a file, taken with lockf
    nativeDeps.lock(dir, () => assert.throws(() => execFileSync(process.execPath, ["--experimental-strip-types", "-e",
      `import("${new URL("./core.ts", import.meta.url).href}").then(m => m.nativeDeps.lock(${JSON.stringify(dir)}, () => {}))`],
      { timeout: 1500, stdio: "pipe" })));
  } finally { f.done(); }
});

test("S2: a side that moves between the read and the write is re-planned, not overwritten", () => {
  const files = new Map<string, Shortcuts>([["f", { A: "@a" }], ["b", { A: "@a" }]]);
  let live: Shortcuts = { A: "@a" }, reads = 0;
  const deps: Deps = {
    // the UI edits live right after the first snapshot
    readLive: () => { if (++reads === 2) live = { A: "@a", Late: "@~l" }; return { ...live }; },
    writeLive: (_d, v) => { live = v; },
    readFile: p => files.get(p) ?? null, writeFile: (p, v) => void files.set(p, v), lock: (_p, fn) => fn(),
  };
  files.set("f", { A: "@a", B: "@b" });
  sync(deps, { domain: "d", file: "f", baseline: "b" });
  assert.deepEqual({ ...live }, { A: "@a", B: "@b", Late: "@~l" });
  assert.deepEqual({ ...files.get("f") }, { ...live });
});

test("S4: a failed defaults delete is an error unless the key is really gone", onMac, () => {
  const f = fixture();
  try {
    f.setLive(keys);
    const shim = join(mkdtempSync(join(tmpdir(), "shim-")), "defaults");
    writeFileSync(shim, '#!/bin/sh\n[ "$1" = delete ] && exit 1\nexec /usr/bin/defaults "$@"\n', { mode: 0o755 });
    const old = process.env.PATH; process.env.PATH = `${join(shim, "..")}:${old}`;
    try { assert.throws(() => nativeDeps.writeLive(f.domain, {}), /delete failed/); } finally { process.env.PATH = old; }
    assert.deepEqual(f.live(), keys);
    f.setLive({});   // key really absent: a failing delete of nothing is fine
    nativeDeps.writeLive(f.domain, {});
  } finally { f.done(); }
});

test("S5/S7: __proto__, constructor and ill-formed unicode are data or a clear error, never silently wrong", onMac, () => {
  const f = fixture();
  try {
    const odd = JSON.parse('{"__proto__":"@p","constructor":"@c","toString":"@t","Open":"@o"}') as Shortcuts;
    f.setFile(JSON.stringify(odd));
    const r = sync(nativeDeps, f.input);
    assert.equal(r.toLive.length, 4);
    assert.deepEqual(Object.entries(f.live()).sort(), Object.entries(odd).sort());
    assert.equal(sync(nativeDeps, f.input).status, "unchanged");
    f.setFile(JSON.stringify({ ...odd, constructor: undefined }));   // delete one
    assert.equal(sync(nativeDeps, f.input).status, "synced");
    assert.equal(Object.hasOwn(f.live(), "constructor"), false);
    f.setFile('{"bad\\ud800":"@x"}');
    assert.throws(() => sync(nativeDeps, f.input), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-file");
  } finally { f.done(); }
});

test("S8: with no baseline the notification says the sides differed, not that both were edited", () => {
  const base = { toFile: ["a"], toLive: [], conflicts: ["a"] };
  assert.match(message({ ...base, baseline: "present" })!, /edited in both places/);
  assert.match(message({ ...base, baseline: "missing" })!, /1 differed/);
});

test("S2: sync holds the baseline's lock from the first read to the baseline write, and releases it on failure", () => {
  const trace: string[] = [];
  const files = new Map<string, Shortcuts>([["f", { A: "@a", B: "@b" }], ["b", { A: "@a" }]]);
  let live: Shortcuts = { A: "@a" }, fail = false;
  const deps: Deps = {
    readLive: () => { trace.push("readLive"); return { ...live }; },
    writeLive: (_d, v) => { trace.push("writeLive"); if (fail) throw new Error("boom"); live = v; },
    readFile: p => files.get(p) ?? null,
    writeFile: (p, v) => { trace.push(`write:${p}`); files.set(p, v); },
    lock: (p, fn) => { trace.push(`lock:${p}`); try { return fn(); } finally { trace.push("unlock"); } },
  };
  sync(deps, { domain: "d", file: "f", baseline: "b" });
  assert.equal(trace[0], "lock:b.lock");
  assert.equal(trace.at(-1), "unlock");
  assert.ok(trace.indexOf("readLive") > 0 && trace.indexOf("write:b") < trace.lastIndexOf("unlock"));
  trace.length = 0; fail = true; files.set("f", { A: "@a", B: "@b", C: "@c" });
  assert.throws(() => sync(deps, { domain: "d", file: "f", baseline: "b" }));
  assert.equal(trace.at(-1), "unlock");
});

// the lock is tested from separate processes, because that is the only place a lock can fail.
const coreUrl = new URL("./core.ts", import.meta.url).href;
const child = (code: string, timeout = 8000) => execFileSync(process.execPath, ["--experimental-strip-types", "-e",
  `import("${coreUrl}").then(async m => { ${code} })`], { timeout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("R2-1/R3-1: the lock excludes a second process for the whole of fn, and a SIGKILLed holder never blocks anyone", onMac, async () => {
  const path = join(mkdtempSync(join(tmpdir(), "lock-")), "x.lock");
  const { spawn } = await import("node:child_process");
  const holder = spawn(process.execPath, ["--experimental-strip-types", "-e",
    `import("${coreUrl}").then(m => m.nativeDeps.lock(${JSON.stringify(path)}, () => { console.log("held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }))`],
    { stdio: ["ignore", "pipe", "pipe"] });
  try {
    // bounded: a holder that fails to start must fail the test, not hang it.
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("holder never took the lock")), 15000);
      holder.stdout.once("data", () => { clearTimeout(t); res(); });
      holder.once("exit", code => { clearTimeout(t); rej(new Error(`holder exited early (${code})`)); });
    });
    // while it is held, a second process is refused as busy, not as a timeout of the test harness
    const contender = spawnSync(process.execPath, ["--experimental-strip-types", "-e",
      `import("${coreUrl}").then(m => { try { m.nativeDeps.lock(${JSON.stringify(path)}, () => console.log("ENTERED")); } catch (e) { console.log(e.code); } })`],
      { timeout: 25000, encoding: "utf8" });
    assert.equal(contender.stdout.trim(), "busy");
  } finally { holder.kill("SIGKILL"); }
  await new Promise(res => holder.once("exit", res));
  // the kernel dropped the lock with the process: the next run takes it at once, no stale file to reclaim
  const started = Date.now();
  assert.equal(child(`console.log(m.nativeDeps.lock(${JSON.stringify(path)}, () => "entered"))`).trim(), "entered");
  assert.ok(Date.now() - started < 5000);
});

test("R3-1: a lock is released when fn throws, and cannot be lost by anything but this process closing it", onMac, () => {
  const path = join(mkdtempSync(join(tmpdir(), "lock-")), "x.lock");
  assert.throws(() => nativeDeps.lock(path, () => { throw new Error("boom"); }), /boom/);
  assert.equal(nativeDeps.lock(path, () => "again"), "again");
  // no helper process exists to be killed: while fn runs, there is nothing but our own descriptor holding the lock
  nativeDeps.lock(path, () => {
    assert.equal(spawnSync("pgrep", ["-f", `lockf.*${path}`]).status, 1);
    const other = spawnSync("/usr/bin/lockf", ["-t", "1", "-k", path, "true"], { encoding: "utf8" });
    assert.equal(other.status, 75);
  });
});

test("R2-1: two processes syncing at once both complete and agree", onMac, async () => {
  const f = fixture();
  try {
    f.setFile({ A: "@a" }); sync(nativeDeps, f.input);
    f.setFile({ A: "@a", B: "@b" });
    const run = (extra: string) => child(`console.log(m.sync(m.nativeDeps, ${JSON.stringify(f.input)}).status); ${extra}`);
    const { spawn } = await import("node:child_process");
    const exits = await Promise.all([1, 2, 3].map(() => new Promise<number | null>(res => {
      const p = spawn(process.execPath, ["--experimental-strip-types", "-e",
        `import("${coreUrl}").then(m => m.sync(m.nativeDeps, ${JSON.stringify(f.input)}))`], { stdio: "ignore" });
      p.once("exit", res);
    })));
    assert.deepEqual(exits, [0, 0, 0]);
    assert.deepEqual([f.live(), f.file(), f.base()], [{ A: "@a", B: "@b" }, { A: "@a", B: "@b" }, { A: "@a", B: "@b" }]);
    void run;
  } finally { f.done(); }
});

test("R2-2: a tracked file deleted between the read and the recheck is an error, not a clear", () => {
  const files = new Map<string, Shortcuts>([["f", {}], ["b", { Open: "@o" }]]);
  let live: Shortcuts = { Open: "@o" }, cleared = false, fileReads = 0;
  const deps: Deps = {
    readLive: () => ({ ...live }),
    writeLive: (_d, v) => { live = v; cleared ||= !Object.keys(v).length; },
    readFile: p => { if (p === "f" && ++fileReads === 2) files.delete("f"); return files.get(p) ?? null; },
    writeFile: (p, v) => void files.set(p, v), lock: (_p, fn) => fn(),
  };
  assert.throws(() => sync(deps, { domain: "d", file: "f", baseline: "b" }), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-file");
  assert.equal(cleared, false);
  assert.deepEqual({ ...live }, { Open: "@o" });
});

test("R2-3: key order and canonically-equivalent titles never exhaust the re-plan", () => {
  const e1 = "\u00e9", e2 = "e\u0301";   // é and e + combining acute: distinct titles that localeCompare ties
  const files = new Map<string, Shortcuts>([["f", { [e1]: "@1", [e2]: "@2" }], ["b", { [e1]: "@1", [e2]: "@2" }]]);
  let flip = false;
  const deps: Deps = {
    readLive: () => (flip = !flip) ? { [e1]: "@1", [e2]: "@2" } : { [e2]: "@2", [e1]: "@1" },
    writeLive: () => assert.fail("nothing to write"),
    readFile: p => files.get(p) ?? null, writeFile: (p, v) => void files.set(p, v), lock: (_p, fn) => fn(),
  };
  assert.equal(sync(deps, { domain: "d", file: "f", baseline: "b" }).status, "unchanged");
  assert.deepEqual(Object.keys(files.get("f")!).sort(), [e1, e2].sort());
});

test("R2-4: a failed delete is an error even when the key is an empty dict", onMac, () => {
  const f = fixture();
  try {
    execFileSync("defaults", ["write", f.domain, "NSUserKeyEquivalents", "-dict"]);   // present, empty
    const shim = join(mkdtempSync(join(tmpdir(), "shim-")), "defaults");
    writeFileSync(shim, '#!/bin/sh\n[ "$1" = delete ] && exit 1\nexec /usr/bin/defaults "$@"\n', { mode: 0o755 });
    const old = process.env.PATH; process.env.PATH = `${join(shim, "..")}:${old}`;
    try { assert.throws(() => nativeDeps.writeLive(f.domain, {}), /delete failed/); } finally { process.env.PATH = old; }
  } finally { f.done(); }
});

test("R2-5: status prints the summary, not the shortcut maps", onMac, () => {
  const f = fixture(), out: string[] = [], real = console.log;
  console.log = (m: string) => void out.push(m);
  try {
    f.setFile(keys);
    main(["status", "--file", f.input.file, "--domain", f.domain, "--baseline", f.input.baseline], nativeDeps, createEventLogger("macos-shortcuts", { sink: () => {} }));
  } finally { console.log = real; f.done(); }
  assert.deepEqual(Object.keys(JSON.parse(out[0])).sort(), ["baseline", "conflicts", "itemCount", "toFile", "toLive"]);
});

test("R3-3: a broken presence probe is an error, never a clear that did not happen", onMac, () => {
  const f = fixture();
  try {
    f.setLive(keys);
    const dir = mkdtempSync(join(tmpdir(), "shim-"));
    writeFileSync(join(dir, "defaults"), '#!/bin/sh\n[ "$1" = delete ] && exit 1\nexec /usr/bin/defaults "$@"\n', { mode: 0o755 });
    // plutil -extract ... raw fails for a reason that is not "no value at that key path"
    writeFileSync(join(dir, "plutil"), '#!/bin/sh\ncase "$*" in *raw*) echo "plutil: boom" >&2; exit 1;; esac\nexec /usr/bin/plutil "$@"\n', { mode: 0o755 });
    const old = process.env.PATH; process.env.PATH = `${dir}:${old}`;
    try { assert.throws(() => nativeDeps.writeLive(f.domain, {}), (e: unknown) => e instanceof ShortcutError && e.code === "invalid-live"); }
    finally { process.env.PATH = old; }
    assert.deepEqual(f.live(), keys);
  } finally { f.done(); }
});
