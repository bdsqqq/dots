/**
 * Syncthing: how syncing is going, pause and resume all, look for changes now.
 *
 * what shows is one read of its REST API on this device (`stPaths` until
 * there's nothing left to ask, then `stParse`); when is watch.ts's to decide.
 * its event long poll runs only while a view holds this, so at rest nothing
 * claims to know: `live` is false and `controls read` says when it last looked.
 *
 * the api key stays in SyncthingProvider.qml: not in here, in a readback or in
 * what a request fails with. folder names and errors come from other machines.
 */
import { isRecord, opaqueId, plainName } from "./ids.ts";
import { watchInit, watchStep, type WatchDo, type WatchDown, type WatchEvent, type WatchFail, type WatchRules, type WatchState } from "./watch.ts";
import type { Call, Confirm, Face, Op, Row, Section, Vertical } from "./vertical.ts";

// ---- where it is, and the key.

/** what the one `<name …>…</name>` holds. null: there are several, or none. */
function stOnly(xml: string, name: string): { attributes: string; inside: string } | null {
  if ((xml.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?![\\w.-])`, "g")) ?? []).length !== 1) return null;
  const m = new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`).exec(xml);
  return m ? { attributes: m[1] ?? "", inside: m[2]! } : null;
}
/** by name, each once and all of them understood; else null. */
function stAttributes(text: string): { [name: string]: string } | null {
  const out: { [name: string]: string } = {};
  const rest = text.replace(/\s+([\w-]+)\s*=\s*(?:"([^"<&]*)"|'([^'<&]*)')/g, (_, name: string, a?: string, b?: string) => {
    if (out[name] !== undefined) return "?";
    out[name] = a ?? b ?? "";
    return "";
  });
  return rest.trim() === "" ? out : null;
}
/**
 * from its config.xml. null: no key there, or anything but a GUI that is
 * clearly on, on this device and plain http: the key travels in the clear, and
 * https there is self-signed. this is no XML parser, so what one would read
 * otherwise (CDATA, entities, anything twice) counts as not clear.
 */
export function stConfig(xml: string): { base: string; key: string } | null {
  const plain = xml.replace(/<!--[\s\S]*?-->/g, " ");
  if (plain.indexOf("<!") >= 0) return null;
  const gui = stOnly(plain, "gui");
  const is = gui ? stAttributes(gui.attributes) : null;
  if (gui === null || is === null || is["enabled"] !== "true" || is["tls"] !== "false") return null;
  const key = /^\s*([^<\s&]+)\s*$/.exec(stOnly(gui.inside, "apikey")?.inside ?? "");
  const at = /^\s*(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]|):(\d{1,5})\s*$/.exec(stOnly(gui.inside, "address")?.inside ?? "");
  if (key === null || at === null || Number(at[2]) < 1 || Number(at[2]) > 65535) return null;
  return { base: `http://${at[1] === "[::1]" ? "[::1]" : "127.0.0.1"}:${at[2]}/rest/`, key: key[1]! };
}

/**
 * the one command there is: all it should do comes on stdin (`stRequest`), as
 * anyone on this device can read an argv. not QML's XMLHttpRequest: in Qt 6.12
 * each aborted one takes one of the host's six connections with it for good.
 */
export const stCurl: readonly string[] = ["curl", "-q", "-K", "-"];
const stQuote = (v: string): string => `"${v.replace(/[\\"]/g, "\\$&")}"`;
/** bytes, for one answer: a full read of many folders is far below. */
const stMost = 8 * 1024 * 1024;
/** `seconds`: for each answer. a POST may take minutes, and one mustn't wait for another. */
export function stRequest(to: { base: string; key: string }, method: "GET" | "POST", paths: readonly string[], seconds: number): string {
  const lines = ["silent", "globoff", "fail-early", 'noproxy = "*"', `max-time = ${seconds}`, `max-filesize = ${stMost}`, `request = ${method}`, `header = ${stQuote(`X-API-Key: ${to.key}`)}`, 'write-out = "\\n=== %{http_code}\\n"'];
  if (method === "POST") lines.push("parallel", "parallel-immediate");
  for (const p of paths) lines.push(`url = ${stQuote(to.base + p)}`);
  return lines.join("\n") + "\n";
}
/** what curl wrote: an answer per url, in order for GETs. */
export function stAnswers(text: string): { status: number; body: string }[] {
  const cut = text.split(/\n=== (\d{3})\n/);
  const out: { status: number; body: string }[] = [];
  for (let i = 0; i + 1 < cut.length; i += 2) out.push({ status: Number(cut[i + 1]), body: cut[i]! });
  return out;
}

