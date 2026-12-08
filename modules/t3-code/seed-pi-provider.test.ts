import { strict as assert } from "node:assert";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { seedFile, seedPiProvider } from "./seed-pi-provider.ts";

test("adds pi and keeps every other setting", () => {
  const next = JSON.parse(seedPiProvider('{"favorites":[1],"providerInstances":{"codex":{"driver":"codex"}}}')!);
  assert.deepEqual(next.favorites, [1]);
  assert.deepEqual(next.providerInstances.codex, { driver: "codex" });
  assert.deepEqual(next.providerInstances.pi, { driver: "pi", displayName: "Pi", enabled: true, usageAccess: "allowed" });
});

test("creates providerInstances when absent", () => {
  assert.equal(JSON.parse(seedPiProvider("{}")!).providerInstances.pi.enabled, true);
});

test("never overrides an existing pi entry, including a disabled one", () => {
  assert.equal(seedPiProvider('{"providerInstances":{"pi":{"driver":"pi","enabled":false}}}'), undefined);
});

test("treats a legacy providers.pi as present, so a migrated disable is not overridden", () => {
  assert.equal(seedPiProvider('{"providers":{"pi":{"enabled":false}}}'), undefined);
});

test("rejects non-object settings instead of rewriting them", () => {
  assert.throws(() => seedPiProvider("[]"));
  assert.throws(() => seedPiProvider("not json"));
});

test("seeds a file once, and creates a missing one holding only pi", async () => {
  const root = await mkdtemp(join(tmpdir(), "t3-seed-"));
  try {
    const fresh = join(root, "userdata", "settings.json");
    assert.equal(await seedFile(fresh), "created");
    assert.deepEqual(Object.keys(JSON.parse(await readFile(fresh, "utf8"))), ["providerInstances"]);
    assert.equal(await seedFile(fresh), "present");
    const path = join(root, "settings.json");
    await writeFile(path, '{"favorites":[]}');
    assert.equal(await seedFile(path), "seeded");
    assert.equal(JSON.parse(await readFile(path, "utf8")).providerInstances.pi.driver, "pi");
    assert.equal(await seedFile(path), "present");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("writes through a symlink instead of replacing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "t3-seed-"));
  try {
    const target = join(root, "real.json");
    const link = join(root, "settings.json");
    await writeFile(target, "{}");
    await symlink(target, link);
    assert.equal(await seedFile(link), "seeded");
    assert.ok((await lstat(link)).isSymbolicLink());
    assert.equal(JSON.parse(await readFile(target, "utf8")).providerInstances.pi.enabled, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
