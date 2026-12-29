/**
 * one event per significant operation of the shell, in the envelope of
 * ../../service-events/events.ts, so the same Axiom fields decode it. that
 * file needs node; this one runs in qml, and events.test.ts holds the two to
 * the same rules.
 *
 * FrameLogic.js is a `.pragma library`: one instance per engine, so every qml
 * file that imports it reports into the one queue here. ../ShellEvents.qml
 * empties it. finishing an operation only notes a few numbers; ids, checks and
 * JSON wait for `takeEventLines`, off the interaction's path. nothing here throws.
 *
 * the dataset is private, so what explains an operation may go in it as it is:
 * the app, the query, the network, a path, the error's own words. never a
 * credential or a notification's title or text. this is wider than what
 * service-events allows its services; the envelope is the same.
 */

/** `unknown`: handed to something that never says how it went. */
export type EventOutcome = "succeeded" | "failed" | "degraded" | "skipped" | "unknown";
/** `interactive`: someone at the device, or a script playing them over ipc. */
export type EventTraffic = "interactive" | "background";
export type EventValue = string | number | boolean | null | undefined;
export type EventValues = { readonly [key: string]: EventValue };

const eventSymbol = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,95}$/;
const eventVersion = /^[0-9][0-9A-Za-z.+_ ()-]{0,63}$/;
/**
 * journalctl's JSON says null for a message over 4096 bytes, so a line stays
 * under it, whatever its text.
 */
export const eventLineBytes = 3800;
/** what each key may hold: a pattern, the type of a plain value, or `{ text }`, the most characters of any text. */
export const eventKeys: { readonly [key: string]: RegExp | "number" | "boolean" | { readonly text: number } } = {
  query: { text: 200 }, appId: { text: 200 }, appName: { text: 100 }, ssid: { text: 64 }, output: { text: 64 }, path: { text: 400 }, error: { text: 1500 },
  surface: eventSymbol, page: eventSymbol, zone: eventSymbol, vertical: eventSymbol,
  trigger: eventSymbol, action: eventSymbol, reasonCode: eventSymbol, fromState: eventSymbol, toState: eventSymbol,
  sourceHash: /^[a-f0-9]{16}$/, unverifiedHash: /^[a-f0-9]{16}$/, configHash: /^[a-f0-9]{16}$/, revision: /^[a-f0-9]{40}$/,
  quickshellVersion: eventVersion, niriVersion: eventVersion,
  quickshellBuild: /^[a-z0-9]{32}$/, niriBuild: /^[a-z0-9]{32}$/,
  sourceAvailable: "boolean",
  itemCount: "number", changedCount: "number", typedCount: "number", stepCount: "number", failedStep: "number", exitCode: "number",
  droppedCount: "number",
  firstFrameMs: "number", frameCount: "number", slowFrameCount: "number", worstFrameMs: "number", frameBudgetMs: "number",
  slowestMs: "number", visibleMs: "number", replyMs: "number",
  fromPercent: "number", toPercent: "number",
  progress: "number", travelPx: "number", driftPx: "number",
};

/** a password in a command's own output, say. */
const credential = /((?:password|passwd|passphrase|psk|secret|token|api[-_ ]?key|authorization|cookie)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|(?:bearer |basic )?\S+)/gi;
/** one line of at most `most` characters, without control bytes: journald would export those as bytes. */
export function eventText(value: string, most: number): string {
  const line = value.slice(0, 20000).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(credential, "$1[redacted]").trim();
  // not half of a surrogate pair.
  return line.length <= most ? line : line.slice(0, most - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}
function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return n;
}

/** `share`: of each text's most characters. */
export function eventContext(values: EventValues, share = 1): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(values)) {
    const rule = Object.prototype.hasOwnProperty.call(eventKeys, key) ? eventKeys[key] : undefined;
    const value = values[key];
    if (rule === "number") {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = Math.round(value * 1000) / 1000;
    } else if (rule === "boolean") {
      if (typeof value === "boolean") out[key] = value;
    } else if (rule === undefined || typeof value !== "string") continue;
    else if (rule instanceof RegExp) {
      if (rule.test(value)) out[key] = value;
    } else {
      const text = eventText(value, Math.floor(rule.text * share));
      if (text !== "") out[key] = text;
    }
  }
  return out;
}

/** a finished operation, not yet an event. */
type Done = { operation: string; traffic: EventTraffic; outcome: EventOutcome; at: number; ms: number; first: EventValues; last: EventValues };

/** the most that waits; past it the oldest go, and the next event says how many. */
export const eventQueueLimit = 64;
const eventHub: { waiting: Done[]; open: Set<EventRun>; left: boolean; dropped: number; clock: () => number; wake: (() => void) | null; budget: number } = {
  waiting: [], open: new Set(), left: false, dropped: 0, clock: () => Date.now(), wake: null, budget: 1000 / 60,
};

