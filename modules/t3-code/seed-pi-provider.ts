#!/usr/bin/env node
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const provider = { driver: "pi", displayName: "Pi", enabled: true, usageAccess: "allowed" };

/** returns the new file text, or undefined when nothing should change. an existing pi entry is never touched, even if disabled, including a legacy `providers.pi` that t3 migrates. */
export function seedPiProvider(text: string): string | undefined {
  const settings = JSON.parse(text);
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) throw new Error("settings.json is not an object");
  if (settings.providerInstances?.pi !== undefined || settings.providers?.pi !== undefined) return undefined;
  return `${JSON.stringify({ ...settings, providerInstances: { ...settings.providerInstances, pi: provider } }, null, 2)}\n`;
}

/** runs before T3 starts. a fresh host has no file yet, and t3 would otherwise create one with pi disabled, so a missing file is created holding only pi. t3 fills in its own defaults. symlinked settings are written through. */
export async function seedFile(path: string): Promise<"seeded" | "present" | "created"> {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, seedPiProvider("{}")!, { mode: 0o600, flag: "wx" });
    return "created";
  }
  const next = seedPiProvider(text);
  if (next === undefined) return "present";
  const target = await realpath(path);
  const temporary = `${target}.seed-${process.pid}`;
  await writeFile(temporary, next, { mode: 0o600 });
  await rename(temporary, target);
  return "seeded";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const path = process.argv[2] ?? join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata", "settings.json");
  console.log(JSON.stringify({ event: "t3.seed-pi-provider", path, result: await seedFile(path) }));
}
