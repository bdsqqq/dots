import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Extensions keep state shared with live agents under `tmpdir()`, such as the web
// snapshot store, so each test file gets its own. Setup runs before the test file is
// imported, which matters because that store resolves its path at import.
const original = process.env.TMPDIR;
const root = mkdtempSync(join(tmpdir(), "pi-vitest-"));

// The SDK transpiles extensions through jiti, which caches by content hash under
// `tmpdir()`. Without that cache, tests that load every extension time out under load.
const jitiCache = join(tmpdir(), "jiti");
mkdirSync(jitiCache, { recursive: true });
symlinkSync(jitiCache, join(root, "jiti"));

process.env.TMPDIR = root;

afterAll(() => {
  if (original === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = original;
  // Unlinks the cache symlink without following it.
  rmSync(root, { recursive: true, force: true });
});
