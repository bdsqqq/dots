import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { align as alignWith, discover } from "./git-align.ts";

let ignores = "";
const align = (repo: string, options = {}) => alignWith(repo, { ignores, ...options });

/** real repositories: `desk` publishes to `origin`; `lap` gets desk's files the way syncthing delivers them. */
function fleet(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "git-align-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git"), desk = join(root, "desk"), lap = join(root, "lap");
  ignores = join(root, "ignore-common");
  writeFileSync(ignores, "**/build\n");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const configure = (repo: string) => {
    for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["commit.gpgsign", "false"]])
      git(repo, "config", key!, value!);
  };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", desk]);
  configure(desk);
  const write = (repo: string, files: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) { unlinkSync(join(repo, path)); continue; }
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
  };
  const commit = (repo: string, files: Record<string, string | null>, message = "change") => {
    write(repo, files);
    git(repo, "add", "-A", "-f", ".");
    git(repo, "commit", "-q", "-m", message);
    return git(repo, "rev-parse", "HEAD");
  };
  const push = (...args: string[]) => git(desk, "push", "-q", ...args, "origin", "main");
  commit(desk, { "a.txt": "a1\n", "b.txt": "b1\n" }, "first");
  git(desk, "remote", "add", "origin", origin);
  git(desk, "push", "-q", "-u", "origin", "main");
  execFileSync("git", ["clone", "-q", origin, lap]);
  configure(lap);
  const head = (repo = lap) => git(repo, "rev-parse", "HEAD");
  const status = () => git(lap, "status", "--porcelain");
  /** run the command with a `git` that does something extra when it is about to move the branch. */
  const cli = (onUpdate = "", repo = lap) => {
    const bin = mkdtempSync(join(root, "bin-"));
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" update-ref -m "*) ${onUpdate || ":"};; esac\nexec '${real}' "$@"\n`.replaceAll("REAL", `'${real}'`), { mode: 0o755 });
    return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), repo],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  };
  return { root, origin, desk, lap, git, write, commit, push, head, status, cli };
}

test("moves the branch once the published files are here", async t => {
  const f = fleet(t);
  const published = f.commit(f.desk, { "a.txt": "a2\n", "new/c.txt": "c1\n", "b.txt": null });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n", "new/c.txt": "c1\n", "b.txt": null });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(f.status(), "");
  assert.equal((await align(f.lap)).status, "current");
});

test("waits for files that still have an older published version", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n", "new.txt": "n\n", "b.txt": null });
  f.push();
  const result = (await align(f.lap));
  assert.equal(result.status, "waiting");
  assert.deepEqual(result.waitingFor, ["a.txt", "b.txt", "new.txt"]);
  assert.equal(f.head(), before);
  assert.equal(readFileSync(join(f.lap, "a.txt"), "utf8"), "a1\n");
  assert.ok(existsSync(join(f.lap, "b.txt")));
});

test("a version published between HEAD and the tip is also still on its way", async t => {
  const f = fleet(t);
  const middle = f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "a.txt": "a3\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.deepEqual((await align(f.lap)).waitingFor, ["a.txt"]);
  assert.equal(f.head(), middle);
  assert.equal(f.status(), "");
});

test("a change published only on the remote doesn't hold back the ones that arrived", async t => {
  const f = fleet(t);
  const arrived = f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "b.txt": "b2\n" }, "bump");
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const result = (await align(f.lap));
  assert.deepEqual([result.status, result.reason, result.waitingFor], ["aligned", "partly_arrived", ["b.txt"]]);
  assert.equal(f.head(), arrived);
});

test("unpublished edits don't block, and stay as edits", async t => {
  const f = fleet(t);
  const published = f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\nunpublished\n", "b.txt": "also unpublished\n", "scratch.txt": "s\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(readFileSync(join(f.lap, "a.txt"), "utf8"), "a2\nunpublished\n");
  assert.deepEqual(f.status().split("\n").map(line => line.trim()), ["M a.txt", "M b.txt", "?? scratch.txt"]);
});

test("a rewritten history is followed, and the old commits stay reachable", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "big.bin": "binary\n" }, "dropped by the rewrite");
  f.commit(f.desk, { "a.txt": "a2\n" }, "kept");
  f.push();
  f.git(f.lap, "pull", "-q");
  const old = f.head();
  // drop the middle commit, as a purge does: it has no counterpart on the new history.
  f.git(f.desk, "rebase", "-q", "--onto", "HEAD~2", "HEAD~1", "main");
  f.push("--force");
  assert.deepEqual((await align(f.lap)).waitingFor, ["big.bin"]);
  f.write(f.lap, { "big.bin": null });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
  assert.equal(f.git(f.lap, "rev-parse", `refs/git-align/${old}`), old);
  assert.equal(f.status(), "");
});

test("without the upstream's reflog, rewritten commits are recognized by patch", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" }, "same change");
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.desk, "commit", "-q", "--amend", "-m", "same change, new hash");
  f.push("--force");
  f.git(f.lap, "reflog", "expire", "--expire=all", "refs/remotes/origin/main");
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("commits that were never published block, also after a rewrite", async t => {
  const f = fleet(t);
  const local = f.commit(f.lap, { "mine.txt": "m\n" }, "local");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).reason, "local_commits");
  f.git(f.desk, "commit", "-q", "--amend", "-m", "rewritten");
  f.push("--force");
  assert.equal((await align(f.lap)).reason, "local_commits");
  assert.equal(f.head(), local);
});

test("a local reword, empty commit or merge is unpublished, though its patch isn't new", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.lap, "commit", "-q", "--amend", "-m", "better message");
  assert.equal((await align(f.lap)).reason, "local_commits");
  f.git(f.lap, "reset", "-q", "origin/main");
  f.git(f.lap, "commit", "-q", "--allow-empty", "-m", "empty");
  const empty = f.head();
  assert.equal((await align(f.lap)).reason, "local_commits");
  assert.equal(f.head(), empty);
});

test("staging, a running git command and an unfinished merge block", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n", "b.txt": "staged\n" });
  f.git(f.lap, "add", "b.txt");
  assert.equal((await align(f.lap)).reason, "staged_changes");
  assert.equal(f.git(f.lap, "diff", "--cached", "--name-only"), "b.txt");
  f.git(f.lap, "reset", "-q");
  writeFileSync(join(f.lap, ".git/index.lock"), "");
  assert.equal((await align(f.lap)).reason, "index_locked");
  assert.ok(existsSync(join(f.lap, ".git/index.lock")), "someone else's lock is left alone");
  unlinkSync(join(f.lap, ".git/index.lock"));
  writeFileSync(join(f.lap, ".git/MERGE_HEAD"), `${before}\n`);
  assert.equal((await align(f.lap)).reason, "git_operation_active");
  unlinkSync(join(f.lap, ".git/MERGE_HEAD"));
  assert.equal(f.head(), before);
  assert.equal((await align(f.lap)).status, "aligned");
  assert.ok(!existsSync(join(f.lap, ".git/index.lock")));
});

test("paths syncthing ignores are not waited for", async t => {
  const f = fleet(t);
  // the repository has its own rule for the same path, which must not hide the shared one.
  writeFileSync(join(f.lap, ".git/info/exclude"), "build/\n");
  const published = f.commit(f.desk, { "build/out.txt": "o\n", "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), published);
});

test("compares modes, links and unusual names", async t => {
  const f = fleet(t);
  const odd = "sp ace/ünï\nline.txt";
  f.write(f.desk, { [odd]: "x\n" });
  symlinkSync("a.txt", join(f.desk, "link"));
  chmodSync(join(f.desk, "b.txt"), 0o755);
  const published = f.commit(f.desk, {});
  f.push();
  f.write(f.lap, { [odd]: "x\n" });
  assert.deepEqual((await align(f.lap)).waitingFor, ["b.txt", "link"]);
  symlinkSync("a.txt", join(f.lap, "link"));
  chmodSync(join(f.lap, "b.txt"), 0o755);
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(f.status(), "");
});

test("a merged branch counts through its merge, wherever HEAD was on it", async t => {
  const f = fleet(t);
  f.git(f.desk, "switch", "-q", "-c", "side");
  f.commit(f.desk, { "side.txt": "s1\n" }, "side");
  const side = f.head(f.desk);
  f.git(f.desk, "switch", "-q", "main");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.git(f.desk, "merge", "-q", "--no-ff", "side", "-m", "merge side");
  f.push();
  f.git(f.lap, "fetch", "-q");
  f.git(f.lap, "reset", "-q", "--hard", side);
  assert.deepEqual((await align(f.lap)).waitingFor, ["a.txt"]);
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("a dry run changes nothing", async t => {
  const f = fleet(t);
  const before = f.head();
  const published = f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const result = (await align(f.lap, { dryRun: true }));
  assert.deepEqual([result.status, result.revision, f.head()], ["aligned", published, before]);
});

test("skips checkouts without a branch to follow", async t => {
  const f = fleet(t);
  f.git(f.lap, "worktree", "add", "-q", "-b", "other", "../linked");
  assert.equal((await align(join(f.lap, "../linked"))).reason, "linked_checkout");
  f.git(f.lap, "switch", "-q", "-c", "local-only");
  assert.equal((await align(f.lap)).reason, "no_upstream");
  f.git(f.lap, "switch", "-q", "--detach");
  assert.equal((await align(f.lap)).reason, "detached_head");
  f.git(f.lap, "switch", "-q", "main");
  f.git(f.lap, "remote", "set-url", "origin", join(f.lap, "../gone.git"));
  assert.equal((await align(f.lap)).reason, "fetch_failed");
});

test("finds checkouts in what syncthing says is synced", async t => {
  const f = fleet(t);
  const root = dirname(f.lap), directory = { type: "FILE_INFO_TYPE_DIRECTORY" }, here = { global: directory, local: directory };
  const checkout = (path: string) => mkdirSync(join(root, path, ".git"), { recursive: true });
  for (const path of ["lap/nested", "lap/Node_Modules/dep", "lap/logs.d/x", "gone", "local-only", "caf\u00e9"]) checkout(path);
  symlinkSync(f.desk, join(root, "now-a-link"));
  const answers: Record<string, unknown> = {
    "config/folders": [{ id: "x y", path: root }, { id: "off", path: root, paused: true }],
    "db/ignores?folder=x%20y": { expanded: ["(?d)(?i)**/node_modules", "/lap/*.d", "(?i)other"] },
    "db/file?folder=x%20y&file=lap": here,
    "db/file?folder=x%20y&file=lap%2Fnested": here,
    // the name as syncthing stores it, whichever form the disk gives back.
    "db/file?folder=x%20y&file=caf%C3%A9": here,
    // on disk, but syncthing ignores it, has no entry for it, or saw it deleted elsewhere.
    "db/file?folder=x%20y&file=desk": { global: directory, local: { ...directory, ignored: true, invalid: true } },
    "db/file?folder=x%20y&file=local-only": null,
    "db/file?folder=x%20y&file=gone": { global: { ...directory, deleted: true }, local: directory },
  };
  const asked: string[] = [];
  const found = await discover(async path => { assert.ok(path in answers, path); asked.push(path); return answers[path]; });
  assert.deepEqual(found, ["caf\u00e9", "lap", "lap/nested"].map(path => join(root, path)));
  // ignored trees are passed by, so nothing asks about what is inside them.
  assert.ok(!asked.some(path => /Node_Modules|logs\.d|now-a-link/.test(path)), asked.join("\n"));
});

test("an exception among the ignore patterns leaves the decision to syncthing's index", async t => {
  const f = fleet(t);
  const root = dirname(f.lap), directory = { type: "FILE_INFO_TYPE_DIRECTORY" }, here = { global: directory, local: directory };
  mkdirSync(join(root, "lap/node_modules/kept/.git"), { recursive: true });
  mkdirSync(join(root, "lap/node_modules/dropped/.git"), { recursive: true });
  const answers: Record<string, unknown> = {
    "config/folders": [{ id: "x", path: root }],
    "db/ignores?folder=x": { expanded: ["!/lap/node_modules/kept", "**/node_modules", "desk"] },
    "db/file?folder=x&file=lap": here,
    "db/file?folder=x&file=lap%2Fnode_modules%2Fkept": here,
    "db/file?folder=x&file=lap%2Fnode_modules%2Fdropped": null,
    "db/file?folder=x&file=desk": null,
  };
  assert.deepEqual(await discover(async path => { assert.ok(path in answers, path); return answers[path]; }),
    [f.lap, join(f.lap, "node_modules/kept")]);
});

test("the synced folder itself can be the checkout", async t => {
  const f = fleet(t);
  const answers: Record<string, unknown> = { "config/folders": [{ id: "x", path: f.lap }], "db/ignores?folder=x": { expanded: [] } };
  assert.deepEqual(await discover(async path => { assert.ok(path in answers, path); return answers[path]; }), [f.lap]);
});

test("a github remote is fetched over https first, and over ssh when that fails", async t => {
  const f = fleet(t);
  // an ssh address for github that this checkout resolves to the local origin, so nothing leaves the machine.
  f.git(f.lap, "config", `url.${dirname(f.origin)}/.insteadOf`, "git@github.com:t/");
  f.git(f.lap, "remote", "set-url", "origin", "git@github.com:t/origin.git");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const run = (httpsWorks: boolean) => {
    const bin = mkdtempSync(join(f.root, "bin-")), log = join(bin, "fetches");
    writeFileSync(join(bin, "git"), `#!/bin/sh
