/**
 * Tailscale: on or off, the exit node, the tailnet's name.
 *
 * what shows is always tailscaled's own status and prefs, read together
 * (`tsParse`). its event stream only says when to read again, and by falling
 * silent, that the daemon hangs. `tsStep` decides all of it; TailscaleProvider.qml
 * runs the three curls it asks for. nothing runs unless a view or a request needs it.
 *
 * a change is the pref edit `tailscale up`, `down` and `set --exit-node` make,
 * sent to the same socket: the cli's `up` starts a login when there is none,
 * then waits for it.
 */
import { isRecord, opaqueId, plainName } from "./ids.ts";
import type { Call, Face, Op, Row, Section, Vertical } from "./vertical.ts";

// ---- what one read says.

/** `key`: tailscale's id for the device, for the driver only. */
export type TsNode = { id: string; key: string; name: string; online: boolean };
export type TsPhase = "on" | "connecting" | "off" | "login" | "approval" | "taken" | "starting";
export type TsSnap = { phase: TsPhase; tailnet: string; exit: string; nodes: readonly TsNode[] };

/** between the two answers of one read; JSON can't hold it. */
export const tsMark = "\n===\n";
const tsPhases: { readonly [backend: string]: TsPhase } = {
  Running: "on", Starting: "connecting", Stopped: "off", NeedsLogin: "login", NeedsMachineAuth: "approval", InUseOtherUser: "taken",
};

const tsString = (v: unknown): string => (typeof v === "string" ? v : "");
/** "box.example.ts.net." → "box": unique in the tailnet, which HostName isn't. */
const tsLabel = (p: Record<string, unknown>): string => plainName(tsString(p["DNSName"]).split(".")[0] || p["HostName"]) || "Unnamed device";