// ---- one read: some GETs, by path.

export type StParts = { readonly [path: string]: string };
const stFolders = "config/folders";
const stDevices = "system/connections";
const stStatus = (id: string): string => `db/status?folder=${encodeURIComponent(id)}`;

function stJson(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch (_) {
    return undefined;
  }
}
type StFolderConfig = { id: string; name: string; paused: boolean };
function stFolderConfigs(raw: unknown): StFolderConfig[] | null {
  if (!Array.isArray(raw)) return null;
  const out: StFolderConfig[] = [];
  for (const f of raw) if (isRecord(f) && typeof f["id"] === "string") out.push({ id: f["id"], name: plainName(f["label"]) || "Unnamed folder", paused: f["paused"] === true });
  return out;
}

/** what to GET next, given what's here; [] when that's all. */
export function stPaths(parts: StParts): string[] {
  if (parts[stFolders] === undefined || parts[stDevices] === undefined) return [stFolders, stDevices];
  return (stFolderConfigs(stJson(parts[stFolders])) ?? []).filter((f) => !f.paused).map((f) => stStatus(f.id)).filter((p) => parts[p] === undefined);
}

export type StFolderPhase = "synced" | "syncing" | "failed" | "stopped" | "scanning" | "starting" | "waiting" | "paused";
/** `key`: its id, for the driver only. `items`: failed ones, or ones still to get. */
export type StFolder = { id: string; key: string; name: string; phase: StFolderPhase; percent: number; items: number; error: string; need: number; size: number };
export type StPaused = "none" | "some" | "all";
/** `devices`: the others; `held`: how many of them are paused. */
export type StSnap = { devices: number; held: number; online: number; folders: readonly StFolder[] };

const stPaused = (s: { devices: number; held: number }): StPaused => (s.held === 0 ? "none" : s.held < s.devices ? "some" : "all");
const stCount = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
/** done, of `size`; never 100 while something is missing. */
const stPercent = (need: number, size: number): number => (size > need ? Math.min(99, Math.floor((100 * (size - need)) / size)) : size > 0 ? 0 : 99);
const stBusy: { readonly [state: string]: StFolderPhase } = {
  syncing: "syncing", "sync-preparing": "syncing", "sync-waiting": "syncing", scanning: "scanning", "scan-waiting": "scanning",
  cleaning: "scanning", "clean-waiting": "scanning", error: "stopped",
};

function stFolder(f: StFolderConfig, s: Record<string, unknown>): StFolder {
  const items = stCount(s["needTotalItems"]);
  const failed = stCount(s["errors"]);
  const need = stCount(s["needBytes"]);
  const size = stCount(s["globalBytes"]);
  const state = s["state"];
  const phase: StFolderPhase = f.paused ? "paused"
    : typeof s["error"] === "string" && s["error"] !== "" ? "stopped"
    : typeof state === "string" && stBusy[state] !== undefined ? stBusy[state]!
    : state !== "idle" ? "starting"
    : failed > 0 ? "failed" : items > 0 ? "waiting" : "synced";
  return { id: opaqueId("f", [f.id]), key: f.id, name: f.name, phase, percent: stPercent(need, size), items: phase === "failed" ? failed : items, error: plainName(s["error"]), need, size };
}

/** `text`: the parts, as JSON. null: not something Syncthing says. */
export function stParse(text: string): StSnap | null {
  const parts = stJson(text);
  if (!isRecord(parts)) return null;
  const get = (path: string): unknown => stJson(parts[path] as string | undefined);
  const folders = stFolderConfigs(get(stFolders));
  const devices = get(stDevices);
  if (folders === null || !isRecord(devices) || !isRecord(devices["connections"])) return null;
  const out: StFolder[] = [];
  for (const f of folders) {
    const s = f.paused ? {} : get(stStatus(f.id));
    if (!isRecord(s)) return null;
    out.push(stFolder(f, s));
  }
  const known = devices["connections"];
  const list = Object.keys(known).map((k) => known[k]).filter(isRecord);
  return { devices: list.length, held: list.filter((d) => d["paused"] === true).length, online: list.filter((d) => d["connected"] === true).length, folders: out };
}

// ---- its events: only a cue to read again.

