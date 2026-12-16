/** the only argv adapter: operations stay free of argv, events and exit codes. */
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import { createEventLogger, safeErrorCode, type EventContext } from "../service-events/events.ts";
import { AppPinError, install, loadApps, nativeDeps, record, worktree, type App, type BundleApp, type Deps } from "./pins.ts";
import { publish, publishFile } from "./publish.ts";

export type Command =
  | { op: "record"; repo: string; apps: App[] }
  | { op: "install"; repo: string; apps: App[] }
  | { op: "publish"; remote: string; host: string; cacheDir: string; notify: boolean; apps: App[] }
  | { op: "publish-file"; repo: string; remote: string; host: string; cacheDir: string; notify: boolean; name: string; path: string;
      /** the pinned app that writes the file; its writes publish only at or above its pin. */
      app?: BundleApp };

type AppCommand = Exclude<Command, { op: "publish-file" }>;

export class UsageError extends Error {}
const usage = "usage: cli.ts record|install --repo DIR [APP...] | publish --remote URL --host NAME [--cache-dir DIR] [--notify] [APP...]"
  + " | publish-file --repo DIR --remote URL --host NAME [--cache-dir DIR] [--notify] [--app APP] NAME PATH";

export function parse(argv: string[], catalog = loadApps()): Command {
  const [op, ...rest] = argv;
  const flags = new Map<string, string | true>(), names: string[] = [];
  const valued = new Set(["--repo", "--remote", "--host", "--cache-dir", "--app"]), switches = new Set(["--notify"]);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (valued.has(arg)) {
      const value = rest[++i];
      if (!value || value.startsWith("--")) throw new UsageError(`${arg} needs a value\n${usage}`);
      flags.set(arg, value);
    } else if (switches.has(arg)) flags.set(arg, true);
    else if (arg.startsWith("-")) throw new UsageError(`unknown flag ${arg}\n${usage}`);
    else names.push(arg);
  }
  const cacheDir = flags.get("--cache-dir");
  const cache = typeof cacheDir === "string" ? cacheDir : join(homedir(), ".local/state/app-pins");
  if (op === "publish-file") {
    const [name, path, ...extra] = names;
    if (!name || !path || extra.length) throw new UsageError(`publish-file takes NAME PATH\n${usage}`);
    if (isAbsolute(path) || normalize(path).startsWith("..")) throw new UsageError(`publish-file PATH must be inside the repo: ${path}`);
    const v = (flag: string) => { const x = flags.get(flag); if (typeof x !== "string") throw new UsageError(`${op} needs ${flag}\n${usage}`); return x; };
    const appName = flags.get("--app");
    let app: BundleApp | undefined;
    if (typeof appName === "string") {
      const found = catalog[appName];
      if (!found || found.kind === "vendor") throw new UsageError(`--app must name a pinned app bundle: ${appName}`);
      app = found;
    }
    return { op, repo: v("--repo"), remote: v("--remote"), host: v("--host"), cacheDir: cache,
      notify: flags.get("--notify") === true, name, path: normalize(path), ...(app ? { app } : {}) };
  }
  const unknown = names.filter(n => !catalog[n]);
  if (unknown.length) throw new UsageError(`unknown app ${unknown.join(", ")}; known: ${Object.keys(catalog).join(", ")}`);
  const apps = (names.length ? names : Object.keys(catalog)).map(n => catalog[n]);
  const value = (flag: string) => {
    const v = flags.get(flag);
    if (typeof v !== "string") throw new UsageError(`${op} needs ${flag}\n${usage}`);
    return v;
  };
  const only = (allowed: string[]) => {
    const extra = [...flags.keys()].filter(f => !allowed.includes(f));
    if (extra.length) throw new UsageError(`${op} does not take ${extra.join(", ")}\n${usage}`);
  };
  if (op === "record") { only(["--repo"]); return { op, repo: value("--repo"), apps }; }
  if (op === "install") { only(["--repo"]); return { op, repo: value("--repo"), apps }; }
  if (op === "publish") {
    only(["--remote", "--host", "--cache-dir", "--notify"]);
    return { op, remote: value("--remote"), host: value("--host"), notify: flags.get("--notify") === true, apps,
      cacheDir: cache };
  }
  throw new UsageError(usage);
}

