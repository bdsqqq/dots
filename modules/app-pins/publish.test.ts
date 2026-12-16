import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { message, publish, publishFile } from "./publish.ts";
import { AppPinError, loadApps, type BundleApp as App, type Deps } from "./pins.ts";

const onMac = { skip: process.platform !== "darwin" && "reads bundle versions with plutil" };

// isolated git: no user config, hooks, signing, or credentials leak in or out.
const env = { ...process.env, HOME: "/nonexistent", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.test", GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test", GIT_ALLOW_PROTOCOL: "file", LC_ALL: "C" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function plist(path: string, version: string) {
  mkdirSync(join(path, "Contents"), { recursive: true });
  writeFileSync(join(path, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.demo</string><key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string></dict></plist>`);
}
const pin = (version: string) => `${JSON.stringify({ schemaVersion: 1, app: "demo", version, build: version,
  darwin: { arm64: { url: `https://example.test/Demo-${version}.zip`, sha256: createHash("sha256").update(version).digest("hex"), format: "zip" } } }, null, 2)}\n`;

function fixture(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "app-pins-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git"), user = join(root, "user");
  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(root, "clone", remote, user);
  mkdirSync(join(user, "modules/demo"), { recursive: true });
  writeFileSync(join(user, "modules/demo/app-pin.json"), pin("1.0.0"));
  writeFileSync(join(user, "notes.md"), "committed\n");
  git(user, "add", "."); git(user, "commit", "-m", "initial"); git(user, "push", "origin", "main");
  const spec: App = { name: "demo", bundle: join(root, "apps/Demo.app"), bundleId: "dev.demo", pin: "modules/demo/app-pin.json",
    compare: "short", feed: { kind: "github", repo: "o/demo", tag: "v{version}", asset: "Demo-{version}.zip" } };
  const deps = (onFetch?: () => void): Deps => ({
    run: (command, args) => execFileSync(command, args, { encoding: "utf8" }),
    text: async url => {
      onFetch?.();
      const version = /tags\/v([^/]+)$/.exec(url)![1];
      return JSON.stringify({ assets: [{ name: `Demo-${version}.zip`, browser_download_url: `https://example.test/Demo-${version}.zip`,
        digest: `sha256:${createHash("sha256").update(version).digest("hex")}` }] });
    },
    download: async () => { throw new Error("publish must not download artifacts"); },
  });
  return { root, remote, user, spec, deps, options: { remote, cacheDir: join(root, "caches"), host: "mbp-test", env } };
}

test("publishes a bump commit to main with host provenance", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  const r = await publish(f.spec, f.deps(), f.options);
  assert.equal(r.status, "published");
  const log = git(f.remote, "log", "-1", "--format=%s%n%n%b", "main");
  assert.equal(log, "bump demo (auto-committed from mbp-test)\n\n1.0.0 -> 1.2.0");
  assert.equal(git(f.remote, "show", "main:modules/demo/app-pin.json"), pin("1.2.0").trim());
  assert.equal(git(f.remote, "diff", "--name-only", "main~1", "main"), "modules/demo/app-pin.json", "only the pin changes");
  assert.equal((await publish(f.spec, f.deps(), f.options)).status, "unchanged", "no empty commits");
});

test("the user's checkout is untouched, whatever state it is in", onMac, async t => {
  const f = fixture(t);
  // dirty tracked file, untracked file, staged change, and a conflicting local pin edit.
  writeFileSync(join(f.user, "notes.md"), "uncommitted edit\n");
  writeFileSync(join(f.user, "scratch.txt"), "untracked\n");
  writeFileSync(join(f.user, "modules/demo/app-pin.json"), pin("0.9.0"));
  git(f.user, "add", "modules/demo/app-pin.json");
  git(f.user, "switch", "-c", "elsewhere");
  const before = [git(f.user, "status", "--porcelain=v1"), git(f.user, "rev-parse", "HEAD"), git(f.user, "branch", "--show-current"),
    readFileSync(join(f.user, ".git/index")).toString("base64")];
  plist(f.spec.bundle, "1.2.0");
  assert.equal((await publish(f.spec, f.deps(), f.options)).status, "published");
  const after = [git(f.user, "status", "--porcelain=v1"), git(f.user, "rev-parse", "HEAD"), git(f.user, "branch", "--show-current"),
    readFileSync(join(f.user, ".git/index")).toString("base64")];
  assert.deepEqual(after, before);
  assert.equal(readFileSync(join(f.user, "notes.md"), "utf8"), "uncommitted edit\n");
});

