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
  const cli = (onUpdate = "") => {
    const bin = mkdtempSync(join(root, "bin-"));
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" update-ref -m "*) ${onUpdate || ":"};; esac\nexec '${real}' "$@"\n`.replaceAll("REAL", `'${real}'`), { mode: 0o755 });
    return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("./git-align.ts", import.meta.url)), lap],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  };
  return { root, origin, desk, lap, git, write, commit, push, head, status, cli };
}

test("moves the branch once the published files are here", t => {
  const f = fleet(t);
  const published = f.commit(f.desk, { "a.txt": "a2\n", "new/c.txt": "c1\n", "b.txt": null });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n", "new/c.txt": "c1\n", "b.txt": null });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(f.status(), "");
  assert.equal(align(f.lap).status, "current");
});

test("waits for files that still have an older published version", t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n", "new.txt": "n\n", "b.txt": null });
  f.push();
  const result = align(f.lap);
  assert.equal(result.status, "waiting");
  assert.deepEqual(result.waitingFor, ["a.txt", "b.txt", "new.txt"]);
  assert.equal(f.head(), before);
  assert.equal(readFileSync(join(f.lap, "a.txt"), "utf8"), "a1\n");
  assert.ok(existsSync(join(f.lap, "b.txt")));
});

test("a version published between HEAD and the tip is also still on its way", t => {
  const f = fleet(t);
  const middle = f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "a.txt": "a3\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.deepEqual(align(f.lap).waitingFor, ["a.txt"]);
  assert.equal(f.head(), middle);
  assert.equal(f.status(), "");
});

test("a change published only on the remote doesn't hold back the ones that arrived", t => {
  const f = fleet(t);
  const arrived = f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "b.txt": "b2\n" }, "bump");
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const result = align(f.lap);
  assert.deepEqual([result.status, result.reason, result.waitingFor], ["aligned", "partly_arrived", ["b.txt"]]);
  assert.equal(f.head(), arrived);
});

test("unpublished edits don't block, and stay as edits", t => {
  const f = fleet(t);
  const published = f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\nunpublished\n", "b.txt": "also unpublished\n", "scratch.txt": "s\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(readFileSync(join(f.lap, "a.txt"), "utf8"), "a2\nunpublished\n");
  assert.deepEqual(f.status().split("\n").map(line => line.trim()), ["M a.txt", "M b.txt", "?? scratch.txt"]);
});

test("a rewritten history is followed, and the old commits stay reachable", t => {
  const f = fleet(t);
  f.commit(f.desk, { "big.bin": "binary\n" }, "dropped by the rewrite");
  f.commit(f.desk, { "a.txt": "a2\n" }, "kept");
  f.push();
  f.git(f.lap, "pull", "-q");
  const old = f.head();
  // drop the middle commit, as a purge does: it has no counterpart on the new history.
  f.git(f.desk, "rebase", "-q", "--onto", "HEAD~2", "HEAD~1", "main");
  f.push("--force");
  assert.deepEqual(align(f.lap).waitingFor, ["big.bin"]);
  f.write(f.lap, { "big.bin": null });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
  assert.equal(f.git(f.lap, "rev-parse", `refs/git-align/${old}`), old);
  assert.equal(f.status(), "");
});

test("without the upstream's reflog, rewritten commits are recognized by patch", t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" }, "same change");
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.desk, "commit", "-q", "--amend", "-m", "same change, new hash");
  f.push("--force");
  f.git(f.lap, "reflog", "expire", "--expire=all", "refs/remotes/origin/main");
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("commits that were never published block, also after a rewrite", t => {
  const f = fleet(t);
  const local = f.commit(f.lap, { "mine.txt": "m\n" }, "local");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal(align(f.lap).reason, "local_commits");
  f.git(f.desk, "commit", "-q", "--amend", "-m", "rewritten");
  f.push("--force");
  assert.equal(align(f.lap).reason, "local_commits");
  assert.equal(f.head(), local);
});

test("a local reword, empty commit or merge is unpublished, though its patch isn't new", t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.lap, "commit", "-q", "--amend", "-m", "better message");
  assert.equal(align(f.lap).reason, "local_commits");
  f.git(f.lap, "reset", "-q", "origin/main");
  f.git(f.lap, "commit", "-q", "--allow-empty", "-m", "empty");
  const empty = f.head();
  assert.equal(align(f.lap).reason, "local_commits");
  assert.equal(f.head(), empty);
});

test("staging, a running git command and an unfinished merge block", t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n", "b.txt": "staged\n" });
  f.git(f.lap, "add", "b.txt");
  assert.equal(align(f.lap).reason, "staged_changes");
  assert.equal(f.git(f.lap, "diff", "--cached", "--name-only"), "b.txt");
  f.git(f.lap, "reset", "-q");
  writeFileSync(join(f.lap, ".git/index.lock"), "");
  assert.equal(align(f.lap).reason, "index_locked");
  assert.ok(existsSync(join(f.lap, ".git/index.lock")), "someone else's lock is left alone");
  unlinkSync(join(f.lap, ".git/index.lock"));
  writeFileSync(join(f.lap, ".git/MERGE_HEAD"), `${before}\n`);
  assert.equal(align(f.lap).reason, "git_operation_active");
  unlinkSync(join(f.lap, ".git/MERGE_HEAD"));
  assert.equal(f.head(), before);
  assert.equal(align(f.lap).status, "aligned");
  assert.ok(!existsSync(join(f.lap, ".git/index.lock")));
});

test("paths syncthing ignores are not waited for", t => {
  const f = fleet(t);
  // the repository has its own rule for the same path, which must not hide the shared one.
  writeFileSync(join(f.lap, ".git/info/exclude"), "build/\n");
  const published = f.commit(f.desk, { "build/out.txt": "o\n", "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), published);
});

test("compares modes, links and unusual names", t => {
  const f = fleet(t);
  const odd = "sp ace/ünï\nline.txt";
  f.write(f.desk, { [odd]: "x\n" });
  symlinkSync("a.txt", join(f.desk, "link"));
  chmodSync(join(f.desk, "b.txt"), 0o755);
  const published = f.commit(f.desk, {});
  f.push();
  f.write(f.lap, { [odd]: "x\n" });
  assert.deepEqual(align(f.lap).waitingFor, ["b.txt", "link"]);
  symlinkSync("a.txt", join(f.lap, "link"));
  chmodSync(join(f.lap, "b.txt"), 0o755);
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), published);
  assert.equal(f.status(), "");
});

test("a merged branch counts through its merge, wherever HEAD was on it", t => {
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
  assert.deepEqual(align(f.lap).waitingFor, ["a.txt"]);
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("a dry run changes nothing", t => {
  const f = fleet(t);
  const before = f.head();
  const published = f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  const result = align(f.lap, { dryRun: true });
  assert.deepEqual([result.status, result.revision, f.head()], ["aligned", published, before]);
});

test("skips checkouts without a branch to follow", t => {
  const f = fleet(t);
  f.git(f.lap, "worktree", "add", "-q", "-b", "other", "../linked");
  assert.equal(align(join(f.lap, "../linked")).reason, "linked_checkout");
  f.git(f.lap, "switch", "-q", "-c", "local-only");
  assert.equal(align(f.lap).reason, "no_upstream");
  f.git(f.lap, "switch", "-q", "--detach");
  assert.equal(align(f.lap).reason, "detached_head");
  f.git(f.lap, "switch", "-q", "main");
  f.git(f.lap, "remote", "set-url", "origin", join(f.lap, "../gone.git"));
  assert.equal(align(f.lap).reason, "fetch_failed");
});

test("finds checkouts in what syncthing says is synced", async t => {
  const f = fleet(t);
  const root = dirname(f.lap), dir = (name: string, children: unknown[] = []) => ({ name, type: "FILE_INFO_TYPE_DIRECTORY", children });
  const answers: Record<string, unknown> = {
    "config/folders": [{ id: "x y", path: root }, { id: "off", path: root, paused: true }],
    // desk is on disk but not in the index, as an ignored directory would be.
    "db/browse?folder=x%20y&dirsonly=true": [dir("lap", [dir("new")]), dir("deleted-since"), dir("now-a-link")],
  };
  symlinkSync(f.desk, join(root, "now-a-link"));
  assert.deepEqual(await discover(async path => { assert.ok(path in answers, path); return answers[path]; }), [f.lap]);
});

test("a local merge is unpublished, even when everything it merged was published", t => {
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
  assert.equal(align(f.lap).reason, "local_commits");
  assert.equal(f.head(), merge);
});

test("a branch switched or moved while it runs is left alone", t => {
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
  // the switch happens during the fetch.
  const pack = join(f.root, "upload-pack");
  writeFileSync(pack, `#!/bin/sh\n(unset GIT_DIR; git -C '${f.lap}' symbolic-ref HEAD refs/heads/dev)\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
  f.git(f.lap, "config", "remote.origin.uploadpack", pack);
  assert.equal(align(f.lap).reason, "branch_changed");
  assert.equal(f.git(f.lap, "rev-parse", "dev"), first);
  assert.equal(f.git(f.lap, "rev-parse", "main"), before);
});

