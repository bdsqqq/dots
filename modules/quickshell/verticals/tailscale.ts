/**
 * Tailscale: on or off, the exit node, the tailnet's name.
 *
 * what shows is always tailscaled's own status and prefs, read together
 * (`tsParse`); when is watch.ts's to decide. TailscaleProvider.qml runs the three curls.
 *
 * a change is the pref edit `tailscale up`, `down` and `set --exit-node` make,
 * sent to the same socket: the cli's `up` starts a login when there is none,
 * then waits for it.
 */
import { isRecord, opaqueId, plainName } from "./ids.ts";
import { watchInit, watchSo, watchStep, type WatchDo, type WatchDown, type WatchEvent, type WatchFail, type WatchRules, type WatchState } from "./watch.ts";
import type { OpCall } from "../launcher/results.ts";
import type { Call, Face, Op, Row, Section, Vertical } from "./vertical.ts";

// ---- what one read says.

/** `key`: tailscale's id for the device, for the driver only. */
export type TsNode = { id: string; key: string; name: string; online: boolean };
export type TsPhase = "on" | "connecting" | "off" | "login" | "approval" | "taken" | "starting";
/** `auto`: tailscaled picks the exit node, and `exit` is its pick, "" while it has none: nothing gets out then. */
export type TsSnap = { phase: TsPhase; tailnet: string; auto: boolean; exit: string; nodes: readonly TsNode[] };

/** between the two answers of one read; JSON can't hold it. */
export const tsMark = "\n===\n";
const tsPhases: { readonly [backend: string]: TsPhase } = {
  Running: "on", Starting: "connecting", Stopped: "off", NeedsLogin: "login", NeedsMachineAuth: "approval", InUseOtherUser: "taken",
};

const tsString = (v: unknown): string => (typeof v === "string" ? v : "");
/** "box.example.ts.net." → "box": unique in the tailnet, which HostName isn't. */
const tsLabel = (p: Record<string, unknown>): string => plainName(tsString(p["DNSName"]).split(".")[0] || p["HostName"]) || "Unnamed device";

