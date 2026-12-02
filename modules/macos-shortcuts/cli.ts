/** the only argv adapter: one event per operation, exit 1 on failure, never on "nothing to do". */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createEventLogger, safeErrorCode, type Outcome } from "../service-events/events.ts";
import { nativeDeps, plan, ShortcutError, sync, type Deps, type Input } from "./core.ts";

export class UsageError extends Error {}
const usage = "usage: cli.ts status|sync --file PATH [--domain NSGlobalDomain] [--baseline PATH] [--notify]";

export type Command = Input & { op: "status" | "sync"; notify: boolean };

export function parse(argv: string[]): Command {
  const [op, ...rest] = argv;
  if (op !== "status" && op !== "sync") throw new UsageError(usage);
  const v: { file?: string; domain: string; baseline?: string; notify: boolean } = { domain: "NSGlobalDomain", notify: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--notify") { v.notify = true; continue; }
    const value = rest[++i];
    if (!value || value.startsWith("--")) throw new UsageError(`${flag} needs a value\n${usage}`);
    if (flag === "--file") v.file = value;
    else if (flag === "--domain") v.domain = value;
    else if (flag === "--baseline") v.baseline = value;
    else throw new UsageError(`unknown flag ${flag}\n${usage}`);
  }
  if (!v.file) throw new UsageError(`${op} needs --file\n${usage}`);
  // one baseline per domain, outside the repo: it is machine state, not a preference.
  const baseline = v.baseline ?? join(homedir(), ".local/state/macos-shortcuts", `${v.domain}.json`);
  return { op, file: v.file, domain: v.domain, baseline, notify: v.notify };
}

/** cosmetic: the user should KNOW a change was saved or applied. never fails the operation. */
export const osascriptNotify = (message: string) => {
  try { execFileSync("osascript", ["-e", `display notification "${message}" with title "macos-shortcuts"`]); } catch { /* cosmetic */ }
};
const plural = (n: number) => `${n} shortcut change${n === 1 ? "" : "s"}`;
export function message(r: { toFile: string[]; toLive: string[]; conflicts: string[]; baseline: string }): string | undefined {
  const parts = [
    r.toFile.length && `saved ${plural(r.toFile.length)} to app-shortcuts.json`,
    r.toLive.length && `applied ${plural(r.toLive.length)} from app-shortcuts.json`,
  ].filter(Boolean);
  if (!parts.length) return undefined;
  // with no baseline there is no edit history, so say only what is known: the two sides disagreed.
  const why = r.baseline === "present" ? "edited in both places" : "differed";
  return parts.join(", ") + (r.conflicts.length ? ` (${r.conflicts.length} ${why}: the system won)` : "");
}

export function main(argv: string[], deps: Deps = nativeDeps, log = createEventLogger("macos-shortcuts"),
    notify: (message: string) => void = osascriptNotify): number {
  let cmd: Command;
  try { cmd = parse(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message); return 2;
  }
  // trigger distinguishes watcher fires from activation and from a human running the command.
  const event = log.begin(`shortcuts.${cmd.op}`, "background", { trigger: process.env.MACOS_SHORTCUTS_TRIGGER ?? "manual" });
  try {
    if (cmd.op === "status") {
      const { next: _next, seen: _seen, ...r } = plan(deps, cmd);
      event.finish("skipped", { reasonCode: "status", readiness: r.baseline, itemCount: r.itemCount,
        toFileCount: r.toFile.length, toLiveCount: r.toLive.length, conflictCount: r.conflicts.length, changed: false });
      console.log(JSON.stringify(r, null, 2));
      return 0;
    }
    const r = sync(deps, cmd);
    const outcome: Outcome = r.status === "unchanged" ? "skipped" : r.status === "conflict-resolved" ? "degraded" : "succeeded";
    event.finish(outcome, { reasonCode: r.status.replace("-", "_"), readiness: r.baseline, itemCount: r.itemCount,
      toFileCount: r.toFile.length, toLiveCount: r.toLive.length, conflictCount: r.conflicts.length,
      changed: r.toFile.length + r.toLive.length > 0 });
    const text = cmd.notify ? message(r) : undefined;
    if (text) notify(text);
    return 0;
  } catch (e) {
    event.finish("failed", { errorCode: safeErrorCode(e), ...(e instanceof ShortcutError ? { reasonCode: e.code.replace("-", "_") } : {}) });
    console.error(`macos-shortcuts ${cmd.op}: ${(e as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
