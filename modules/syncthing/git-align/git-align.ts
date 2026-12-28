/**
 * Move a synced checkout's branch to what is published, once its files are.
 *
 * Syncthing carries files but not `.git`, so every other host's HEAD stays behind and
 * published changes show up there as local edits. This moves only the branch and index.
 * It never writes, deletes or restores a working file, and never commits or pushes.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEventLogger, safeErrorCode, type Outcome } from "../../service-events/events.ts";

export type Result = {
  status: "aligned" | "current" | "waiting" | "blocked" | "skipped";
  reason: string;
  /** the commit the branch is on now, or would be on in a dry run. */
  revision?: string;
  /** published files that still have an older published version here. */
  waitingFor?: string[];
};
export type Options = { dryRun?: boolean; ignores?: string };

/** The list syncthing's ignore file is generated from. */
const sharedIgnores = fileURLToPath(new URL("../../shell/ignore-common", import.meta.url));

const operations = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply", "sequencer"];
const ABSENT = "absent";

/** Reach github over https where the remote is configured for ssh. */
const httpsFirst = ["git@github.com:", "ssh://git@github.com/"].flatMap(prefix => ["-c", `url.https://github.com/.insteadOf=${prefix}`]);

/** A remote may refuse a burst of connections, so only this many fetches run at once. */
const fetchLimit = 8;
let fetches = 0;
const queued: (() => void)[] = [];
async function fetching<T>(work: () => Promise<T>): Promise<T> {
  // a finished fetch hands its place to the next in line instead of freeing it, so nothing can cut in.
  if (fetches < fetchLimit) fetches++; else await new Promise<void>(next => queued.push(next));
  try { return await work(); } finally { const next = queued.shift(); if (next) next(); else fetches--; }
}