const stEventNames = "StateChanged,FolderSummary,FolderErrors,FolderPaused,FolderResumed,DevicePaused,DeviceResumed,DeviceConnected,DeviceDisconnected,ConfigSaved";
const stPollSeconds = 4;
/** an answer to a long poll is never further away than this, then this long for a read: it hangs. */
export const stSilenceMs = 5500;
export const stReadSeconds = 2.5;
export const stWaitSeconds = stPollSeconds + stReadSeconds;
/** a scan answers when it's over, and goes on when we no longer wait. */
const stPauseSeconds = 8;
const stScanSeconds = 60;
/** where we are in its events. a restart counts them from 1 again, so `started` says of which run `since` is. */
export type StCursor = { since: number; started: string };
/** `since` -1: the last event there is, at once. */
export const stFirst: StCursor = { since: -1, started: "" };
const stEventsPath = (since: number): string =>
  `events?events=${stEventNames}&` + (since < 0 ? "limit=1&timeout=0" : `since=${since}&timeout=${stPollSeconds}`);
/** one long poll; what runs is asked after it. */
export const stPoll = (since: number): string[] => [stEventsPath(since), "system/status"];
/** `answers`: to stPoll. null: not something Syncthing says. */
export function stEvents(answers: readonly string[], from: StCursor): (StCursor & { news: boolean }) | null {
  const list = stJson(answers[0]);
  const status = stJson(answers[1]);
  const started = isRecord(status) ? status["startTime"] : undefined;
  if (!Array.isArray(list) || typeof started !== "string" || started === "") return null;
  const since = from.since;
  if (since >= 0 && started !== from.started) return { since: -1, started, news: true };
  let last = Math.max(0, since);
  for (const e of list) if (isRecord(e) && typeof e["id"] === "number") last = Math.max(last, e["id"]);
  return { since: last, started, news: since < 0 || list.length > 0 };
}
/** `code`: curl's exit code, -1 if it didn't start or was killed; `asked`: how many answers there should be. */
export function stDown(code: number, answers: readonly { status: number }[], asked: number): "" | WatchDown {
  if (code !== 0) return code === 7 ? "gone" : code === 28 ? "silent" : "odd";
  if (answers.some((a) => a.status === 401 || a.status === 403)) return "refused";
  return answers.length === asked && answers.every((a) => a.status === 200) ? "" : "odd";
}

// ---- what a request does (watch.ts runs it): what to POST, as JSON.

export type StWrite = { seconds: number; paths: readonly string[] };
const stWrite = (seconds: number, paths: readonly string[]): { body: string } => ({ body: JSON.stringify({ seconds, paths } satisfies StWrite) });
/** a scan shows nothing that is only ours: that every folder answered is the proof, and watch.ts waits for it. */
export const stShows = (op: string, value: unknown, s: StSnap): boolean => op !== "setPaused" || stPaused(s) === (value === true ? "all" : "none");
export function stPlan(op: string, value: unknown, s: StSnap): { body: string } | { fail: WatchFail } {
  if (op === "setPaused") {
    if (s.devices === 0) return { fail: "disappeared" };
    return stShows(op, value, s) ? { body: "" } : stWrite(stPauseSeconds, [value === true ? "system/pause" : "system/resume"]);
  }
  // one by one: "scan all" fails as a whole when any folder is paused.
  const paths = s.folders.filter((f) => f.phase !== "paused").map((f) => `db/scan?folder=${encodeURIComponent(f.key)}`);
  return paths.length > 0 ? stWrite(stScanSeconds, paths) : { fail: "disappeared" };
}

const stRules: WatchRules<StSnap> = { parse: stParse, plan: stPlan, shows: stShows, silenceMs: stSilenceMs };
export const stInit: WatchState<StSnap> = watchInit;
export const stStep = (s: WatchState<StSnap>, e: WatchEvent): WatchDo<StSnap> => watchStep(stRules, s, e);

// ---- the vertical.

export type StPhase = StFolderPhase | "alone" | "empty" | WatchDown | "unknown";
export type Syncthing = {
  live: boolean;
  phase: StPhase;
  /** all of the folders being synced; 0..99. */
  percent: number;
  /** items that failed, in all folders. */
  failed: number;
  devices: number;
  held: number;
  online: number;
  folders: readonly StFolder[];
  at: number;
  done: string;
};
export type SyncthingOps = { setPaused: boolean; rescan: null };