test("a concurrent push to main is preserved: the bump retries on top of it", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  let raced = false;
  // another host pushes an unrelated commit while this one resolves the feed.
  const deps = f.deps(() => {
    if (raced) return;
    raced = true;
    const other = join(f.root, "other");
    git(f.root, "clone", f.remote, other);
    writeFileSync(join(other, "notes.md"), "from another host\n");
    git(other, "commit", "-am", "unrelated"); git(other, "push", "origin", "main");
  });
  const r = await publish(f.spec, deps, f.options);
  assert.equal(r.status, "published");
  assert.equal(r.attempts, 2);
  assert.equal(git(f.remote, "log", "--format=%s", "main"), "bump demo (auto-committed from mbp-test)\nunrelated\ninitial");
  assert.equal(git(f.remote, "show", "main:notes.md"), "from another host");
});

test("losing a race to a newer pin from another host is a no-op, not a downgrade", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  let raced = false;
  const deps = f.deps(() => {
    if (raced) return;
    raced = true;
    const other = join(f.root, "other");
    git(f.root, "clone", f.remote, other);
    writeFileSync(join(other, "modules/demo/app-pin.json"), pin("1.3.0"));
    git(other, "commit", "-am", "bump demo (auto-committed from mbp-other)"); git(other, "push", "origin", "main");
  });
  assert.equal((await publish(f.spec, deps, f.options)).status, "unchanged");
  assert.equal(git(f.remote, "log", "-1", "--format=%s", "main"), "bump demo (auto-committed from mbp-other)");
  assert.match(git(f.remote, "show", "main:modules/demo/app-pin.json"), /1\.3\.0/);
});

test("agents for different apps publish concurrently without sharing git state", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  const other: App = { ...f.spec, name: "demo2", pin: "modules/demo2/app-pin.json" };
  const results = await Promise.all([publish(f.spec, f.deps(), f.options), publish(other, f.deps(), f.options)]);
  assert.deepEqual(results.map(r => r.status), ["published", "published"]);
  assert.deepEqual(git(f.remote, "log", "--format=%s", "main").split("\n").slice(0, 2).sort(),
    ["bump demo (auto-committed from mbp-test)", "bump demo2 (auto-committed from mbp-test)"]);
});

test("a cache left half-built by a crash is rebuilt, not trusted", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  mkdirSync(join(f.options.cacheDir, "demo.git"), { recursive: true }); // crash before HEAD existed
  assert.equal((await publish(f.spec, f.deps(), f.options)).status, "published");
});

test("an unchanged app is decided from the local clone, with no network at all", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  assert.equal((await publish(f.spec, f.deps(), f.options)).status, "published");
  // break every network path: an unreachable remote and a feed that throws.
  const offline: Deps = { ...f.deps(), text: async () => { throw new Error("network used"); } };
  const r = await publish(f.spec, offline, { ...f.options, remote: join(f.root, "missing.git") });
  assert.deepEqual([r.status, r.networkSkipped, r.attempts], ["unchanged", true, 0]);
});

test("a clone that lags main still publishes a newer install, and never downgrades", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  await publish(f.spec, f.deps(), f.options);                 // clone now knows 1.2.0
  const other = join(f.root, "other");                         // another mac pushes 1.5.0
  git(f.root, "clone", f.remote, other);
  writeFileSync(join(other, "modules/demo/app-pin.json"), pin("1.5.0"));
  git(other, "commit", "-am", "bump demo (auto-committed from mbp-other)"); git(other, "push", "origin", "main");
  plist(f.spec.bundle, "1.3.0");                               // newer than the stale clone, older than main
  const r = await publish(f.spec, f.deps(), f.options);
  assert.deepEqual([r.status, r.networkSkipped], ["unchanged", false], "stale clone forces a fetch; main wins");
  assert.match(git(f.remote, "show", "main:modules/demo/app-pin.json"), /1\.5\.0/);
});

test("every bump commit says what changed, including metadata-only bumps", () => {
  const app = loadApps().rex;
  assert.equal(message(app, "mbp-m2", { status: "recorded", from: "0.1.0 (1)", to: "0.1.0 (2)", linuxAdvanced: false, changed: true }),
    "bump rex (auto-committed from mbp-m2)\n\n0.1.0 (1) -> 0.1.0 (2)\n");
  assert.equal(message(app, "mbp-m2", { status: "unchanged", from: "0.1.0 (2)", to: "0.1.0 (2)", linuxAdvanced: false, changed: true }),
    "bump rex (auto-committed from mbp-m2)\n\n0.1.0 (2): pin metadata updated, version unchanged.\n");
});