case " $* " in *" fetch "*)
  case " $* " in
    *url.https://github.com/.insteadOf=*) echo "https nosystem=$GIT_CONFIG_NOSYSTEM" >> '${log}'; ${httpsWorks ? ":" : "exit 1"};;
    *) echo ssh >> '${log}';;
  esac;;
esac
exec '${real}' "$@"
`, { mode: 0o755 });
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), f.lap],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return { result, fetches: readFileSync(log, "utf8").trim().split("\n") };
  };
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const fallback = run(false);
  assert.match(fallback.result.stdout, /^aligned/);
  assert.deepEqual(fallback.fetches, ["https nosystem=1", "ssh"]);
  const direct = run(true);
  assert.match(direct.result.stdout, /^current/);
  assert.deepEqual(direct.fetches, ["https nosystem=1"]);
});

test("a remote that isn't github over ssh is fetched as configured", async t => {
  const f = fleet(t);
  const bin = mkdtempSync(join(f.root, "bin-")), log = join(bin, "fetches");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" fetch "*) echo "$*" >> '${log}';; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), f.lap],
    { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.match(result.stdout, /^current/);
  const fetches = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(fetches.length, 1);
  assert.doesNotMatch(fetches[0]!, /insteadOf/);
});

test("repositories are fetched at the same time, and reported in the order given", async t => {
  const f = fleet(t);
  const bin = mkdtempSync(join(f.root, "bin-")), marks = mkdtempSync(join(f.root, "marks-"));
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  // each fetch waits until the other has started too. one after another, the first would give up and fail.
  writeFileSync(join(bin, "git"), `#!/bin/sh
