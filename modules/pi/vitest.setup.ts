import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll } from "vitest";

// Extensions keep state shared with live agents under `tmpdir()`, such as the web
// snapshot store, so each test file gets its own. Setup runs before the test file is
// imported, which matters because that store resolves its path at import.
// Sessions live under the agent dir instead, so that moves too.
const original = {
  TMPDIR: process.env.TMPDIR,
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  PI_CODING_AGENT_SESSION_DIR: process.env.PI_CODING_AGENT_SESSION_DIR,
};
const root = mkdtempSync(join(tmpdir(), "pi-vitest-"));

// The SDK transpiles extensions through jiti, which caches by content hash under
// `tmpdir()`. Without that cache, tests that load every extension time out under load.
const jitiCache = join(tmpdir(), "jiti");
mkdirSync(jitiCache, { recursive: true });
symlinkSync(jitiCache, join(root, "jiti"));

const realSessions = join(homedir(), ".pi", "agent", "sessions");
const listRealSessions = () =>
  existsSync(realSessions)
    ? readdirSync(realSessions, { recursive: true, encoding: "utf8" }).filter(
        (name) => name.endsWith(".jsonl"),
      )
    : [];
const sessionsBefore = new Set(listRealSessions());

process.env.TMPDIR = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
// Takes precedence over the agent dir, so an inherited value would leak sessions.
delete process.env.PI_CODING_AGENT_SESSION_DIR;

afterAll(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  // Unlinks the cache symlink without following it.
  rmSync(root, { recursive: true, force: true });

  // Live agents add sessions while tests run. Only this file's have a cwd in `root`.
  const leaked = listRealSessions().filter((name) => {
    if (sessionsBefore.has(name)) return false;
    try {
      const [header = ""] = readFileSync(
        join(realSessions, name),
        "utf8",
      ).split("\n", 1);
      return String(JSON.parse(header).cwd).includes(basename(root));
    } catch {
      // Moved or half-written by a live agent.
      return false;
    }
  });
  if (leaked.length > 0) {
    throw new Error(
      `tests wrote sessions into ${realSessions}:\n${leaked.join("\n")}`,
    );
  }
});