type Outcome = { context: EventContext; notify?: string };
async function runOne(command: AppCommand, app: App, deps: Deps): Promise<Outcome> {
  if (command.op === "record") {
    const r = await record(app, worktree(command.repo), deps);
    return { context: r.status === "absent" ? { reasonCode: "absent", changed: false }
      : { reasonCode: r.status, changed: r.changed, fromVersion: r.from, toVersion: r.to } };
  }
  if (command.op === "install") {
    const r = await install(app, worktree(command.repo), deps);
    return { context: { reasonCode: r.status, changed: r.status === "installed", toVersion: r.version } };
  }
  return publishOne(command, app, deps);
}
async function publishOne(command: Extract<Command, { op: "publish" }>, app: App, deps: Deps): Promise<Outcome> {
  const r = await publish(app, deps, command);
  const versions = r.status === "absent" ? {}
    : "record" in r ? { fromVersion: r.record.from, toVersion: r.record.to } : { fromVersion: r.from, toVersion: r.to };
  return {
    context: { reasonCode: r.status, changed: r.status === "published", networkSkipped: r.networkSkipped,
      attempt: r.attempts, ...r.timings, ...versions, ...(r.status === "published" ? { revision: r.commit } : {}) },
    notify: r.status === "published" && command.notify ? `pushed ${app.name} ${r.record.to} to main` : undefined,
  };
}

async function publishFileCommand(command: Extract<Command, { op: "publish-file" }>, deps: Deps,
    log: ReturnType<typeof createEventLogger>): Promise<number> {
  const event = log.begin("file.publish", "background", { action: command.name });
  try {
    const r = await publishFile({ name: command.name, path: command.path, app: command.app }, command, deps);
    // a gated skip names the installed build against the pin that held it back.
    const versions = "pinned" in r ? { fromVersion: r.installed, toVersion: r.pinned } : {};
    event.finish("succeeded", { action: command.name, reasonCode: r.status, changed: r.status === "published", ...versions,
      networkSkipped: r.networkSkipped, attempt: r.attempts, ...r.timings, ...(r.status === "published" ? { revision: r.commit } : {}) });
    if (r.status === "published" && command.notify) {
      try { deps.run("osascript", ["-e", `display notification "pushed ${command.name} to main" with title "app-pins"`]); } catch { /* cosmetic */ }
    }
    return 0;
  } catch (error) {
    event.finish("failed", { action: command.name, errorCode: safeErrorCode(error) });
    console.error(`app-pins publish-file ${command.name}: ${(error as Error).message ?? error}`);
    return 1;
  }
}

/** one event per app, even when it fails, so a run is reconstructable from the log alone. */
export async function main(argv: string[], deps: Deps = nativeDeps, log = createEventLogger("app-pins"),
    catalog: Record<string, App> = loadApps()): Promise<number> {
  let command: Command;
  try { command = parse(argv, catalog); }
  catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    return 2;
  }
  if (command.op === "publish-file") return publishFileCommand(command, deps, log);
  let status = 0;
  for (const app of command.apps) {
    const event = log.begin(`app.${command.op}`, "background", { action: app.name });
    try {
      const { context, notify } = await runOne(command, app, deps);
      event.finish("succeeded", { action: app.name, ...context });
      if (notify) {
        try { deps.run("osascript", ["-e", `display notification "${notify}" with title "app-pins"`]); } catch { /* cosmetic */ }
      }
    } catch (error) {
      status = 1;
      // expected failures keep their domain code; everything else stays a generic code,
      // never exception text in the event. the message goes to stderr for the log file.
      event.finish("failed", { action: app.name, errorCode: safeErrorCode(error),
        ...(error instanceof AppPinError ? { reasonCode: error.code } : {}) });
      console.error(`app-pins ${command.op} ${app.name}: ${(error as Error).message ?? error}`);
    }
  }
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