case " $* " in *" fetch "*)
  : > '${marks}'/$$
  tries=0
  while [ "$(ls '${marks}' | wc -l)" -lt 2 ]; do
    tries=$((tries + 1)); [ "$tries" -gt 100 ] && exit 1
    sleep 0.1
  done;;
esac
exec '${real}' "$@"
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), f.lap, f.desk],
    { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n").map(line => line.split(/\s+/).slice(0, 3).join(" ")),
    [`current ${f.lap} at_upstream`, `current ${f.desk} at_upstream`]);
});

test("a local merge is unpublished, even when everything it merged was published", async t => {
  const f = fleet(t);
  f.git(f.desk, "switch", "-q", "-c", "side");
  f.commit(f.desk, { "side.txt": "s\n" });
  f.git(f.desk, "push", "-q", "origin", "side");
  f.git(f.desk, "switch", "-q", "main");
  f.git(f.lap, "fetch", "-q");
  f.git(f.lap, "merge", "-q", "--no-ff", "-m", "local merge", "origin/side");
  const merge = f.head();
  f.git(f.desk, "merge", "-q", "--ff-only", "side");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).reason, "local_commits");
  assert.equal(f.head(), merge);
});

test("a branch switched or moved while it runs is left alone", async t => {
  const f = fleet(t);
  const first = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.lap, "branch", "dev", first);
  f.commit(f.desk, { "b.txt": "b2\n" });
  f.push();
  f.write(f.lap, { "b.txt": "b2\n" });
  const before = f.head();
  // `git reset --soft` doesn't take the index lock.
  assert.match(f.cli(`REAL -C '${f.lap}' reset -q --soft ${first}`).stdout, /branch_changed/);
  assert.equal(f.head(), first);
  f.git(f.lap, "reset", "-q", "--soft", before);
  // neither does this, and it leaves the branch where it was.
  assert.match(f.cli(`REAL -C '${f.lap}' symbolic-ref HEAD refs/heads/dev`).stdout, /branch_changed/);
  assert.deepEqual([f.git(f.lap, "rev-parse", "main"), f.head()], [before, first]);
  f.git(f.lap, "symbolic-ref", "HEAD", "refs/heads/main");
  // the switch happens during the fetch.
  const pack = join(f.root, "upload-pack");
  writeFileSync(pack, `#!/bin/sh\n(unset GIT_DIR; git -C '${f.lap}' symbolic-ref HEAD refs/heads/dev)\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
  f.git(f.lap, "config", "remote.origin.uploadpack", pack);
  assert.equal((await align(f.lap)).reason, "branch_changed");
  assert.equal(f.git(f.lap, "rev-parse", "dev"), first);
  assert.equal(f.git(f.lap, "rev-parse", "main"), before);
});

test("a run that is cut short is completed by the next one", async t => {
  const f = fleet(t);
  // killed after the index is installed and before the branch moves; git then drops its transaction.
  const cut = `while read -r line; do [ "$line" = commit ] && kill -9 $PPID && exit; echo "$line"; done | REAL "$@"; exit`;
  for (const text of ["a2\n", "a3\n"]) {
    const before = f.head();
    const published = f.commit(f.desk, { "a.txt": text });
    f.push();
    f.write(f.lap, { "a.txt": text });
    assert.equal(f.cli(cut).signal, "SIGKILL");
    assert.equal(f.head(), before);
    assert.equal(f.status(), "M  a.txt");
    // more may be published in between.
    const later = f.commit(f.desk, { "b.txt": text });
    f.push();
    assert.equal((await align(f.lap)).revision, published);
    f.write(f.lap, { "b.txt": text });
    assert.equal((await align(f.lap)).revision, later);
    assert.equal(f.status(), "");
  }
});

test("staging that differs from every published commit still blocks after a cut", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n", "new.txt": "n\n" });
  f.git(f.lap, "add", "a.txt");
  f.git(f.lap, "add", "--intent-to-add", "new.txt");
  assert.equal((await align(f.lap)).reason, "staged_changes");
  f.git(f.lap, "rm", "-q", "--cached", "new.txt");
  assert.equal((await align(f.lap)).status, "aligned");
});

test("fetches only the upstream, whatever the remote is configured to write", async t => {
  const f = fleet(t);
  f.git(f.lap, "switch", "-q", "-c", "spare");
  const spare = f.commit(f.lap, { "mine.txt": "m\n" });
  f.git(f.lap, "switch", "-q", "main");
  f.git(f.lap, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/heads/spare");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.git(f.lap, "rev-parse", "spare"), spare);
  f.git(f.lap, "config", "--add", "branch.main.merge", "refs/heads/other");
  assert.equal((await align(f.lap)).reason, "several_upstreams");
});

test("a staged submodule change blocks, also when diffs hide submodules", async t => {
  const f = fleet(t);
  f.git(f.lap, "config", "diff.ignoreSubmodules", "all");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  f.git(f.lap, "update-index", "--add", "--cacheinfo", `160000,${f.head()},sub`);
  assert.equal((await align(f.lap)).reason, "staged_changes");
});

test("an empty .git doesn't lead to the repository around it", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  mkdirSync(join(f.lap, "nested/.git"), { recursive: true });
  assert.equal((await align(join(f.lap, "nested"))).reason, "not_a_checkout");
  assert.match(f.cli("", join(f.lap, "nested")).stdout, /not_a_checkout/);
  assert.equal(f.head(), before);
});

test("a remote that went back waits for the files to go back too", async t => {
  const f = fleet(t);
  const first = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.desk, "reset", "-q", "--hard", first);
  f.push("--force");
  assert.deepEqual((await align(f.lap)).waitingFor, ["a.txt"]);
  f.write(f.lap, { "a.txt": "a1\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), first);
});

test("a published revert doesn't make an undelivered commit look delivered", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "b.txt": "b2\n" });
  f.commit(f.desk, { "a.txt": "a1\n" });
  f.push();
  assert.equal((await align(f.lap)).status, "waiting");
  assert.equal(f.head(), before);
  f.write(f.lap, { "b.txt": "b2\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("follows a rewrite as far as its files have arrived", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  const old = f.head();
  f.git(f.desk, "commit", "-q", "--amend", "-m", "rewritten");
  const rewritten = f.head(f.desk);
  f.commit(f.desk, { "b.txt": "b2\n" });
  f.push("--force");
  assert.deepEqual((await align(f.lap)).waitingFor, ["b.txt"]);
  assert.equal(f.head(), rewritten);
  assert.equal(f.git(f.lap, "rev-parse", `refs/git-align/${old}`), old);
  assert.equal(f.status(), "");
});

test("a replaced commit doesn't pass for a published one", async t => {
  const f = fleet(t);
  const local = f.commit(f.lap, { "mine.txt": "m\n" });
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "fetch", "-q");
  f.git(f.lap, "replace", "--graft", "origin/main", local);
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).reason, "local_commits");
  assert.equal(f.head(), local);
});

test("a version withdrawn by a force-push counts as undelivered, not as an edit", async t => {
  const f = fleet(t);
  const first = f.head();
  f.commit(f.desk, { "a.txt": "a2\n", "b.txt": "b2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.deepEqual((await align(f.lap)).waitingFor, ["b.txt"]);
  f.git(f.desk, "reset", "-q", "--hard", first);
  f.commit(f.desk, { "a.txt": "a3\n", "b.txt": "b3\n" });
  f.push("--force");
  f.write(f.lap, { "b.txt": "b3\n" });
  assert.deepEqual((await align(f.lap)).waitingFor, ["a.txt"]);
  assert.equal(f.head(), first);
  f.write(f.lap, { "a.txt": "a3\n" });
  assert.equal((await align(f.lap)).status, "aligned");
});

test("reads names that git would unquote or take for a pathspec", async t => {
  const f = fleet(t);
  const names = ['"a.txt"', ":odd", ":(top)x", "return\r"];
  f.commit(f.desk, Object.fromEntries(names.map(name => [name, "1\n"])));
  f.push();
  f.git(f.lap, "pull", "-q");
  f.commit(f.desk, Object.fromEntries(names.map(name => [name, "2\n"])));
  f.push();
  assert.deepEqual((await align(f.lap)).waitingFor, [...names].sort());
});

test("staging made while it runs survives, even when the branch ends up where it was", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  // a commit just before the second check, undone just before the branch would move.
  const bin = join(f.root, "racing"), once = join(f.root, "once");
  mkdirSync(bin);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(f.root, "private.txt"), "private\n");
  writeFileSync(join(bin, "git"), `#!/bin/sh
g() { env -u GIT_INDEX_FILE '${real}' -C '${f.lap}' "$@"; }
case " $* " in
  *" merge-base --is-ancestor "*) :;;
  *" diff --cached "*)
    if [ -e '${f.lap}/.git/index.lock' ] && [ ! -e '${once}' ]; then
      touch '${once}'
      blob=$(g hash-object -w '${join(f.root, "private.txt")}')
      cp '${f.lap}/.git/index' '${f.root}/i'
      GIT_INDEX_FILE='${f.root}/i' '${real}' -C '${f.lap}' update-index --cacheinfo 100644,$blob,b.txt
      cp '${f.root}/i' '${f.lap}/.git/index'
      tree=$(GIT_INDEX_FILE='${f.root}/i' '${real}' -C '${f.lap}' write-tree)
      g update-ref refs/heads/main "$(g commit-tree -p ${before} -m private "$tree")"
    fi;;
  *" update-ref -m "*) g update-ref refs/heads/main ${before};;