/** `clock`: monotonic ms. `wake`: something waits; called for every event, inside the operation, so it only starts a timer. */
export function listenEvents(clock: () => number, wake: (() => void) | null): void {
  eventHub.left = false;
  eventHub.clock = clock;
  eventHub.wake = wake;
}
export function eventNow(): number {
  // the clock is a qml object: gone while a reload deletes the shell.
  try { return eventHub.clock(); } catch (_) { return Date.now(); }
}
export function eventsWaiting(): number { return eventHub.waiting.length; }

/** an operation that is over already, or was timed elsewhere. */
export function recordEvent(operation: string, traffic: EventTraffic, outcome: EventOutcome, ms: number, first: EventValues = {}, last: EventValues = {}): void {
  if (eventHub.left) return;
  try {
    if (eventHub.waiting.length >= eventQueueLimit) {
      eventHub.waiting.shift();
      eventHub.dropped++;
    }
    eventHub.waiting.push({ operation, traffic, outcome, at: Date.now(), ms, first, last });
    if (eventHub.wake) eventHub.wake();
  } catch (_) {
    // telemetry never breaks what it watches.
  }
}

export type EventRun = {
  readonly started: number;
  /** once: whatever ends it later changes nothing. true for the call that did. */
  finish(outcome: EventOutcome, values?: EventValues): boolean;
  /** it turned out to be something else's: says nothing. */
  drop(): void;
};
/** `ago`: ms since it really began. what is under way when the shell goes is told by `leaveEvents`. */
export function beginEvent(operation: string, traffic: EventTraffic, first: EventValues = {}, ago = 0): EventRun {
  const started = eventNow() - Math.max(0, ago);
  let over = false;
  const run: EventRun = {
    started,
    finish(outcome: EventOutcome, values: EventValues = {}): boolean {
      if (over) return false;
      over = true;
      eventHub.open.delete(run);
      recordEvent(operation, traffic, outcome, eventNow() - started, first, values);
      return true;
    },
    drop(): void {
      over = true;
      eventHub.open.delete(run);
    },
  };
  eventHub.open.add(run);
  return run;
}

/**
 * the shell is being deleted (a reload, or a quit it hears of): what is still
 * under way ends here, in the order it began, and nothing is said after. so it
 * doesn't matter in which order qt deletes the rest.
 */
export function leaveEvents(): void {
  for (const run of Array.from(eventHub.open)) run.finish("skipped", { reasonCode: "reloaded" });
  eventHub.left = true;
}

/** a v4 id. qml has no crypto; these only tell events apart. */
function eventId(): string {
  let out = "";
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += "-";
    out += (i === 12 ? 4 : i === 16 ? 8 + Math.floor(Math.random() * 4) : Math.floor(Math.random() * 16)).toString(16);
  }
  return out;
}

/** what every event says of the shell that sent it (`readIdentity`). */
export type ShellIdentity = { readonly host: string; readonly context: EventValues; readonly startedAt: number | null };
export const noIdentity: ShellIdentity = { host: "unknown", context: { sourceAvailable: false }, startedAt: null };

/** empties the queue: one JSON line per event. */
export function takeEventLines(identity: ShellIdentity): string[] {
  const waiting = eventHub.waiting;
  eventHub.waiting = [];
  const lines: string[] = [];
  for (const e of waiting) {
    try {
      const dropped = eventHub.dropped > 0 ? { droppedCount: eventHub.dropped } : {};
      const line = (share: number): string => JSON.stringify({
        schemaVersion: 1,
        timestamp: new Date(e.at).toISOString(),
        eventId: eventId(),
        operationId: eventId(),
        service: "quickshell",
        host: identity.host,
        operation: e.operation,
        traffic: e.traffic,
        outcome: e.outcome,
        durationMs: Math.max(0, Math.round(e.ms * 1000) / 1000),
        context: eventContext(Object.assign({}, identity.context, e.first, e.last, dropped), share),
      });
      let share = 1, text = line(share);
      while (utf8Bytes(text) > eventLineBytes && share > 0.01) text = line(share /= 2);
      lines.push(text);
      eventHub.dropped = 0;
    } catch (_) {
      eventHub.dropped++;
    }
  }
  return lines;
}

/** sha256 of nothing: a hash of files that couldn't be read. */
const emptyDigest = "e3b0c44298fc1c14";

/** a store path's hash and the version in its name: never the path. */
function storeBuild(path: string): { build: string; version: string } {
  const m = /^\/nix\/store\/([a-z0-9]{32})-([^/]+)/.exec(path);
  const version = m ? /-([0-9].*)$/.exec(m[2]!) : null;
  return { build: m ? m[1]! : "", version: version ? version[1]! : "" };
}