export async function align(repo: string, options: Options = {}): Promise<Result> {
  // an inherited GIT_DIR or GIT_INDEX_FILE would point these commands at another repository.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -oBatchMode=yes -oConnectTimeout=15", LC_ALL: "C",
    // replacements and grafts can make an unpublished commit look like part of the published history.
    GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null" });
  const run = (args: string[], input?: string | Buffer, extra: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...args],
      { env: { ...env, ...extra }, input: input ?? "", maxBuffer: 1024 ** 3, timeout: 180_000 });
    // strict: a lenient decode turns different invalid names into the same text, and they would compare equal.
    let stdout = "";
    try { stdout = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout ?? undefined); }
    catch { throw new Error(`git ${args[0]} printed a name that isn't valid UTF-8`); }
    return { status: result.status, error: result.error, stdout, stderr: String(result.stderr ?? "") };
  };
  const git = (args: string[], input?: string | Buffer, extra?: NodeJS.ProcessEnv) => {
    const result = run(args, input, extra);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
    return result.stdout;
  };
  // only git's own newline goes: trim() would also eat characters that are legal at the end of a branch name.
  const read = (args: string[]) => { const result = run(args); return result.status === 0 ? result.stdout.replace(/\n$/, "") : ""; };

  const gitDir = join(repo, ".git");
  // a `.git` file is a linked worktree or submodule; its owner decides where it points.
  if (!lstatSync(gitDir).isDirectory()) return { status: "skipped", reason: "linked_checkout" };
  // git walks up past an empty or broken `.git`, and would then act on the repository around it.
  const [top, dir] = read(["rev-parse", "--show-toplevel", "--absolute-git-dir"]).split("\n");
  if (!top || !dir || realpathSync(top) !== realpathSync(repo) || realpathSync(dir) !== realpathSync(gitDir))
    return { status: "skipped", reason: "not_a_checkout" };
  // both hide published files or commits, which would read as undelivered or unpublished.
  if (read(["rev-parse", "--is-shallow-repository"]) === "true") return { status: "skipped", reason: "shallow_clone" };
  if (read(["config", "--type=bool", "core.sparseCheckout"]) === "true") return { status: "skipped", reason: "sparse_checkout" };
  const branch = read(["symbolic-ref", "-q", "HEAD"]);
  if (!branch) return { status: "skipped", reason: "detached_head" };
  const name = branch.replace("refs/heads/", "");
  // named, because a bare @{upstream} would follow a branch switch made since.
  const upstream = read(["rev-parse", "--symbolic-full-name", `${name}@{upstream}`]);
  const remote = read(["config", `branch.${name}.remote`]);
  const sources = read(["config", "--get-all", `branch.${name}.merge`]).split("\n").filter(Boolean);
  if (!upstream.startsWith("refs/remotes/") || !remote || remote === ".") return { status: "skipped", reason: "no_upstream" };
  if (sources.length !== 1) return { status: "skipped", reason: "several_upstreams" };

  // nearly all of a run is this wait on the remote, so it is the one step that lets other repositories go on.
  // an empty refmap: otherwise git also applies remote.*.fetch, which can write any ref.
  const fetchWith = (config: string[], extra: NodeJS.ProcessEnv, timeout: number) => new Promise<number | null>(done => {
    const child = spawn("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...config, "fetch", "--quiet", "--no-tags", "--no-prune", "--no-recurse-submodules",
      "--no-write-fetch-head", "--no-auto-maintenance", "--refmap=", remote, `+${sources[0]}:${upstream}`], { env: { ...env, ...extra }, stdio: "ignore", timeout });
    child.once("error", () => done(null));
    child.once("close", done);
  });
  // the address as configured: `git remote get-url` would already have rewritten it.
  const github = /^(git@github\.com:|ssh:\/\/git@github\.com\/)/.test(read(["config", "--get", `remote.${remote}.url`]));
  const fetched = await fetching(async () => {
    // setting up ssh to github takes about 2 seconds per fetch; the same fetch over https takes under 1.
    // without the system config: its keychain helper waits on a window nobody sees. no answer, or no
    // credential for a private repository, falls back to ssh.
    if (github && await fetchWith(httpsFirst, { GIT_CONFIG_NOSYSTEM: "1", GIT_ASKPASS: "true" }, 30_000) === 0) return 0;
    return fetchWith([], {}, 180_000);
  });
  if (fetched !== 0) return { status: "skipped", reason: "fetch_failed" };

  const active = () => operations.some(marker => existsSync(join(gitDir, marker)));
  if (active()) return { status: "blocked", reason: "git_operation_active" };
  const head = read(["rev-parse", "--verify", "-q", branch]), tip = git(["rev-parse", "--verify", upstream]).trim();
  if (!head) return { status: "skipped", reason: "no_commits" };
  if (head === tip) return { status: "current", reason: "at_upstream", revision: head };
  if (staged(head)) return { status: "blocked", reason: "staged_changes" };
  if (unpublished(head, tip)) return { status: "blocked", reason: "local_commits" };

  const { target, waitingFor } = newestArrived(head, tip);
  if (target === head) return { status: "waiting", reason: "files_not_arrived", revision: head, waitingFor };
  const result: Result = { status: "aligned", reason: waitingFor.length ? "partly_arrived" : "files_arrived", revision: target, waitingFor };
  if (options.dryRun) return result;

  // git's own protocol: commands that change the index need this lock. it is held only for the move.
  const index = join(gitDir, "index"), lock = join(gitDir, "index.lock"), nextIndex = join(gitDir, `index.git-align-${process.pid}`);
  let fd: number;
  try { fd = openSync(lock, "wx"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { status: "blocked", reason: "index_locked" };
    throw error;
  }
  let installed = false;
  try {
    // everything above ran without the lock.
    if (active()) return { status: "blocked", reason: "git_operation_active" };
    if (staged(head)) return { status: "blocked", reason: "staged_changes" };
    // after a rewrite nothing else names the old commits, so keep them reachable.
    if (run(["merge-base", "--is-ancestor", head, target]).status !== 0) git(["update-ref", `refs/git-align/${head}`, head]);
    if (existsSync(index)) copyFileSync(index, nextIndex);
    git(["read-tree", ...(existsSync(nextIndex) ? ["-m", "-i"] : []), target], undefined, { GIT_INDEX_FILE: nextIndex });
    writeFileSync(fd, readFileSync(nextIndex));
    fsyncSync(fd);
    // the index goes first: cut short here, it holds exactly a published commit, which `staged` recognizes.
    const moved = await moveBranch(head, target, () => { renameSync(lock, index); installed = true; });
    if (moved) return result;
    const unchanged = read(["symbolic-ref", "-q", "HEAD"]) === branch && read(["rev-parse", "--verify", "-q", branch]) === head;
    return { status: "blocked", reason: unchanged ? "ref_locked" : "branch_changed" };
  } finally {
    closeSync(fd);
    rmSync(nextIndex, { force: true });
    // once installed, a lock at that path belongs to someone else.
    if (!installed) rmSync(lock, { force: true });
  }

  /** Whether the index holds anything that isn't published. */
  function staged(head: string): boolean {
    // git shows an intent-to-add entry either as an empty file or as nothing; either view alone can hide a change.
    const differs = (commit: string) => ["--ita-visible-in-index", "--ita-invisible-in-index"].some(view =>
      run(["diff", "--cached", "--quiet", view, "--ignore-submodules=none", commit, "--"]).status !== 0);
    // the commit, not the branch: the branch can move between two checks, and back again.
    if (!differs(head)) return false;
    // an interrupted run, or `git add` on files that arrived, leaves the index at a published commit.
    // from a copy: write-tree takes the index lock, which this may be holding.
    const copy = join(gitDir, `index.git-align-tree-${process.pid}`);
    let tree = "";
    try {
      copyFileSync(join(gitDir, "index"), copy);
      const written = run(["write-tree"], undefined, { GIT_INDEX_FILE: copy });
      if (written.status === 0) tree = written.stdout.trim();
    } finally { rmSync(copy, { force: true }); }
    const match = tree && git(["log", "--ignore-missing", "--format=%T %H", "--stdin"], [upstream, ...reflog(upstream)].join("\n") + "\n")
      .split("\n").find(line => line.startsWith(`${tree} `));
    return !match || differs(match.split(" ")[1]!);
  }

  /** Move the branch if it is still checked out and still at `from`, calling `install` once nothing can change that. */
  async function moveBranch(from: string, to: string, install: () => void): Promise<boolean> {
    const child = spawn("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", "update-ref", "-m", "git-align", "--stdin"],
      { env, stdio: ["pipe", "pipe", "ignore"], timeout: 60_000 });
    child.stdin.on("error", () => { /* it exited early; the exit code says so. */ });
    const exit = new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); });
    // a prepared transaction has checked the old value, and holds the locks on the branch and on a HEAD that points to it.
    const prepared = new Promise<boolean>(done => {
      let output = "";
      child.stdout.on("data", chunk => { output += chunk; if (output.includes("prepare: ok")) done(true); });
      child.once("error", () => done(false));
      child.once("close", () => done(false));
    });
    child.stdin.write(`start\nupdate ${branch} ${to} ${from}\nprepare\n`);
    let going = false;
    try {
      going = await prepared && read(["symbolic-ref", "-q", "HEAD"]) === branch;
      if (going) install();
    } catch (error) {
      going = false;
      throw error;
    } finally {
      child.stdin.end(going ? "commit\n" : "abort\n");
      // also when throwing: git holds the branch's lock until it exits.
      await exit;
    }
    const code = await exit;
    if (going && code !== 0) throw new Error("git update-ref failed after the index was installed; the next run retries");
    return going;
  }

  /** Whether HEAD has commits that were never on the upstream branch, under this hash or another. */
  function unpublished(head: string, tip: string): boolean {
    // the upstream's reflog remembers what it pointed to before a force-push, so a commit
    // that a rewrite dropped still counts as published (as in `git merge-base --fork-point`).
    const tips = [tip, ...reflog(upstream)];
    const local = new Set(git(["rev-list", "--ignore-missing", "--stdin"], [head, ...tips.map(sha => `^${sha}`)].join("\n") + "\n").split("\n").filter(Boolean));
    if (!local.size) return false;
    // if this branch was ever at the tip, it moved away here: an amend, reword or local merge.
    if (run(["merge-base", "--is-ancestor", tip, head]).status === 0) return true;
    if (reflog(branch).includes(tip)) return true;
    // otherwise the remote was rewritten, and a commit there that makes the same change means this one was published.
    // not `git cherry`: it ignores whitespace. merges and empty commits have no change to compare, so they never match.
    const changesOf = (commits: string) => {
      const changes = new Map<string, string>();
      for (const { commit, before, after, path } of treeChanges([], commits))
        changes.set(commit, `${changes.get(commit) ?? ""}${before} ${after} ${path}\0`);
      return changes;
    };
    const published = new Set(changesOf(git(["rev-list", "--no-merges", tip, `^${head}`])).values());
    const mine = changesOf([...local].join("\n") + "\n");
    return [...local].some(sha => !mine.has(sha) || !published.has(mine.get(sha)!));
  }

  /** What each commit on stdin changed. Submodule pointers are included, as versions with mode 160000. */
  function treeChanges(args: string[], commits: string): { commit: string; before: string; after: string; path: string }[] {
    if (!commits.trim()) return [];
    const tokens = git(["diff-tree", "--stdin", "-r", "--root", "-z", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none", ...args], commits).split("\0");
    const changes = [];
    let commit = "";
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!.trim();
      if (!token.startsWith(":")) { commit = token || commit; continue; }
      const [oldMode, mode, oldHash, hash] = token.slice(1).split(" ") as [string, string, string, string];
      changes.push({ commit, before: version(oldMode, oldHash), after: version(mode, hash), path: tokens[++i]! });
    }
    return changes;
  }

  function reflog(ref: string): string[] {
    return read(["log", "-g", "--format=%H", ref, "--"]).split("\n").filter(Boolean);
  }

  /**
   * The newest published commit whose files are all here. For a given commit, a file is still on its
   * way when it has a version published before that commit's. Any other content is an unpublished edit:
   * it stays in the working tree and shows up as a change against the new baseline.
   */
  function newestArrived(head: string, tip: string): { target: string; waitingFor: string[] } {
    const base = read(["merge-base", head, tip]);
    const chain = git(["rev-list", "--first-parent", "--reverse", base ? `${base}..${tip}` : tip]).split("\n").filter(Boolean);
    // the remote went back to an older commit.
    if (!chain.length) chain.push(tip);
    const history = new Map<string, { at: number; version: string }[]>();
    const position = new Map(chain.map((sha, i) => [sha, i + 1]));
    // "<commit> <parent>" compares against the parent given here instead of the commit's own.
    const pairs = chain.map((sha, i) => `${sha} ${i ? chain[i - 1] : head}`).join("\n") + "\n";
    for (const { commit, before, after, path } of treeChanges([], pairs)) {
      // syncthing doesn't carry submodule pointers.
      if (before.startsWith("160000") || after.startsWith("160000")) continue;
      const versions = history.get(path) ?? [{ at: 0, version: before }];
      versions.push({ at: position.get(commit)!, version: after });
      history.set(path, versions);
    }
    const present = contents([...history.keys()]);
    const elsewhere = versionsElsewhere(base, tip);
    // for each path, the ranges of chain positions at which it is still on its way.
    const late = new Map<string, { from: number; to: number }[]>();
    for (const [path, versions] of history) {
      let first = versions.findIndex(entry => entry.version === present.get(path));
      if (first < 0 && elsewhere.has(`${present.get(path)} ${path}`)) first = 0;
      if (first < 0) continue;
      const ranges = versions.map((entry, i) => ({ entry, from: entry.at, to: (versions[i + 1]?.at ?? chain.length + 1) - 1 }))
        .filter(({ entry }, i) => i > first && entry.version !== present.get(path));
      if (ranges.length) late.set(path, ranges);
    }
    for (const path of neverSynced([...late.keys()])) late.delete(path);
    const complete = (at: number) => [...late.values()].every(ranges => ranges.every(range => at < range.from || at > range.to));
    let newest = chain.length;
    while (newest > 0 && !complete(newest)) newest--;
    const waitingFor = [...late].filter(([, ranges]) => ranges.some(range => range.to === chain.length)).map(([path]) => path).sort();
    return { target: newest ? chain[newest - 1]! : head, waitingFor };
  }

  /**
   * File versions that were published outside the chain: on a branch that was merged into it, or before
   * a force-push. They count as older than anything on the chain. As "<version> <path>".
   */
  function versionsElsewhere(base: string, tip: string): Set<string> {
    const found = new Set<string>();
    const commits = git(["rev-list", "--ignore-missing", "--stdin"], [tip, ...reflog(upstream), ...(base ? [`^${base}`] : [])].join("\n") + "\n");
    for (const { before, after, path } of treeChanges(["-m"], commits)) {
      // absent before means added since, or not yet on that branch. only absent after is a published deletion.
      if (before !== ABSENT) found.add(`${before} ${path}`);
      found.add(`${after} ${path}`);
    }
    return found;
  }

  /** Paths syncthing doesn't carry, so there is no point waiting for them. */
  function neverSynced(paths: string[]): string[] {
    if (!paths.length) return [];
    // an empty repository, because the real one's .gitignore would take precedence over the list.
    const scratch = mkdtempSync(join(tmpdir(), "git-align-"));
    try {
      git(["init", "--quiet", "--template=", scratch]);
      const result = run(["-C", scratch, "-c", `core.excludesFile=${options.ignores ?? sharedIgnores}`, "-c", "core.ignoreCase=true",
        "check-ignore", "--no-index", "--stdin", "-z"], paths.map(path => `./${path}\0`).join("")); // "./", or a name like ":x" is pathspec syntax
      if (result.status !== 0 && result.status !== 1) throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
      return result.stdout.split("\0").filter(Boolean).map(path => path.slice(2));
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }

  /** What is on disk for each path, in the form `version` gives published entries. */
  function contents(paths: string[]): Map<string, string> {
    const found = new Map<string, string>(), files: { path: string; mode: string }[] = [];
    for (const path of paths) {
      const absolute = join(repo, path);
      let stat;
      try { stat = lstatSync(absolute); } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        found.set(path, ABSENT);
        continue;
      }
      const mode = stat.mode & 0o100 ? "100755" : "100644";
      if (stat.isSymbolicLink()) found.set(path, version("120000", git(["hash-object", "--stdin"], readlinkSync(absolute, { encoding: "buffer" })).trim()));
      // a directory where a file was published: the file isn't here.
      else if (!stat.isFile()) found.set(path, ABSENT);
      // --stdin-paths takes one path per line, drops a carriage return at its end, and unquotes one that starts with a quote.
      else if (path.includes("\n") || path.endsWith("\r") || path.startsWith('"')) found.set(path, version(mode, git(["hash-object", "--", path]).trim()));
      else files.push({ path, mode });
    }
    if (files.length) {
      const hashes = git(["hash-object", "--stdin-paths"], files.map(file => file.path).join("\n") + "\n").trim().split("\n");
      files.forEach((file, i) => found.set(file.path, version(file.mode, hashes[i]!)));
    }
    return found;
  }
}