export function stReadback(s: WatchState<StSnap>): Syncthing {
  const snap = s.snap;
  const folders = snap ? snap.folders : [];
  const any = (p: StFolderPhase): boolean => folders.some((f) => f.phase === p);
  const syncing = folders.filter((f) => f.phase === "syncing");
  const sum = (pick: (f: StFolder) => number): number => syncing.reduce((n, f) => n + pick(f), 0);
  let phase: StPhase = s.down === "" ? "unknown" : s.down;
  if (snap) {
    // stopped folders need somebody; failed items wait until what moves is done.
    phase = stPaused(snap) === "all" || (folders.length > 0 && folders.every((f) => f.phase === "paused")) ? "paused" : folders.length === 0 ? "empty" : any("stopped") ? "stopped" : any("syncing") ? "syncing"
      : any("failed") ? "failed" : any("scanning") ? "scanning" : any("starting") ? "starting" : snap.online === 0 ? "alone" : any("waiting") ? "waiting" : "synced";
  }
  return {
    live: s.live, phase, percent: stPercent(sum((f) => f.need), sum((f) => f.size)),
    failed: folders.reduce((n, f) => n + (f.phase === "failed" ? f.items : 0), 0),
    devices: snap ? snap.devices : 0, held: snap ? snap.held : 0, online: snap ? snap.online : 0,
    folders, at: s.at, done: s.done,
  };
}

const stItems = (n: number): string => (n === 1 ? "1 item" : `${n} items`);
const stWords: { readonly [K in Exclude<StPhase, "syncing" | "failed">]: string } = {
  synced: "Up to date", stopped: "A folder stopped", scanning: "Looking for changes", starting: "Starting", waiting: "Waiting for devices", paused: "Paused",
  alone: "No devices online", empty: "No folders", gone: "Not running", silent: "Not answering", refused: "No access", odd: "Can't read its state", unknown: "…",
};
const stSome = (s: Syncthing): string => `${s.held} of ${s.devices} paused`;
function stSummary(s: Syncthing): string {
  if (!s.live) return "…";
  if (s.phase === "syncing") return `Syncing ${s.percent}%`;
  if (s.phase === "failed") return `${stItems(s.failed)} failed`;
  // "up to date" would only be about the others.
  if (stPaused(s) === "some" && (s.phase === "synced" || s.phase === "alone" || s.phase === "waiting")) return stSome(s);
  return stWords[s.phase];
}
function stFolderWord(f: StFolder): string {
  if (f.phase === "syncing") return `Syncing ${f.percent}%`;
  if (f.phase === "failed") return `${stItems(f.items)} failed`;
  if (f.phase === "waiting") return `${stItems(f.items)} to get`;
  return f.phase === "stopped" ? f.error || "Stopped" : f.phase === "scanning" ? "Scanning" : stWords[f.phase];
}
const stUp = (s: Syncthing): boolean => ["gone", "silent", "refused", "odd", "unknown"].indexOf(s.phase) < 0;

const stSetPaused: Op<boolean, Syncthing> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  // not live: the provider looks before it writes.
  check: (_, s) => (s.live && (!stUp(s) || s.devices === 0) ? "unavailable" : undefined),
  settle: (on, s, r) => (s.done === r.id && stUp(s) && stPaused(s) === (on ? "all" : "none") ? "applied" : "pending"),
  // the scan goes on without us.
  replaces: (_, pending) => pending.op === "rescan",
  timeoutMs: 10000,
};
const stRescan: Op<null, Syncthing> = {
  parse: (raw) => (raw === null ? null : undefined),
  check: (_, s) => (s.live && !stUp(s) ? "unavailable" : undefined),
  settle: (_, s, r) => (s.done === r.id && stUp(s) ? "applied" : "pending"),
  timeoutMs: stScanSeconds * 1000,
};
const stPause = (on: boolean): Call<SyncthingOps> => ({ op: "setPaused", input: on });
/** pausing asks, like turning Tailscale off. to undo: `confirm` in stSwitch and on the launcher's command. */
const stPauseAsks = { title: "Pause all syncing?", detail: "It stays paused after a restart, until you resume.", action: "Pause" };
/** what the switch shows and does; paused only for some is still on. */
const stSwitch = (s: Syncthing): { on: boolean; confirm?: Confirm } => (stPaused(s) === "all" ? { on: false } : { on: true, confirm: stPauseAsks });

