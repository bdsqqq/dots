/**
 * Move a synced checkout's branch to what is published, once its files are.
 *
 * Syncthing carries files but not `.git`, so every other host's HEAD stays behind and
 * published changes show up there as local edits. This moves only the branch and index.
 * It never writes, deletes or restores a working file, and never commits or pushes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/** Left beside git's index lock, so the next run can tell its own interrupted move from another git command. */
type Claim = { pid: number; inode: number; branch: string; head?: string; target?: string };

/** The list syncthing's ignore file is generated from. */
const sharedIgnores = fileURLToPath(new URL("../../shell/ignore-common", import.meta.url));

const operations = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply", "sequencer"];
const ABSENT = "absent";

export function align(repo: string, options: Options = {}): Result {
  // an inherited GIT_DIR or GIT_INDEX_FILE would point these commands at another repository.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -oBatchMode=yes -oConnectTimeout=15", LC_ALL: "C" });
  const run = (args: string[], input?: string | Buffer, extra: NodeJS.ProcessEnv = {}) =>
    spawnSync("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...args],
      { env: { ...env, ...extra }, input: input ?? "", maxBuffer: 1024 ** 3, timeout: 180_000, encoding: "utf8" });
  const git = (args: string[], input?: string | Buffer, extra?: NodeJS.ProcessEnv) => {
    const result = run(args, input, extra);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
    return result.stdout;
  };
  const read = (args: string[]) => { const result = run(args); return result.status === 0 ? result.stdout.trim() : ""; };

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
  const upstream = read(["rev-parse", "--symbolic-full-name", "@{upstream}"]);
  const name = branch.replace("refs/heads/", "");
  const remote = read(["config", `branch.${name}.remote`]);
  const sources = read(["config", "--get-all", `branch.${name}.merge`]).split("\n").filter(Boolean);
  if (!upstream.startsWith("refs/remotes/") || !remote || remote === ".") return { status: "skipped", reason: "no_upstream" };
  if (sources.length !== 1) return { status: "skipped", reason: "several_upstreams" };

  // an empty refmap: otherwise git also applies remote.*.fetch, which can write any ref.
  const fetched = run(["fetch", "--quiet", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance",
    "--refmap=", remote, `+${sources[0]}:${upstream}`]);
  if (fetched.status !== 0) return { status: "skipped", reason: "fetch_failed" };

  const index = join(gitDir, "index"), lock = join(gitDir, "index.lock"), claimFile = join(gitDir, "git-align.json");
  const nextIndex = join(gitDir, `index.git-align-${process.pid}`);
  const claim = (value: Omit<Claim, "pid" | "branch">) => {
    writeFileSync(`${claimFile}.new`, JSON.stringify({ pid: process.pid, branch, ...value }), { flush: true });
    renameSync(`${claimFile}.new`, claimFile);
  };
  // recovery changes the index, which a dry run must not.
  if (options.dryRun && existsSync(claimFile)) return { status: "blocked", reason: "unfinished_run" };
  let interrupted = recover();

  // git's own protocol: commands that change the index or switch branches need this lock.
  let fd: number;
  try { fd = openSync(lock, "wx"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { status: "blocked", reason: "index_locked" };
    throw error;
  }
  const inode = fstatSync(fd).ino;
  let moved = false;
  try {
    const staged = () => run(["diff", "--cached", "--quiet", "--ita-visible-in-index", "--ignore-submodules=none"]).status !== 0;
    // someone removed the lock of an interrupted move, so the index may still be the old one.
    if (interrupted && staged()) return { status: "blocked", reason: "interrupted" };
    interrupted = false;
    claim({ inode });
    if (operations.some(marker => existsSync(join(gitDir, marker)))) return { status: "blocked", reason: "git_operation_active" };
    // fetching took a while, and the branch may have been switched meanwhile.
    if (read(["symbolic-ref", "-q", "HEAD"]) !== branch) return { status: "blocked", reason: "branch_changed" };
    const head = read(["rev-parse", "--verify", "-q", branch]), tip = git(["rev-parse", "--verify", upstream]).trim();
    if (!head) return { status: "skipped", reason: "no_commits" };
    if (head === tip) return { status: "current", reason: "at_upstream", revision: head };
    if (staged()) return { status: "blocked", reason: "staged_changes" };
    if (unpublished(head, tip)) return { status: "blocked", reason: "local_commits" };

    const { target, waitingFor } = newestArrived(head, tip);
    if (target === head) return { status: "waiting", reason: "files_not_arrived", revision: head, waitingFor };
    const result: Result = { status: "aligned", reason: waitingFor.length ? "partly_arrived" : "files_arrived", revision: target, waitingFor };
    if (options.dryRun) return result;

    // after a rewrite nothing else names the old commits, so keep them reachable.
    if (run(["merge-base", "--is-ancestor", head, target]).status !== 0) git(["update-ref", `refs/git-align/${head}`, head]);
    if (existsSync(index)) copyFileSync(index, nextIndex);
    git(["read-tree", ...(existsSync(nextIndex) ? ["-m", "-i"] : []), target], undefined, { GIT_INDEX_FILE: nextIndex });
    // the new index goes into the lock, so that once the branch moves only a rename is left.
    writeFileSync(fd, readFileSync(nextIndex));
    fsyncSync(fd);
    claim({ inode, head, target });
    // the old value is checked: `git reset --soft` and `git commit` can move a branch without the index lock.
    if (run(["update-ref", "-m", "git-align", branch, target, head]).status !== 0) return { status: "blocked", reason: "branch_changed" };
    moved = true;
    renameSync(lock, index);
    rmSync(claimFile, { force: true });
    return result;
  } finally {
    closeSync(fd);
    rmSync(nextIndex, { force: true });
    // once the branch has moved, the lock is the only copy of its index: leave both for the next run.
    if (!moved) { rmSync(lock, { force: true }); if (!interrupted) rmSync(claimFile, { force: true }); }
  }

  /** Finish or undo a move that was interrupted. Returns whether its lock is gone but its claim isn't. */
  function recover(): boolean {
    let previous: Claim;
    try { previous = JSON.parse(readFileSync(claimFile, "utf8")) as Claim; } catch { return false; }
    // a pid can be reused after a reboot, and no run takes an hour.
    if (alive(previous.pid) && Date.now() - statSync(claimFile).mtimeMs < 3_600_000) return false;
    const held = statSync(lock, { throwIfNoEntry: false });
    // the inode tells our lock from one another command took since.
    if (held && held.ino !== previous.inode) return false;
    if (held) {
      const now = read(["rev-parse", "--verify", "-q", previous.branch]);
      if (previous.target && now === previous.target) renameSync(lock, index);
      else rmSync(lock);
    } else if (previous.target && statSync(index, { throwIfNoEntry: false })?.ino !== previous.inode) return true;
    rmSync(claimFile, { force: true });
    return false;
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
    // otherwise the remote was rewritten, and the same patch there means the commit was published.
    // `git cherry` leaves merges out, so a merge only counts as published through the reflog.
    const matched = new Set(git(["cherry", tip, head]).split("\n").filter(line => line.startsWith("- ")).map(line => line.slice(2)));
    return [...local].some(sha => !matched.has(sha));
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
    let at = 0;
    const tokens = git(["diff-tree", "--stdin", "-r", "-z", "--raw", "--no-abbrev", "--no-renames"], pairs).split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!.trim();
      if (!token.startsWith(":")) { if (token) at = position.get(token) ?? at; continue; }
      const [oldMode, mode, oldHash, hash] = token.slice(1).split(" ") as [string, string, string, string];
      const path = tokens[++i]!;
      // syncthing doesn't carry submodule pointers.
      if (mode === "160000" || oldMode === "160000") continue;
      const versions = history.get(path) ?? [{ at: 0, version: version(oldMode, oldHash) }];
      versions.push({ at, version: version(mode, hash) });
      history.set(path, versions);
    }
    const present = contents([...history.keys()]);
    // for each path, the ranges of chain positions at which it is still on its way.
    const late = new Map<string, { from: number; to: number }[]>();
    for (const [path, versions] of history) {
      const first = versions.findIndex(entry => entry.version === present.get(path));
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

  /** Paths syncthing doesn't carry, so there is no point waiting for them. */
  function neverSynced(paths: string[]): string[] {
    if (!paths.length) return [];
    // an empty repository, because the real one's .gitignore would take precedence over the list.
    const scratch = mkdtempSync(join(tmpdir(), "git-align-"));
    try {
      git(["init", "--quiet", "--template=", scratch]);
      const result = run(["-C", scratch, "-c", `core.excludesFile=${options.ignores ?? sharedIgnores}`, "-c", "core.ignoreCase=true",
        "check-ignore", "--no-index", "--stdin", "-z"], paths.join("\0") + "\0");
      if (result.status !== 0 && result.status !== 1) throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
      return result.stdout.split("\0").filter(Boolean);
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
      if (stat.isSymbolicLink()) found.set(path, version("120000", git(["hash-object", "--stdin"], readlinkSync(absolute)).trim()));
      // a directory where a file was published: the file isn't here.
      else if (!stat.isFile()) found.set(path, ABSENT);
      else if (path.includes("\n")) found.set(path, version(mode, git(["hash-object", "--stdin"], readFileSync(absolute)).trim()));
      else files.push({ path, mode });
    }
    if (files.length) {
      const hashes = git(["hash-object", "--stdin-paths"], files.map(file => file.path).join("\n") + "\n").trim().split("\n");
      files.forEach((file, i) => found.set(file.path, version(file.mode, hashes[i]!)));
    }
    return found;
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

const version = (mode: string, hash: string) => mode === "000000" ? ABSENT : `${mode} ${hash}`;

type Entry = { name: string; type: string; children?: Entry[] };

/** Checkouts inside synced folders. Syncthing's own index decides what is synced, so its ignore rules apply. */
export async function discover(api: (path: string) => Promise<unknown>): Promise<string[]> {
  const repos: string[] = [];
  const visit = (directory: string, entries: Entry[]) => {
    if (lstatSync(join(directory, ".git"), { throwIfNoEntry: false })) repos.push(directory);
    for (const entry of entries) {
      if (entry.type !== "FILE_INFO_TYPE_DIRECTORY") continue;
      const path = join(directory, entry.name);
      // the index can lag the disk, where a link may have taken the directory's place and lead out of the folder.
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) visit(path, entry.children ?? []);
    }
  };
  for (const folder of await api("config/folders") as { id: string; path: string; paused?: boolean }[]) {
    if (folder.paused) continue;
    visit(folder.path.replace(/^~(?=\/|$)/, homedir()), await api(`db/browse?folder=${encodeURIComponent(folder.id)}&dirsonly=true`) as Entry[] ?? []);
  }
  return repos;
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
  unfinished_run: "another run is active, or the next one will finish or undo it",
  interrupted: "an earlier run was cut short and its index.lock removed; check git status, then run git reset",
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
  let repos = args.filter(arg => !arg.startsWith("-"))
    .map(path => execFileSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim());
  if (!repos.length) {
    const event = events.begin("repo.discover");
    try { repos = await discover(syncthingApi()); } catch (error) {
      if (background) event.finish("failed", { errorCode: safeErrorCode(error), reasonCode: "syncthing_unavailable" });
      else console.error(`can't list synced folders: ${error instanceof Error ? error.message : error}`);
      return 1;
    }
    if (background) event.finish("succeeded", { itemCount: repos.length });
  }
  let failed = false;
  for (const repo of repos) {
    const event = events.begin("repo.align");
    try {
      const result = align(repo, { dryRun });
      // events carry no paths; run `git-align` on the host to see which repository it was.
      if (background) event.finish(outcomes[result.status], { action: result.status, reasonCode: result.reason, changed: result.status === "aligned", revision: result.revision, pendingCount: result.waitingFor?.length ?? 0 });
      else console.log(describe(repo, result));
    } catch (error) {
      failed = true;
      if (background) event.finish("failed", { errorCode: safeErrorCode(error) });
      else console.error(`failed   ${repo}  ${error instanceof Error ? error.message : error}`);
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