const version = (mode: string, hash: string) => mode === "000000" ? ABSENT : `${mode} ${hash}`;

type Entry = { type?: string; deleted?: boolean; invalid?: boolean; ignored?: boolean };
const synced = (entry?: Entry) => entry?.type === "FILE_INFO_TYPE_DIRECTORY" && !entry.deleted && !entry.invalid && !entry.ignored;

/**
 * Checkouts inside synced folders. The disk says where the checkouts are, because syncthing takes
 * seconds to list a folder's tree. Its index still decides which of them are synced, so its ignore rules apply.
 * `api` resolves to null for something syncthing doesn't have.
 */
export async function discover(api: (path: string) => Promise<unknown>): Promise<string[]> {
  const repos: string[] = [];
  for (const folder of await api("config/folders") as { id: string; path: string; paused?: boolean }[]) {
    if (folder.paused) continue;
    const root = folder.path.replace(/^~(?=\/|$)/, homedir()), id = encodeURIComponent(folder.id);
    const skip = ignored((await api(`db/ignores?folder=${id}`) as { expanded?: string[] } | null)?.expanded ?? []);
    const found: string[] = [];
    const visit = (path: string) => {
      let entries;
      // a directory that is gone or unreadable has no checkout to move.
      try { entries = readdirSync(join(root, path), { withFileTypes: true }); } catch { return; }
      if (entries.some(entry => entry.name === ".git")) found.push(path);
      for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
        const child = path ? `${path}/${entry.name}` : entry.name;
        // not through links: one can lead out of the folder.
        if (entry.isDirectory() && entry.name !== ".git" && !skip(child)) visit(child);
      }
    };
    visit("");
    const kept = await Promise.all(found.map(async path => {
      // the folder itself has no entry in its own index.
      if (!path) return true;
      // syncthing indexes names in NFC, whatever form the disk returns.
      const entry = await api(`db/file?folder=${id}&file=${encodeURIComponent(path.normalize("NFC"))}`) as { global?: Entry; local?: Entry } | null;
      return synced(entry?.global) && synced(entry?.local);
    }));
    repos.push(...found.filter((_, i) => kept[i]).map(path => join(root, path)));
  }
  return repos;
}