/** status, `tsMark`, prefs. null: not something tailscaled says. */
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
  const peers = isRecord(status["Peer"]) ? status["Peer"] : {};
  const chosen = tsString(prefs["ExitNodeID"]);
  const nodes: TsNode[] = [];
  for (const k of Object.keys(peers)) {
    const p = peers[k];
    if (!isRecord(p) || typeof p["ID"] !== "string" || p["ID"] === "") continue;
    if (p["ExitNodeOption"] !== true && p["ID"] !== chosen) continue;
    nodes.push({ id: opaqueId("x", [p["ID"]]), key: p["ID"], name: tsLabel(p), online: p["Online"] === true });
  }
  // the one in use left the tailnet, or it was set by an address nobody has.
  const by = chosen || tsString(prefs["ExitNodeIP"]);
  if (by !== "" && !nodes.some((n) => n.key === by)) nodes.push({ id: opaqueId("x", [by]), key: by, name: "Missing device", online: false });
  nodes.sort((a, b) => (a.online !== b.online ? (a.online ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  const tailnet = isRecord(status["CurrentTailnet"]) ? status["CurrentTailnet"] : {};
  return {
    phase: tsPhases[status["BackendState"]] ?? "starting",
    tailnet: plainName(tailnet["Name"]),
    exit: by === "" ? "" : opaqueId("x", [by]),
    nodes,
  };
}

/** a line of the event stream: whether what we show may have changed. */
export function tsNews(line: string): boolean {
  let n: unknown;
  try {
    n = JSON.parse(line);
  } catch (_) {
    return false;
  }
  if (!isRecord(n)) return false;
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
/** no sign of life for this long, then this long for a read: it hangs. */
export const tsSilenceMs = 4500;
const tsReadSeconds = 2.5;
const tsCurl = (socket: string, seconds: number): string[] =>
  ["curl", "-q", "-s", "--noproxy", "*", "--unix-socket", socket].concat(seconds > 0 ? ["--max-time", String(seconds)] : []);
const tsUrl = "http://local-tailscaled.sock/localapi/v0/";

export const tsWatchCommand = (socket: string): string[] => tsCurl(socket, 0).concat(["-N", "--fail", `${tsUrl}watch-ipn-bus?mask=${tsMask}`]);
export const tsReadCommand = (socket: string): string[] =>
  tsCurl(socket, tsReadSeconds).concat(["--fail", "--fail-early", "-w", tsMark, `${tsUrl}status`, `${tsUrl}prefs`]);
export const tsWriteCommand = (socket: string, body: string): string[] =>
  tsCurl(socket, 5).concat(["-o", "/dev/null", "-w", "%{http_code}", "-X", "PATCH", "-d", body, `${tsUrl}prefs`]);

// ---- the machine.

export type TsJob = {
  request: string;
  op: "setConnected" | "setExitNode";
  value: boolean | string;
  /** look at the state first, change it, then look again. */
  step: "look" | "write" | "confirm";
  /** the first read begun late enough to count. */
  from: number;
};
export type TsState = {
  held: boolean;
  /** `snap` or `down` was read while we listened: it's true now. */
  live: boolean;
  snap: TsSnap | null;
  /** "gone": nobody at the socket. "silent": it doesn't answer. "odd": it answers something else. */
  down: "" | "gone" | "silent" | "odd";
  at: number;
  /** the stream that should run, 0 for none; every start gets a number. */
  stream: number;
  streams: number;
  /** when its last line came, by the wall clock. */
  heard: number;
  tries: number;
  wait: "" | "silence" | "retry";
  /** the read that's out, 0 for none; `again`: another right after it. */
  ask: number;
  asks: number;
  again: boolean;
  job: TsJob | null;
  /** the request whose outcome the last read shows. */
  done: string;
};
export type TsEvent =
  | { kind: "hold"; on: boolean }
  /** someone reads without holding. */
  | { kind: "peek" }
  | { kind: "request"; request: string; op: TsJob["op"]; value: boolean | string }
  /** it no longer waits: applied, failed or out of time. */
  | { kind: "settled"; request: string }
  | { kind: "line"; stream: number; news: boolean; at: number }
  | { kind: "ended"; stream: number }
  /** `code`: curl's, -1 if it didn't start or was killed. */
  | { kind: "reply"; ask: number; code: number; text: string; at: number }
  /** `status`: http's, 0 without one. */
  | { kind: "wrote"; request: string; status: number }
  | { kind: "timer" };
export type TsDo = {
  state: TsState;
  /** start this read; 0 for none. */
  read: number;
  /** send this pref edit. */
  write: { request: string; body: string } | null;
  failed: { request: string; reason: "denied" | "credentials" | "disappeared" | "driver" } | null;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
};

export const tsInit: TsState = {
  held: false, live: false, snap: null, down: "", at: 0, stream: 0, streams: 0, heard: 0, tries: 0,
  wait: "", ask: 0, asks: 0, again: false, job: null, done: "",
};

/** a stream that dropped is tried again after 1, 2, 4, then every 5 s, while someone looks. */
export const tsRetryMs = (tries: number): number => Math.min(5000, 1000 * Math.pow(2, tries));
/** our clock jumped this far between two lines: we slept. */
const tsSleptMs = 10000;

/** what a request does to a daemon in this state: a body to send, "" if it's so already, or why not. */
export function tsPlan(op: TsJob["op"], value: boolean | string, s: TsSnap): { body: string } | { fail: "credentials" | "disappeared" | "driver" } {
  if (s.phase === "login" || s.phase === "approval") return { fail: "credentials" };
  if (s.phase === "taken" || s.phase === "starting") return { fail: "driver" };
  if (op === "setConnected") return { body: (value ? s.phase === "on" : s.phase === "off") ? "" : JSON.stringify({ WantRunning: value, WantRunningSet: true }) };
  if (s.exit === value) return { body: "" };
  const node = s.nodes.find((n) => n.id === value);
  if (value !== "" && !node) return { fail: "disappeared" };
  // through a device that's off, nothing gets out.
  if (s.phase !== "on" || (node && !node.online)) return { fail: "driver" };
  return { body: JSON.stringify({ ExitNodeID: node ? node.key : "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true, AutoExitNode: "", AutoExitNodeSet: true }) };
}

export function tsStep(before: TsState, e: TsEvent): TsDo {
  // a heartbeat changes nothing but the clock.
  const s: TsState = Object.assign({}, before);
  const out: TsDo = { state: s, read: 0, write: null, failed: null, timer: -1 };
  const wait = (what: TsState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  /** a read begun from now on; its number. */
  const read = (): number => {
    if (s.ask !== 0) { s.again = true; return s.asks + 1; }
    s.ask = s.asks = s.asks + 1;
    return (out.read = s.ask);
  };
  const listen = (): void => {
    s.stream = s.streams = s.streams + 1;
    s.heard = 0;
    wait("silence", tsSilenceMs);
  };
  const retry = (): void => {
    s.stream = 0;
    wait("retry", tsRetryMs(s.tries));
    s.tries += 1;
  };
  const wanted = (): boolean => s.held || s.job !== null;
  const start = (): void => {
    if (s.stream !== 0 || s.wait === "retry") return;
    s.live = false; s.tries = 0;
    listen();
  };
  const rest = (): void => {
    if (wanted()) return;
    s.stream = 0; s.live = false; s.again = false;
    wait("", 0);
  };
  const fail = (reason: NonNullable<TsDo["failed"]>["reason"]): void => {
    if (s.job) out.failed = { request: s.job.request, reason };
    s.job = null;
    rest();
  };

  if (e.kind === "hold") {
    if (e.on === s.held) return out;
    s.held = e.on;
    if (e.on) { start(); read(); }
    else rest();
  } else if (e.kind === "peek") {
    if (!s.live && s.ask === 0) read();
  } else if (e.kind === "request") {
    start();
    s.job = { request: e.request, op: e.op, value: e.value, step: "look", from: read() };
  } else if (e.kind === "settled") {
    if (s.job && s.job.request === e.request) { s.job = null; rest(); }
  } else if (e.kind === "line") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    // the second line on: one that greets and hangs up still counts as a failed try.
    if (s.heard !== 0) s.tries = 0;
    if (e.news || (s.heard !== 0 && e.at - s.heard > tsSleptMs)) read();
    s.heard = e.at;
    wait("silence", tsSilenceMs);
  } else if (e.kind === "ended") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    retry();
    read();
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "retry" && wanted()) { listen(); read(); }
    // silent: a read tells hanging from having nothing to say. not armed again
    // until the next line, or a daemon that says nothing would be polled.
    else if (was === "silence") read();
  } else if (e.kind === "wrote") {
    if (!s.job || s.job.request !== e.request || s.job.step !== "write") return out;
    if (e.status === 200) s.job = Object.assign({}, s.job, { step: "confirm", from: read() });
    else { read(); fail(e.status === 403 ? "denied" : "driver"); }
  } else if (e.kind === "reply") {
    if (e.ask !== s.ask || s.ask === 0) return out;
    s.ask = 0;
    const snap = e.code === 0 ? tsParse(e.text) : null;
    s.snap = snap;
    s.down = snap ? "" : e.code === 7 ? "gone" : e.code === 28 ? "silent" : "odd";
    s.at = e.at;
    s.live = wanted();
    if (!snap && s.stream !== 0) retry();
    if (s.job && e.ask >= s.job.from) {
      if (s.job.step === "look") {
        const plan = snap ? tsPlan(s.job.op, s.job.value, snap) : ({ fail: "driver" } as const);
        if ("fail" in plan) fail(plan.fail);
        else if (plan.body === "") { s.done = s.job.request; s.job = Object.assign({}, s.job, { step: "confirm" }); }
        else { s.job = Object.assign({}, s.job, { step: "write" }); out.write = { request: s.job.request, body: plan.body }; }
      } else if (s.job.step === "confirm") s.done = s.job.request;
    }
    if (s.again) { s.again = false; read(); }
  }
  return out;
}

// ---- the vertical.

export type Tailscale = {
  live: boolean;
  phase: TsPhase | "gone" | "silent" | "odd" | "unknown";
  tailnet: string;
  exit: string;
  nodes: readonly TsNode[];
  at: number;
  done: string;
};
/** `setExitNode`: a row's id, "" for none. */
export type TailscaleOps = { setConnected: boolean; setExitNode: string };

export function tsReadback(s: TsState): Tailscale {
  const snap = s.snap;
  return {
    live: s.live,
    phase: snap ? snap.phase : s.down === "" ? "unknown" : s.down,
    tailnet: snap ? snap.tailnet : "",
    exit: snap ? snap.exit : "",
    nodes: snap ? snap.nodes : [],
    at: s.at,
    done: s.done,
  };
}

const tsWords: { readonly [K in Tailscale["phase"]]: string } = {
  on: "On", connecting: "Connecting", off: "Off", login: "Sign-in needed", approval: "Approval needed", taken: "Used by another account",
  starting: "Starting", gone: "Not running", silent: "Not answering", odd: "Can't read its state", unknown: "…",
};
const tsExit = (s: Tailscale): TsNode | undefined => s.nodes.find((n) => n.id === s.exit);
function tsSummary(s: Tailscale): string {
  if (!s.live) return "…";
  const via = s.phase === "on" ? tsExit(s) : undefined;
  return via ? (via.online ? `via ${via.name}` : "Exit node offline") : tsWords[s.phase];
}
const tsUsable = (s: Tailscale): boolean => s.phase === "on" || s.phase === "off" || s.phase === "connecting";

const tsSettle = (s: Tailscale, id: string, is: boolean) =>
  s.done !== id ? "pending" : is ? "applied" : s.live && (s.phase === "login" || s.phase === "approval") ? ({ failed: "credentials" } as const) : "pending";
const tsSetConnected: Op<boolean, Tailscale> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  // not live: the provider looks before it writes.
  check: (_, s) => (s.live && !tsUsable(s) ? "unavailable" : undefined),
  settle: (on, s, r) => tsSettle(s, r.id, s.phase === (on ? "on" : "off")),
  timeoutMs: 20000,
};
const tsSetExitNode: Op<string, Tailscale> = {
  parse: (raw) => (typeof raw === "string" && /^(x[0-9a-z]{1,7})?$/.test(raw) ? raw : undefined),
  check(id, s) {
    if (s.live && s.phase !== "on") return "unavailable";
    const node = s.nodes.find((n) => n.id === id);
    if (id !== "" && !node) return "stale";
    return s.live && node && !node.online && s.exit !== id ? "unavailable" : undefined;
  },
  settle: (id, s, r) => tsSettle(s, r.id, s.exit === id),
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
    const none: Row<TailscaleOps> = { key: "none", kind: "choice", label: "None", checked: s.exit === "", action: { op: "setExitNode", input: "" } };
    out.push({ title: "Exit node", rows: [none].concat(s.nodes.map((n) => ({
      key: n.id, kind: "choice" as const, label: n.name, detail: n.online ? "Online" : "Offline", checked: n.id === s.exit, action: { op: "setExitNode" as const, input: n.id },
    }))) });
  }
  return out;
}

const tsInvoke = (op: string, input: string): readonly string[] => ["qs", "ipc", "call", "controls", "invoke", "tailscale", op, input];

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
    tailnet: s.tailnet, exitNode: s.exit, exitNodes: s.nodes.map((n) => ({ id: n.id, name: n.name, online: n.online })),
  }),
  face: (s: Tailscale): Face => ({ symbol: s.live && (s.phase === "off" || s.phase === "gone") ? "network.slash" : "network", summary: tsSummary(s) }),
  toggle: (s: Tailscale) => {
    if (!s.live || !tsUsable(s)) return null;
    if (s.phase === "off") return { on: false, change: tsPower };
    return { on: true, pending: s.phase === "connecting", change: tsPower, confirm: tsOffAsks };
  },
  explain(op: string, reason: string, s: Tailscale | undefined): string | undefined {
    if (reason === "denied") return "no permission";
    if (reason === "credentials") return s && s.phase === "approval" ? "approval needed" : "sign-in needed";
    if (reason === "timeout") return op === "setConnected" ? "no connection yet" : "no answer · tap to retry";
    if ((reason === "unavailable" || reason === "driver") && s && !tsUsable(s) && s.phase !== "unknown") return tsWords[s.phase].toLowerCase();
    if ((reason === "unavailable" || reason === "driver") && op === "setExitNode") return s && s.phase !== "on" ? "tailscale is off" : "offline";
    return undefined;
  },
  choices: (s: Tailscale) => (s.live && s.phase === "on"
    ? [{ id: "", title: "none", current: s.exit === "" }].concat(s.nodes.map((n) => ({ id: n.id, title: n.online ? n.name : `${n.name} · offline`, current: n.id === s.exit })))
    : []),
  sections: tsSections,
  commands: [
    { id: "tailscale-on", kind: "run", title: "turn on tailscale", icon: "network", tags: ["system"], keywords: ["vpn", "tailnet", "connect"], steps: [tsInvoke("setConnected", "true")] },
    { id: "tailscale-off", kind: "confirm", title: "turn off tailscale", icon: "network.slash", tags: ["system"], keywords: ["vpn", "tailnet", "disconnect"], confirm: "turn off tailscale · remote access and file sync stop", steps: [tsInvoke("setConnected", "false")] },
    { id: "tailscale-exit-node", kind: "choose", title: "exit node", icon: "network", tags: ["system"], keywords: ["tailscale", "vpn", "route"], source: { provider: "vertical:tailscale" }, steps: [tsInvoke("setExitNode", '"{id}"')] },
  ],
} satisfies Vertical<Tailscale, TailscaleOps>;