function stSections(s: Syncthing): Section<SyncthingOps>[] {
  if (!s.live) return [{ title: "", rows: [{ key: "state", kind: "status", label: "", detail: "Checking…" }] }];
  if (!stUp(s)) return [{ title: "", rows: [{ key: "state", kind: "status", label: stSummary(s), detail: "" }] }];
  const paused = stPaused(s);
  const rows: Row<SyncthingOps>[] = [{ key: "state", kind: "status", label: stSummary(s), detail: paused === "all" ? "Nothing syncs until you resume" : `${s.online} of ${s.devices} devices online` }];
  if (paused === "some") rows.push({ key: "resume", kind: "button", label: "Resume all", detail: stSummary(s) === stSome(s) ? "" : stSome(s), action: stPause(false) });
  if (s.folders.some((f) => f.phase !== "paused")) rows.push({ key: "rescan", kind: "button", label: "Look for changes now", action: { op: "rescan", input: null } });
  const { on, confirm } = stSwitch(s);
  const power: Row<SyncthingOps>[] = s.devices === 0 ? [] : [Object.assign({ key: "power", kind: "toggle" as const, label: "Syncing", checked: on, action: stPause(on) }, confirm ? { confirm } : {})];
  return [{ title: "", rows: power }, { title: "", rows }, { title: "Folders", rows: s.folders.map((f) => ({ key: f.id, kind: "status" as const, label: f.name, detail: stFolderWord(f) })) }];
}

const stInvoke = (op: string, input: string): readonly string[] => ["qs", "ipc", "call", "controls", "invoke", "syncthing", op, input];

export const syncthing = {
  id: "syncthing",
  title: "Syncthing",
  symbol: "arrow.trianglehead.2.clockwise.rotate.90.circle.fill",
  keywords: ["syncthing", "sync", "files", "folders", "rescan"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setPaused: stSetPaused, rescan: stRescan },
  adopt: (raw) => (isRecord(raw) ? { state: raw as Syncthing } : undefined),
  // not live: true when it was read, which `checked` says.
  publish: (s: Syncthing) => ({
    live: s.live, checked: s.at > 0 ? new Date(s.at).toISOString() : null, phase: s.phase, percent: s.phase === "syncing" ? s.percent : null,
    paused: s.live && stUp(s) ? stPaused(s) : null, devices: s.devices, devicesPaused: s.held, online: s.online,
    folders: s.folders.map((f) => ({ id: f.id, name: f.name, phase: f.phase, percent: f.phase === "syncing" ? f.percent : null, items: f.items })),
  }),
  face: (s: Syncthing): Face => ({
    symbol: s.live && s.phase === "paused" ? "pause.circle.fill"
      : s.live && (s.phase === "stopped" || s.phase === "failed" || (!stUp(s) && s.phase !== "unknown")) ? "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90"
      : "arrow.trianglehead.2.clockwise.rotate.90.circle.fill",
    summary: stSummary(s),
  }),
  toggle: (s: Syncthing) => (s.live && stUp(s) && s.devices > 0 ? Object.assign({ change: (next: boolean) => stPause(!next) }, stSwitch(s)) : null),
  explain(op: string, reason: string, s: Syncthing | undefined): string | undefined {
    if ((reason === "unavailable" || reason === "driver") && s && !stUp(s) && s.phase !== "unknown") return stSummary(s).toLowerCase();
    if (op === "rescan" && reason === "timeout") return "still looking";
    if (op === "rescan" && reason === "driver") return "couldn't look in every folder";
    if (reason === "disappeared" || reason === "unavailable") return op === "rescan" ? "no folders to look in" : "no other devices";
    return undefined;
  },
  sections: stSections,
  commands: [
    { id: "syncthing-pause", kind: "confirm", confirm: "pause all syncing · it stays paused after a restart", title: "pause syncing", icon: "pause.circle.fill", tags: ["system"], keywords: ["syncthing", "files", "stop"], steps: [stInvoke("setPaused", "true")] },
    { id: "syncthing-resume", kind: "run", title: "resume syncing", icon: "arrow.trianglehead.2.clockwise.rotate.90.circle.fill", tags: ["system"], keywords: ["syncthing", "files", "start"], steps: [stInvoke("setPaused", "false")] },
    { id: "syncthing-rescan", kind: "run", title: "look for file changes now", icon: "arrow.trianglehead.2.clockwise.rotate.90.circle.fill", tags: ["system"], keywords: ["syncthing", "rescan", "sync now"], steps: [stInvoke("rescan", "")] },
  ],
} satisfies Vertical<Syncthing, SyncthingOps>;