/**
 * Whether syncthing's ignore patterns certainly cover a directory, so the walk can pass it by. Only a
 * shortcut past trees like node_modules: whatever it lets through is still checked against the index.
 */
function ignored(patterns: string[]): (path: string) => boolean {
  const exact: string[] = [], anyCase: string[] = [];
  for (let pattern of patterns) {
    let list = exact, prefix;
    while ((prefix = pattern.match(/^(\(\?[di]\)|!)/)?.[0])) {
      // an exception can reach inside an ignored directory, so none is safe to pass by.
      if (prefix === "!") return () => false;
      if (prefix === "(?i)") list = anyCase;
      pattern = pattern.slice(prefix.length);
    }
    // classes, alternatives and escapes aren't read here; leaving a pattern out only makes the walk longer.
    if (/[[\]{}\\]/.test(pattern)) continue;
    list.push(pattern.replace(/^\//, "").replace(/[.+^$()|]/g, "\\$&")
      .replace(/\*\*|\*|\?/g, wildcard => wildcard === "**" ? ".*" : wildcard === "*" ? "[^/]*" : "[^/]"));
  }
  const tests = [[exact, ""], [anyCase, "i"]].filter(([list]) => list!.length)
    .map(([list, flags]) => new RegExp(`^(?:${(list as string[]).join("|")})$`, flags as string));
  return path => tests.some(test => test.test(path));
}

function syncthingApi(): (path: string) => Promise<unknown> {
  const file = ["Library/Application Support/Syncthing", ".config/syncthing", ".local/state/syncthing"]
    .map(directory => join(homedir(), directory, "config.xml")).find(path => existsSync(path));
  if (!file) throw new Error("no syncthing config found");
  const gui = readFileSync(file, "utf8").match(/<gui[\s\S]*?<\/gui>/)?.[0] ?? "";
  const key = gui.match(/<apikey>(.*?)<\/apikey>/)?.[1], port = gui.match(/<address>.*:(\d+)<\/address>/)?.[1];
  if (!key || !port) throw new Error("syncthing config has no api key or address");
  return async path => {
    const response = await fetch(`http://127.0.0.1:${port}/rest/${path}`, { headers: { "X-API-Key": key }, signal: AbortSignal.timeout(180_000) });
    // how it answers for a path that isn't in its index, such as one inside an ignored directory.
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`syncthing answered ${response.status}`);
    return response.json();
  };
}