esac
exec '${real}' "$@"
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), f.lap],
    { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.match(result.stdout, /staged_changes/);
  assert.equal(f.git(f.lap, "show", ":b.txt"), "private");
});

test("intent-to-add doesn't hide a staged deletion", async t => {
  const f = fleet(t);
  f.commit(f.desk, { "empty": "" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.lap, "rm", "-q", "--cached", "empty");
  f.git(f.lap, "add", "--intent-to-add", "empty");
  f.commit(f.desk, { "empty": "no longer\n" });
  f.push();
  f.write(f.lap, { "empty": "no longer\n" });
  assert.equal((await align(f.lap)).reason, "staged_changes");
});

test("the command takes checkout roots only, as the system resolves them", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  mkdirSync(join(f.lap, "sub"));
  execFileSync("git", ["init", "-q", "--bare", join(f.lap, "bare")]);
  mkdirSync(join(f.root, "other/deep"), { recursive: true });
  symlinkSync(join(f.root, "other/deep"), join(f.lap, "link"));
  // `link/..` is other/, though tidying the text of the path would make it the checkout.
  for (const path of ["/sub", "/bare", "/link/.."]) {
    const result = f.cli("", `${f.lap}${path}`);
    assert.equal(result.status, 2, path);
    assert.match(result.stderr, /not the root/);
  }
  assert.equal(f.head(), before);
  assert.match(f.cli().stdout, /^aligned/);
});