test("an interrupted run is finished or undone by the next one", t => {
  const f = fleet(t);
  const lock = join(f.lap, ".git/index.lock");
  for (const [text, kill] of [["a2\n", "kill -9 $PPID; exit 1"], ["a3\n", `REAL "$@"; kill -9 $PPID; exit 0`]] as const) {
    const published = f.commit(f.desk, { "a.txt": text });
    f.push();
    f.write(f.lap, { "a.txt": text });
    assert.equal(f.cli(kill).signal, "SIGKILL");
    assert.ok(existsSync(lock), "nothing else can touch the index until then");
    assert.equal(align(f.lap, { dryRun: true }).reason, "unfinished_run");
    assert.ok(existsSync(lock));
    assert.ok(["aligned", "current"].includes(align(f.lap).status));
    assert.equal(f.head(), published);
    assert.equal(f.status(), "");
    assert.ok(!existsSync(lock) && !existsSync(join(f.lap, ".git/git-align.json")));
  }
  f.commit(f.desk, { "a.txt": "a4\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a4\n" });
  f.cli(`REAL "$@"; kill -9 $PPID; exit 0`);
  unlinkSync(lock);
  assert.equal(align(f.lap).reason, "interrupted");
  assert.equal(align(f.lap).reason, "interrupted", "it keeps saying so");
  f.git(f.lap, "reset", "-q");
  assert.equal(align(f.lap).status, "current");
  assert.ok(!existsSync(join(f.lap, ".git/git-align.json")));
});