const outcomes: Record<Result["status"], Outcome> = { aligned: "succeeded", current: "succeeded", waiting: "skipped", blocked: "degraded", skipped: "skipped" };
const advice: Record<string, string> = {
  files_not_arrived: "if no host has pulled these changes yet, run git pull on one",
  staged_changes: "commit or unstage them",
  local_commits: "push them, or move them to another branch",
  index_locked: "another git command is running, or one crashed and left .git/index.lock",
  ref_locked: "git could not lock the branch; if no git command is running, look for a leftover .lock file under .git",
  git_operation_active: "finish or abort the merge, rebase or cherry-pick",
};

function describe(repo: string, result: Result): string {
  const lines = [`${result.status.padEnd(8)} ${repo}  ${result.reason}${result.revision ? ` ${result.revision.slice(0, 9)}` : ""}`];
  const waiting = result.waitingFor ?? [];
  if (waiting.length) lines.push(`         waiting for ${waiting.length}: ${waiting.slice(0, 5).join(", ")}${waiting.length > 5 ? ", …" : ""}`);
  if (advice[result.reason]) lines.push(`         ${advice[result.reason]}`);
  return lines.join("\n");
}

async function main(args: string[]): Promise<number> {
  const background = args.includes("--background"), dryRun = args.includes("--dry-run");
  const unknown = args.find(arg => arg.startsWith("-") && !["--background", "--dry-run"].includes(arg));
  if (unknown) { console.error("usage: git-align [--dry-run] [--background] [REPO...]"); return 2; }
  const events = createEventLogger("git-align");
  // roots only, resolved by the system: guessing which checkout a path belongs to can pick the wrong one.
  let repos = args.filter(arg => !arg.startsWith("-")).map(path => realpathSync.native(path));
  const outside = repos.find(path => !lstatSync(join(path, ".git"), { throwIfNoEntry: false }));
  if (outside) { console.error(`not the root of a git checkout: ${outside}`); return 2; }
  if (!repos.length) {
    const event = events.begin("repo.discover");
    try { repos = await discover(syncthingApi()); } catch (error) {
      if (background) event.finish("failed", { errorCode: safeErrorCode(error), reasonCode: "syncthing_unavailable" });
      else console.error(`can't list synced folders: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
    if (background) event.finish("succeeded", { itemCount: repos.length });
  }
  // all at once: each waits on its remote. the reports still come out in the order asked for.
  const reports = repos.map(async repo => {
    const event = events.begin("repo.align");
    try {
      const result = await align(repo, { dryRun });
      // events carry no paths; run `git-align` on the host to see which repository it was.
      if (background) event.finish(outcomes[result.status], { action: result.status, reasonCode: result.reason, changed: result.status === "aligned", revision: result.revision, pendingCount: result.waitingFor?.length ?? 0 });
      return { failed: false, text: describe(repo, result) };
    } catch (error) {
      if (background) event.finish("failed", { errorCode: safeErrorCode(error) });
      return { failed: true, text: `failed   ${repo}  ${error instanceof Error ? error.message : error}` };
    }
  });
  let failed = false;
  for (const report of reports) {
    const { failed: thisFailed, text } = await report;
    failed ||= thisFailed;
    if (!background) (thisFailed ? console.error : console.log)(text);
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