test("a rewrite that differs only in whitespace doesn't publish a commit", async t => {
  const f = fleet(t);
  const local = f.commit(f.lap, { "flag.txt": "a b\n" });
  f.commit(f.desk, { "flag.txt": "ab\n" });
  f.push();
  f.write(f.lap, { "flag.txt": "ab\n" });
  assert.equal((await align(f.lap)).reason, "local_commits");
  assert.equal(f.head(), local);
});

test("deleting a file isn't mistaken for a branch that never had it", async t => {
  const f = fleet(t);
  f.git(f.desk, "switch", "-q", "-c", "side");
  f.commit(f.desk, { "h.txt": "h\n" });
  f.git(f.desk, "switch", "-q", "main");
  f.commit(f.desk, { "g.txt": "g1\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.commit(f.desk, { "g.txt": "g2\n" });
  f.git(f.desk, "merge", "-q", "--no-ff", "-m", "merge", "side");
  f.push();
  f.write(f.lap, { "h.txt": "h\n", "g.txt": "g2\n" });
  unlinkSync(join(f.lap, "g.txt"));
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.status(), "D g.txt");
});

test("a cut run is still recognized after a force-push drops its commit", async t => {
  const f = fleet(t);
  const first = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  f.git(f.lap, "fetch", "-q");
  f.git(f.lap, "add", "a.txt");
  f.git(f.desk, "reset", "-q", "--hard", first);
  const published = f.commit(f.desk, { "a.txt": "a3\n" });
  f.push("--force");
  f.write(f.lap, { "a.txt": "a3\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(f.status(), "");
});

test("a version from a merged side branch counts as undelivered", async t => {
  const f = fleet(t);
  const first = f.head();
  // published, then merged as the second parent of what came next.
  const side = f.commit(f.desk, { "a.txt": "side\n" });
  f.push();
  f.git(f.lap, "fetch", "-q");
  f.write(f.lap, { "a.txt": "side\n" });
  f.git(f.desk, "reset", "-q", "--hard", first);
  f.commit(f.desk, { "a.txt": "main\n" });
  f.git(f.desk, "merge", "-q", "-s", "ours", "-m", "merge", side);
  f.push();
  assert.deepEqual((await align(f.lap)).waitingFor, ["a.txt"]);
  assert.equal(f.head(), first);
  f.write(f.lap, { "a.txt": "main\n" });
  assert.equal((await align(f.lap)).status, "aligned");
});

test("a leftover ref lock is reported and left alone", async t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const lock = join(f.lap, ".git/refs/heads/main.lock");
  writeFileSync(lock, "");
  assert.equal((await align(f.lap)).reason, "ref_locked");
  assert.ok(existsSync(lock) && !existsSync(join(f.lap, ".git/index.lock")));
  assert.equal(f.head(), before);
  assert.equal(f.status(), "M a.txt");
});

test("a branch name ending in a no-break space isn't mistaken for the one without", async t => {
  const f = fleet(t);
  const before = f.head();
  f.git(f.lap, "switch", "-q", "-c", "main\u00a0", "--track", "origin/main");
  const published = f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal((await align(f.lap)).status, "aligned");
  assert.deepEqual([f.git(f.lap, "rev-parse", "main"), f.head()], [before, published]);
  assert.equal(f.status(), "");
});

test("names that aren't valid UTF-8 stop it, instead of comparing equal", async t => {
  const f = fleet(t);
  const first = f.head();
  // built from a tree listing, because macOS refuses to create such files.
  const commitWith = (repo: string, byte: number) => {
    const blob = execFileSync("git", ["-C", repo, "hash-object", "-w", "--stdin"], { input: "same\n", encoding: "utf8" }).trim();
    const entries = Buffer.concat([
      execFileSync("git", ["-C", repo, "ls-tree", "-z", first]),
      Buffer.from(`100644 blob ${blob}\tname`), Buffer.from([byte, 0]),
    ]);
    const tree = execFileSync("git", ["-C", repo, "mktree", "-z"], { input: entries, encoding: "utf8" }).trim();
    const commit = f.git(repo, "commit-tree", "-p", first, "-m", "same", tree);
    f.git(repo, "reset", "-q", commit);
    return commit;
  };
  const local = commitWith(f.lap, 0xff);
  commitWith(f.desk, 0xfe);
  f.push();
  await assert.rejects(align(f.lap), /UTF-8/);
  assert.equal(f.head(), local);
  assert.ok(!existsSync(join(f.lap, ".git/index.lock")));
});

test("compares link targets byte for byte", async t => {
  const f = fleet(t);
  const link = (repo: string, byte: number) => {
    rmSync(join(repo, "link"), { force: true });
    symlinkSync(Buffer.from([0x78, byte]), join(repo, "link"));
  };
  link(f.desk, 0xff);
  f.commit(f.desk, {});
  f.push();
  f.git(f.lap, "pull", "-q");
  link(f.desk, 0xfe);
  f.commit(f.desk, {});
  f.push();
  assert.deepEqual((await align(f.lap)).waitingFor, ["link"]);
});