test("fetches only the upstream, whatever the remote is configured to write", t => {
  const f = fleet(t);
  f.git(f.lap, "switch", "-q", "-c", "spare");
  const spare = f.commit(f.lap, { "mine.txt": "m\n" });
  f.git(f.lap, "switch", "-q", "main");
  f.git(f.lap, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/heads/spare");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.git(f.lap, "rev-parse", "spare"), spare);
  f.git(f.lap, "config", "--add", "branch.main.merge", "refs/heads/other");
  assert.equal(align(f.lap).reason, "several_upstreams");
});

test("a staged submodule change blocks, also when diffs hide submodules", t => {
  const f = fleet(t);
  f.git(f.lap, "config", "diff.ignoreSubmodules", "all");
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  f.git(f.lap, "update-index", "--add", "--cacheinfo", `160000,${f.head()},sub`);
  assert.equal(align(f.lap).reason, "staged_changes");
});

test("an empty .git doesn't lead to the repository around it", t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.write(f.lap, { "a.txt": "a2\n" });
  mkdirSync(join(f.lap, "nested/.git"), { recursive: true });
  assert.equal(align(join(f.lap, "nested")).reason, "not_a_checkout");
  assert.equal(f.head(), before);
});

test("a remote that went back waits for the files to go back too", t => {
  const f = fleet(t);
  const first = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  f.git(f.desk, "reset", "-q", "--hard", first);
  f.push("--force");
  assert.deepEqual(align(f.lap).waitingFor, ["a.txt"]);
  f.write(f.lap, { "a.txt": "a1\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), first);
});

test("a published revert doesn't make an undelivered commit look delivered", t => {
  const f = fleet(t);
  const before = f.head();
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.commit(f.desk, { "b.txt": "b2\n" });
  f.commit(f.desk, { "a.txt": "a1\n" });
  f.push();
  assert.equal(align(f.lap).status, "waiting");
  assert.equal(f.head(), before);
  f.write(f.lap, { "b.txt": "b2\n" });
  assert.equal(align(f.lap).status, "aligned");
  assert.equal(f.head(), f.head(f.desk));
});

test("follows a rewrite as far as its files have arrived", t => {
  const f = fleet(t);
  f.commit(f.desk, { "a.txt": "a2\n" });
  f.push();
  f.git(f.lap, "pull", "-q");
  const old = f.head();
  f.git(f.desk, "commit", "-q", "--amend", "-m", "rewritten");
  const rewritten = f.head(f.desk);
  f.commit(f.desk, { "b.txt": "b2\n" });
  f.push("--force");
  assert.deepEqual(align(f.lap).waitingFor, ["b.txt"]);
  assert.equal(f.head(), rewritten);
  assert.equal(f.git(f.lap, "rev-parse", `refs/git-align/${old}`), old);
  assert.equal(f.status(), "");
});