/** status, `tsMark`, prefs. null: not something tailscaled says, or not all of it: half an answer mustn't pass for "None". */
export function tsParse(text: string): TsSnap | null {
  const parts = text.split(tsMark);
  let status: unknown;
  let prefs: unknown;
  try {
    status = JSON.parse(parts[0] ?? "");
    prefs = JSON.parse(parts[1] ?? "");
  } catch (_) {
    return null;
  }
  if (!isRecord(status) || !isRecord(prefs) || typeof status["BackendState"] !== "string") return null;
  // null: a tailnet with nobody else. Go leaves out only AutoExitNode, when it's off.
  if (status["Peer"] !== null && !isRecord(status["Peer"])) return null;
  if (typeof prefs["ExitNodeID"] !== "string" || typeof prefs["ExitNodeIP"] !== "string" || (prefs["AutoExitNode"] !== undefined && typeof prefs["AutoExitNode"] !== "string")) return null;
  const peers = status["Peer"] ?? {};
  // "auto:any" stands for a pick that isn't made yet (unresolvedExitNodeID in tailscaled).
  const id = prefs["ExitNodeID"];
  const unpicked = id.indexOf("auto:") === 0;
  const auto = unpicked || (prefs["AutoExitNode"] ?? "") !== "";
  const chosen = unpicked ? "" : id;
  const nodes: TsNode[] = [];
  for (const k of Object.keys(peers)) {
    const p = peers[k];
    if (!isRecord(p) || typeof p["ID"] !== "string" || p["ID"] === "" || typeof p["Online"] !== "boolean" || typeof p["ExitNodeOption"] !== "boolean") return null;
    if (!p["ExitNodeOption"] && p["ID"] !== chosen) continue;
    nodes.push({ id: opaqueId("x", [p["ID"]]), key: p["ID"], name: tsLabel(p), online: p["Online"] });
  }
  // the one in use left the tailnet, or it was set by an address nobody has.
  const by = chosen || prefs["ExitNodeIP"];
  if (by !== "" && !nodes.some((n) => n.key === by)) nodes.push({ id: opaqueId("x", [by]), key: by, name: "Missing device", online: false });
  nodes.sort((a, b) => (a.online !== b.online ? (a.online ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  const tailnet = isRecord(status["CurrentTailnet"]) ? status["CurrentTailnet"] : {};
  return {
    phase: tsPhases[status["BackendState"]] ?? "starting",
    tailnet: plainName(tailnet["Name"]),
    auto,
    exit: by === "" ? "" : opaqueId("x", [by]),
    nodes,
  };
}

/** a line of the event stream: whether what we show may have changed. null: not something tailscaled says. */
export function tsNews(line: string): boolean | null {
  let n: unknown;
  try {
    n = JSON.parse(line);
  } catch (_) {
    return null;
  }
  if (!isRecord(n)) return null;
  const told = (k: string): boolean => n[k] !== undefined && n[k] !== null;
  if (told("State") || told("Prefs") || told("SelfChange") || told("PeersChanged") || told("PeersRemoved")) return true;
  // most patches are a peer's addresses moving.
  const patches = n["PeerChangedPatch"];
  return Array.isArray(patches) && patches.some((p) => isRecord(p) && p["Online"] !== undefined && p["Online"] !== null);
}

// ---- the three curls.

/**
 * the bits of WatchIPNBus (tailscale ipn/backend.go): engine updates, which
 * come every 2 s and so prove the daemon is alive; the state first; peers'
 * changes as patches.
 */
const tsMask = 1 | 2 | (1 << 12) | (1 << 15);
/** without the engine's: then it only speaks when there's something to say. */
const tsCalmMask = tsMask & ~1;
/** so once a minute one read shows that it's still there. */
export const tsCalmMs = 60000;
/** no sign of life for this long, then this long for a read: it hangs. */
export const tsSilenceMs = 4500;
const tsReadSeconds = 2.5;
/** bytes; a big tailnet's status is some MB. the event stream starts over when it gets there, after hours. */
const tsMost = 8 * 1024 * 1024;
const tsCurl = (socket: string, seconds: number): string[] =>
  ["curl", "-q", "-s", "--noproxy", "*", "--unix-socket", socket, "--max-filesize", String(tsMost)].concat(seconds > 0 ? ["--max-time", String(seconds)] : []);
const tsUrl = "http://local-tailscaled.sock/localapi/v0/";

export const tsWatchCommand = (socket: string, calm = false): string[] => tsCurl(socket, 0).concat(["-N", "--fail", `${tsUrl}watch-ipn-bus?mask=${calm ? tsCalmMask : tsMask}`]);
export const tsReadCommand = (socket: string): string[] =>
  tsCurl(socket, tsReadSeconds).concat(["--fail", "--fail-early", "-w", tsMark, `${tsUrl}status`, `${tsUrl}prefs`]);
/** the edit comes on stdin: it can name a device, and anyone here can read an argv. */
export const tsWriteCommand = (socket: string): string[] =>
  tsCurl(socket, 5).concat(["-o", "/dev/null", "-w", "%{http_code}", "-X", "PATCH", "-d", "@-", `${tsUrl}prefs`]);

// ---- what a request does (watch.ts runs it).

/** the row for automatic choice: listed while that's on. */
const tsAuto = "auto";
/** `value`: what setExitNode takes. */
const tsUses = (s: { auto: boolean; exit: string }, value: unknown): boolean => (s.auto ? value === tsAuto : s.exit === value);

export function tsPlan(op: string, value: unknown, s: TsSnap): { body: string } | { fail: WatchFail } {
  if (s.phase === "login" || s.phase === "approval") return { fail: "credentials" };
  if (s.phase === "taken" || s.phase === "starting") return { fail: "driver" };
  if (op === "setConnected") return { body: (value ? s.phase === "on" : s.phase === "off") ? "" : JSON.stringify({ WantRunning: value, WantRunningSet: true }) };
  if (tsUses(s, value)) return { body: "" };
  const node = s.nodes.find((n) => n.id === value);
  if (value !== "" && !node) return { fail: "disappeared" };
  // through a device that's off, nothing gets out.
  if (s.phase !== "on" || (node && !node.online)) return { fail: "driver" };
  // not AutoExitNode: this ends automatic choice by itself, and saying so while
  // that has no pick yet makes tailscaled drop our node (adjustEditPrefsLocked).
  return { body: JSON.stringify({ ExitNodeID: node ? node.key : "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true }) };
}
/** it says what it is, and takes changes. */
const tsUsable = (s: { phase: Tailscale["phase"] }): boolean => s.phase === "on" || s.phase === "off" || s.phase === "connecting";
export function tsShows(op: string, value: unknown, s: TsSnap): boolean | { fail: WatchFail } {
  // signed out it has no exit node either, but that isn't what was asked.
  if (op === "setConnected" ? s.phase === (value ? "on" : "off") : tsUsable(s) && tsUses(s, value)) return true;
  return s.phase === "login" || s.phase === "approval" ? { fail: "credentials" } : false;
}

const tsRules: WatchRules<TsSnap> = { parse: tsParse, plan: tsPlan, shows: tsShows, traced: () => true, silenceMs: tsSilenceMs, calmMs: tsCalmMs };
export const tsInit: WatchState<TsSnap> = watchInit;
export const tsStep = (s: WatchState<TsSnap>, e: WatchEvent): WatchDo<TsSnap> => watchStep(tsRules, s, e);
/** curl's exit code, -1 if it didn't start or was killed. */
export const tsDown = (code: number): "" | WatchDown => (code === 0 ? "" : code === 7 ? "gone" : code === 28 ? "silent" : "odd");
/** what became of a change, for watch.ts: `text` is the http status it got. */
export const tsWrote = (code: number, text: string): number => (code === 0 ? Number(text) || 0 : code === 7 ? -1 : 0);

// ---- the vertical.

export type Tailscale = {
  live: boolean;
  phase: TsPhase | WatchDown | "unknown";
  tailnet: string;
  auto: boolean;
  exit: string;
  nodes: readonly TsNode[];
  at: number;
  done: string;
  /** `watchSo`. */
  so: string;
};
/** `setExitNode`: a row's id, "" for none, "auto" to leave it to tailscaled where it already is. */
export type TailscaleOps = { setConnected: boolean; setExitNode: string };

export function tsReadback(s: WatchState<TsSnap>): Tailscale {
  const snap = s.snap;
  return {
    live: s.live,
    phase: snap ? snap.phase : s.down === "" ? "unknown" : s.down,
    tailnet: snap ? snap.tailnet : "",
    auto: snap !== null && snap.auto,
    exit: snap ? snap.exit : "",
    nodes: snap ? snap.nodes : [],
    at: s.at,
    done: s.done,
    so: watchSo(tsRules, s),
  };
}

const tsWords: { readonly [K in Tailscale["phase"]]: string } = {
  on: "On", connecting: "Connecting", off: "Off", login: "Sign-in needed", approval: "Approval needed", taken: "Used by another account",
  starting: "Starting", gone: "Not running", silent: "Not answering", refused: "No access", odd: "Can't read its state", unknown: "…",
};
const tsExit = (s: Tailscale): TsNode | undefined => s.nodes.find((n) => n.id === s.exit);
function tsSummary(s: Tailscale): string {
  if (!s.live) return "…";
  if (s.phase !== "on") return tsWords[s.phase];
  const via = tsExit(s);
  if (!via) return s.auto ? "No exit node yet" : tsWords.on;
  return via.online ? `${s.auto ? "auto " : ""}via ${via.name}` : "Exit node offline";
}

const tsSettle = (s: Tailscale, id: string, is: boolean) => (s.done === id && is ? "applied" : "pending");
const tsSetConnected: Op<boolean, Tailscale> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  // not live: the provider looks before it writes.
  check: (_, s) => (s.live && !tsUsable(s) ? "unavailable" : undefined),
  settle: (on, s, r) => tsSettle(s, r.id, s.phase === (on ? "on" : "off")),
  timeoutMs: 20000,
};
const tsSetExitNode: Op<string, Tailscale> = {
  parse: (raw) => (typeof raw === "string" && /^(auto|x[0-9a-z]{1,7})?$/.test(raw) ? raw : undefined),
  check(id, s) {
    if (s.live && s.phase !== "on") return "unavailable";
    if (id === tsAuto) return s.live && !s.auto ? "stale" : undefined;
    const node = s.nodes.find((n) => n.id === id);
    if (id !== "" && !node) return "stale";
    return s.live && node && !node.online && !tsUses(s, id) ? "unavailable" : undefined;
  },
  settle: (id, s, r) => tsSettle(s, r.id, tsUsable(s) && tsUses(s, id)),
  timeoutMs: 10000,
};

const tsPower = (on: boolean): Call<TailscaleOps> => ({ op: "setConnected", input: on });
const tsOffAsks = { title: "Turn off Tailscale?", detail: "Remote access and file sync stop until it's back on.", action: "Turn off" };

function tsSections(s: Tailscale): Section<TailscaleOps>[] {
  if (!s.live) return [{ title: "", rows: [{ key: "state", kind: "status", label: "", detail: "Checking…" }] }];
  if (!tsUsable(s)) {
    const help = s.phase === "login" ? "Run tailscale up in a terminal" : s.phase === "approval" ? "An admin has to approve this device" : "";
    const rows: Row<TailscaleOps>[] = [{ key: "state", kind: "status", label: tsWords[s.phase], detail: "" }];
    if (help !== "") rows.push({ key: "help", kind: "status", label: "", detail: help });
    return [{ title: "", rows }];
  }
  const off = s.phase === "off";
  const out: Section<TailscaleOps>[] = [
    { title: "", rows: [off
      ? { key: "power", kind: "toggle", label: "Tailscale", checked: false, action: tsPower(true) }
      : { key: "power", kind: "toggle", label: "Tailscale", detail: s.phase === "connecting" ? "Connecting" : "", checked: true, action: tsPower(false), confirm: tsOffAsks }] },
    { title: "", rows: [{ key: "tailnet", kind: "status", label: "Tailnet", detail: s.tailnet || (off ? "Off" : "…") }] },
  ];
  if (s.phase === "on") {
    const via = tsExit(s);
    const first: Row<TailscaleOps>[] = [{ key: "none", kind: "choice", label: "None", checked: tsUses(s, ""), action: { op: "setExitNode", input: "" } }];
    if (s.auto) first.push({ key: tsAuto, kind: "choice", label: "Automatic", detail: via ? via.name : "None found yet", checked: true, action: { op: "setExitNode", input: tsAuto } });
    out.push({ title: "Exit node", rows: first.concat(s.nodes.map((n) => ({
      key: n.id, kind: "choice" as const, label: n.name, detail: n.online ? "Online" : "Offline", checked: tsUses(s, n.id), action: { op: "setExitNode" as const, input: n.id },
    }))) });
  }
  return out;
}

const tsInvoke = (op: keyof TailscaleOps, input: unknown): OpCall => ({ vertical: "tailscale", op, input });

export const tailscale = {
  id: "tailscale",
  title: "Tailscale",
  symbol: "network",
  keywords: ["tailscale", "vpn", "tailnet", "exit node", "remote"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setConnected: tsSetConnected, setExitNode: tsSetExitNode },
  adopt: (raw) => (isRecord(raw) ? { state: raw as Tailscale } : undefined),
  // not live: true when it was read, which `checked` says.
  publish: (s: Tailscale) => ({
    live: s.live, checked: s.at > 0 ? new Date(s.at).toISOString() : null, phase: s.phase, connected: s.live && tsUsable(s) ? s.phase === "on" : null,
    tailnet: s.tailnet, exitNodeAuto: s.auto, exitNode: s.exit, exitNodes: s.nodes.map((n) => ({ id: n.id, name: n.name, online: n.online })),
  }),
  face: (s: Tailscale): Face => ({ symbol: s.live && (s.phase === "off" || s.phase === "gone") ? "network.slash" : "network", summary: tsSummary(s), short: s.live && s.phase === "taken" ? "Other account" : s.live && s.phase === "odd" ? "Can't read it" : tsSummary(s) }),
  toggle: (s: Tailscale) => {
    if (!s.live || !tsUsable(s)) return null;
    if (s.phase === "off") return { on: false, change: tsPower };
    return { on: true, pending: s.phase === "connecting", change: tsPower, confirm: tsOffAsks };
  },
  explain(op: string, reason: string, s: Tailscale | undefined): string | undefined {
    if ((reason === "driver" || reason === "timeout") && s && s.so === op) return "";
    if (reason === "denied") return "no permission";
    if (reason === "credentials") return s && s.phase === "approval" ? "approval needed" : "sign-in needed";
    if (reason === "timeout") return op === "setConnected" ? "no connection yet" : "no answer · tap to retry";
    if ((reason === "unavailable" || reason === "driver") && s && !tsUsable(s) && s.phase !== "unknown") return tsWords[s.phase].toLowerCase();
    if ((reason === "unavailable" || reason === "driver") && op === "setExitNode") return s && s.phase !== "on" ? "tailscale is off" : "offline";
    return undefined;
  },
  choices: (s: Tailscale) => (s.live && s.phase === "on"
    ? [{ id: "", title: "none", current: tsUses(s, "") }]
      .concat(s.auto ? [{ id: tsAuto, title: `automatic · ${tsExit(s)?.name ?? "none found yet"}`, current: true }] : [], s.nodes.map((n) => ({ id: n.id, title: n.online ? n.name : `${n.name} · offline`, current: tsUses(s, n.id) })))
      .map((c) => ({ id: c.id, title: c.title, current: c.current, call: tsInvoke("setExitNode", c.id) }))
    : []),
  sections: tsSections,
  commands: [
    { id: "tailscale-on", kind: "run", title: "turn on tailscale", icon: "network", tags: ["system"], keywords: ["vpn", "tailnet", "connect"], steps: [tsInvoke("setConnected", true)] },
    { id: "tailscale-off", kind: "confirm", title: "turn off tailscale", icon: "network.slash", tags: ["system"], keywords: ["vpn", "tailnet", "disconnect"], confirm: "turn off tailscale · remote access and file sync stop", steps: [tsInvoke("setConnected", false)] },
    { id: "tailscale-exit-node", kind: "choose", title: "exit node", icon: "network", tags: ["system"], keywords: ["tailscale", "vpn", "route"], source: { provider: "vertical:tailscale" }, steps: [] },
  ],
} satisfies Vertical<Tailscale, TailscaleOps>;