test("an old fetch is not trusted: linux follow-ups settled elsewhere are picked up", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  await publish(f.spec, f.deps(), f.options);                       // local clone: 1.2.0, fetched now
  const other = join(f.root, "other");                               // another mac pushes 1.3.0
  git(f.root, "clone", f.remote, other);
  writeFileSync(join(other, "modules/demo/app-pin.json"), pin("1.3.0"));
  git(other, "commit", "-am", "bump demo (auto-committed from mbp-other)"); git(other, "push", "origin", "main");
  const offline: Deps = { ...f.deps(), text: async () => { throw new Error("network used"); } };
  assert.equal((await publish(f.spec, offline, f.options)).networkSkipped, true, "a recent fetch decides offline");
  const stale = await publish(f.spec, f.deps(), { ...f.options, maxStaleMs: 0 });
  assert.equal(stale.networkSkipped, false, "past the window, main is fetched again");
  assert.equal(stale.status === "unchanged" && "record" in stale && stale.record.from, "1.3.0", "and its newer pin is seen");
});

test("the offline path still rejects a foreign bundle", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  await publish(f.spec, f.deps(), f.options);
  const impostor = { ...f.spec, bundleId: "dev.someone-else" };
  await assert.rejects(publish(impostor, f.deps(), f.options), (e: unknown) => e instanceof AppPinError && e.code === "bundle_identity_mismatch");
});

test("offline no-op results still name the build they checked", onMac, async t => {
  const f = fixture(t);
  plist(f.spec.bundle, "1.2.0");
  await publish(f.spec, f.deps(), f.options);
  const r = await publish(f.spec, f.deps(), f.options);
  assert.ok(r.status === "unchanged" && r.networkSkipped);
  assert.deepEqual([r.from, r.to], ["1.2.0", "1.2.0"]);
});

const skill = "modules/agents/skills/demo/SKILL.md";
function fileFixture(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "app-pins-file-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git"), user = join(root, "user");
  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(root, "clone", remote, user);
  mkdirSync(join(user, "modules/agents/skills/demo"), { recursive: true });
  writeFileSync(join(user, skill), "v1\n");
  writeFileSync(join(user, "notes.md"), "committed\n");
  git(user, "add", "."); git(user, "commit", "-m", "initial"); git(user, "push", "origin", "main");
  const file = { name: "demo-skill", path: skill };
  const options = (repo = user, host = "mbp-test") => ({ repo, remote, host, cacheDir: join(root, `caches-${host}`), env });
  return { root, remote, user, file, options };
}

test("a rewritten repo file is published alone, and the checkout is untouched", async t => {
  const f = fileFixture(t);
  writeFileSync(join(f.user, "notes.md"), "uncommitted edit\n");
  writeFileSync(join(f.user, skill), "v2\n");
  const before = [git(f.user, "status", "--porcelain=v1"), readFileSync(join(f.user, ".git/index")).toString("base64")];
  const r = await publishFile(f.file, f.options());
  assert.equal(r.status, "published");
  assert.equal(git(f.remote, "log", "-1", "--format=%s", "main"), "bump demo-skill (auto-committed from mbp-test)");
  assert.equal(git(f.remote, "diff", "--name-only", "main~1", "main"), skill, "only the file changes");
  assert.equal(git(f.remote, "show", `main:${skill}`), "v2");
  assert.deepEqual([git(f.user, "status", "--porcelain=v1"), readFileSync(join(f.user, ".git/index")).toString("base64")], before);
  assert.equal((await publishFile(f.file, f.options())).status, "unchanged", "no empty commits");
});

test("a file equal to the checkout's HEAD is never pushed, so a stale checkout can't revert main", async t => {
  const f = fileFixture(t);
  const other = join(f.root, "other");
  git(f.root, "clone", f.remote, other);
  writeFileSync(join(other, skill), "v3\n");
  git(other, "commit", "-am", "newer elsewhere"); git(other, "push", "origin", "main");
  const r = await publishFile(f.file, { ...f.options(), remote: join(f.root, "missing.git") });
  assert.deepEqual([r.status, r.networkSkipped], ["clean", true], "decided without the network");
  assert.equal(git(f.remote, "show", `main:${skill}`), "v3");
});

test("last writer wins: an older write still replaces a newer main", async t => {
  const f = fileFixture(t);
  const other = join(f.root, "other");
  git(f.root, "clone", f.remote, other);
  writeFileSync(join(other, skill), "v3\n");
  git(other, "commit", "-am", "newer elsewhere"); git(other, "push", "origin", "main");
  writeFileSync(join(f.user, skill), "v2\n");
  assert.equal((await publishFile(f.file, f.options())).status, "published");
  assert.equal(git(f.remote, "show", `main:${skill}`), "v2");
  assert.equal(git(f.remote, "log", "--format=%s", "main"), "bump demo-skill (auto-committed from mbp-test)\nnewer elsewhere\ninitial");
});