/**
 * what ../ShellEvents.qml's script printed, one `key value` a line.
 *
 * the files on disk are the ones running only if none changed since quickshell
 * began to read them (`startedAt`, ms): it doesn't watch them while it loads.
 * if one did, or the start isn't known, it may run a mix: neither `sourceHash`
 * nor a commit is claimed, and what the disk has goes in `unverifiedHash`.
 * the script prints no `hash` when any part of it failed: then neither is there.
 * the hash is of the code. `configHash` is of the settings the shell writes
 * itself (layout, displays, ambient), as they were at the load.
 * `launchedAt`: the process's start, for its first load; null on a reload,
 * whose start is the journal's line for it.
 */
export function readIdentity(text: string, launchedAt: number | null): ShellIdentity {
  const got: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(" ");
    if (at > 0) got[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  const number = (key: string): number => (got[key] ? Number(got[key]) : NaN);
  const reload = number("reload") * 1000;
  const startedAt = launchedAt ?? (Number.isFinite(reload) ? reload : null);
  // a file's time is of the last kernel tick, so it can be a few ms early.
  const unchanged = startedAt !== null && number("changed") * 1000 <= startedAt - 10;
  const quickshell = storeBuild(got["quickshell"] ?? ""), niri = storeBuild(got["niri"] ?? "");
  const digest = (key: string): string => (/^[a-f0-9]{64}$/.test(got[key] ?? "") && !got[key]!.startsWith(emptyDigest) ? got[key]!.slice(0, 16) : "");
  const disk = digest("hash");
  const hash = unchanged ? disk : "";
  return {
    host: /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(got["host"] ?? "") ? got["host"]!.replace(/\..*$/, "") : "unknown",
    startedAt,
    context: {
      sourceAvailable: hash.length === 16,
      sourceHash: hash,
      unverifiedHash: unchanged ? "" : disk,
      configHash: digest("config"),
      revision: hash.length === 16 ? got["revision"] : "",
      quickshellVersion: quickshell.version,
      quickshellBuild: quickshell.build,
      niriVersion: niri.version,
      niriBuild: niri.build,
    },
  };
}

/**
 * the frames of one animation. a gap over 1.5 refreshes is a slow frame. gaps
 * under a finger don't count: one that rests draws nothing.
 */
export type FrameRun = { first: number | null; last: number | null; count: number; slow: number; worst: number; readonly budget: number };
/** `budget`: ms per refresh; without one, the last one said. */
export function frameRun(budget = 0): FrameRun {
  if (budget > 0) eventHub.budget = budget;
  return { first: null, last: null, count: 0, slow: 0, worst: 0, budget: eventHub.budget };
}
export function frameSeen(run: FrameRun, now: number, moving: boolean): void {
  if (run.first === null) run.first = now;
  run.count++;
  if (run.last !== null && moving) {
    const gap = now - run.last;
    if (gap > run.worst) run.worst = gap;
    if (gap > run.budget * 1.5) run.slow++;
  }
  run.last = moving ? now : null;
}
export function frameValues(run: FrameRun): EventValues {
  return { frameCount: run.count, slowFrameCount: run.slow, worstFrameMs: run.worst, frameBudgetMs: run.budget };
}

/**
 * what is known of a launcher command that ended well. most only say they
 * exited, so what became of it is `unknown`. `controls invoke` answers: an
 * accepted request has a `control.change` of its own, a refused one failed here.
 */
export function commandEnd(argv: readonly string[], reply: string): { outcome: EventOutcome; values: EventValues } {
  const dispatched = { outcome: "unknown", values: { reasonCode: "dispatched", exitCode: 0 } } as const;
  if (argv.slice(0, 5).join(" ") !== "qs ipc call controls invoke") return dispatched;
  let said: { accepted?: unknown; error?: unknown } = {};
  try { said = (JSON.parse(reply) as typeof said | null) ?? {}; } catch (_) { /* not an answer */ }
  if (typeof said.accepted === "string") return dispatched;
  return { outcome: "failed", values: { reasonCode: typeof said.error === "string" ? said.error : "no_reply", exitCode: 0, error: reply } };
}

/** the refresh of `output` in ms, from the displays vertical's state; 0: not known. */
export function refreshBudget(displays: unknown, output: string): number {
  const outputs = (displays as { outputs?: readonly { name: string; current: number; modes?: readonly { refresh: number }[] }[] } | null)?.outputs ?? [];
  const o = outputs.find((x) => x.name === output);
  const mode = o?.modes?.[o.current];
  return mode && mode.refresh > 0 ? 1e6 / mode.refresh : 0;
}

/** ../design/Compositor.qml's reason for frozen glass, which can hold a path, as a symbol to group by. */
export function glassReason(why: string): string {
  for (const [said, code] of [
    ["event stream down", "stream_down"], ["other than the unchanged one", "foreign_config"], ["timed out", "probe_timeout"], ["probe exited", "probe_failed"],
    ["no NIRI_SOCKET", "no_niri"], ["no niri pid", "no_niri"], ["unreadable", "config_unreadable"], ["can't stat", "config_unreadable"],
    ["rejects", "config_rejected"], ["uses include", "config_include"],
  ] as const) if (why.indexOf(said) >= 0) return code;
  return "not_hidden";
}