test("two macs seeing the same synced write make one commit", async t => {
  const f = fileFixture(t);
  const twin = join(f.root, "twin");
  git(f.root, "clone", f.remote, twin);
  for (const dir of [f.user, twin]) writeFileSync(join(dir, skill), "v2\n");
  const results = await Promise.all([publishFile(f.file, f.options(f.user, "mac-a")), publishFile(f.file, f.options(twin, "mac-b"))]);
  assert.deepEqual(results.map(r => r.status).sort(), ["published", "unchanged"]);
  assert.equal(git(f.remote, "rev-list", "--count", "main"), "2");
});

test("a rejected push is retried after a refetch", async t => {
  const f = fileFixture(t);
  writeFileSync(join(f.user, skill), "v2\n");
  // the server refuses the first push, as when main moves between fetch and push.
  const marker = join(f.root, "rejected-once");
  writeFileSync(join(f.remote, "hooks/pre-receive"), `#!/bin/sh\n[ -e "${marker}" ] && exit 0\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
  const r = await publishFile(f.file, f.options());
  assert.deepEqual([r.status, r.attempts], ["published", 2]);
  assert.equal(git(f.remote, "show", `main:${skill}`), "v2");
  assert.equal(git(f.remote, "rev-list", "--count", "main"), "2");
});

test("a missing file is absent, not a deletion", async t => {
  const f = fileFixture(t);
  rmSync(join(f.user, skill));
  const r = await publishFile(f.file, f.options());
  assert.equal(r.status, "absent");
  assert.equal(git(f.remote, "show", `main:${skill}`), "v1");
});

// the demo app owns the file and is pinned at 1.2.0 on main; the local install varies.
function gatedFixture(t: { after: (f: () => void) => void }, installed: string | null) {
  const f = fileFixture(t);
  mkdirSync(join(f.user, "modules/demo"), { recursive: true });
  writeFileSync(join(f.user, "modules/demo/app-pin.json"), pin("1.2.0"));
  git(f.user, "add", "."); git(f.user, "commit", "-m", "pin demo"); git(f.user, "push", "origin", "main");
  const app: App = { name: "demo", bundle: join(f.root, "apps/Demo.app"), bundleId: "dev.demo", pin: "modules/demo/app-pin.json",
    compare: "short", feed: { kind: "github", repo: "o/demo", tag: "v{version}", asset: "Demo-{version}.zip" } };
  if (installed) plist(app.bundle, installed);
  writeFileSync(join(f.user, skill), "v2\n");
  const deps: Deps = { run: (command, args) => execFileSync(command, args, { encoding: "utf8" }),
    text: async () => { throw new Error("no feed"); }, download: async () => { throw new Error("no download"); } };
  return { ...f, file: { ...f.file, app }, deps };
}

test("a write from an app older than its pin on main is not published", onMac, async t => {
  const f = gatedFixture(t, "1.0.0");
  const r = await publishFile(f.file, f.options(), f.deps);
  assert.ok(r.status === "app_below_pin");
  assert.deepEqual([r.installed, r.pinned], ["1.0.0", "1.2.0"]);
  assert.equal(git(f.remote, "show", `main:${skill}`), "v1");
});

test("a write from an app at or above its pin is published", onMac, async t => {
  for (const installed of ["1.2.0", "1.3.0"]) {
    const f = gatedFixture(t, installed);
    assert.equal((await publishFile(f.file, f.options(), f.deps)).status, "published", installed);
    assert.equal(git(f.remote, "show", `main:${skill}`), "v2");
  }
});

test("a write with the owning app missing is not published", onMac, async t => {
  const f = gatedFixture(t, null);
  assert.equal((await publishFile(f.file, f.options(), f.deps)).status, "app_absent");
  assert.equal(git(f.remote, "show", `main:${skill}`), "v1");
});

test("the gate reads the pin on fetched main, not the checkout", onMac, async t => {
  // the checkout still pins 1.2.0, but another mac raised main's pin to 1.3.0.
  const f = gatedFixture(t, "1.2.0");
  const other = join(f.root, "other");
  git(f.root, "clone", f.remote, other);
  writeFileSync(join(other, "modules/demo/app-pin.json"), pin("1.3.0"));
  git(other, "commit", "-am", "bump demo"); git(other, "push", "origin", "main");
  assert.equal((await publishFile(f.file, f.options(), f.deps)).status, "app_below_pin");
});
