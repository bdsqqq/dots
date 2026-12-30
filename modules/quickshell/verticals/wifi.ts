/**
 * the wi-fi vertical: parsers, checks, readback rules, face and sections.
 * NetworkModule.qml supplies readbacks (`WifiReadback`) from
 * Quickshell.Networking and runs the driver; this file never does I/O.
 */
import type { Call, Face, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

/**
 * `id` names one network identity: SSID + security + saved profiles. a
 * network that changes under the same name (open → saved WPA) gets a new id,
 * so an old handle is stale instead of silently retargeting.
 */
export type NetworkRow = { id: string; name: string; signal: number; security: string; known: boolean; profiles: readonly string[] };
/**
 * what the driver gets for a connect: the exact network it must still find.
 * `before` lists every saved profile uuid visible at submission: joining an
 * unknown open network saves a new profile (a new id), and only a profile
 * outside `before` can be that one.
 */
export type NetworkTarget = { name: string; security: string; profiles: readonly string[]; before: readonly string[] };
export type Wifi = {
  enabled: boolean;
  /** rfkill hard block or missing hardware: enabling is denied. */
  hardware: boolean;
  /** opaque id of the connected network, or null. */
  current: string | null;
  scanning: boolean;
  networks: readonly NetworkRow[];
  /** id of the network being connected, if any. */
  connecting: string | null;
  /** request id → NetworkManager's WirelessEnabled, read back after that request's Set succeeded. never published. */
  radio: Readonly<Record<string, RadioRead>>;
  /**
   * request id → NetworkManager's LastScan on the wireless device (ms,
   * CLOCK_BOOTTIME; -1 never) read just before that request's RequestScan,
   * and the latest read since. never published.
   */
  scans: Readonly<Record<string, { before: number; latest: number }>>;
};

/** what the provider reads back: plain data, copied out of the network objects. */
export type WifiReadback = {
  backend: boolean;
  device: boolean;
  enabled: boolean;
  hardware: boolean;
  scanning: boolean;
  networks: readonly { name: string; signal: number; security: string; known: boolean; profiles?: readonly string[]; connected: boolean; connecting: boolean }[];
  /** request id → WirelessEnabled as read after that request's own D-Bus Set completed; `final` once the grace is over. */
  radio?: Readonly<Record<string, { value: boolean; final: boolean }>>;
  scans?: Readonly<Record<string, { before: number; latest: number }>>;
};

export type WifiOps = { setEnabled: boolean; connect: string; rescan: null };

/** FNV-1a over SSID, security and saved profile uuids: a stable, opaque handle. not an index, not the name. */
export function networkId(name: string, security = "", profiles: readonly string[] = []): string {
  const key = [name, security, ...[...profiles].sort()].join("\u0000");
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `w${h.toString(36)}`;
}

const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null && !Array.isArray(raw);
const open = (security: string): boolean => security === "" || security === "Open" || security === "Owe";

/** an unknown secured network: connect is denied until credentials exist (entered elsewhere). */
export function needsCredentials(n: { known: boolean; security: string }): boolean {
  return !n.known && !open(n.security);
}

export function adoptWifi(raw: unknown): { state: Wifi } | { unavailable: string } | undefined {
  if (!isObject(raw)) return undefined;
  const r = raw as WifiReadback;
  if (!r.backend) return { unavailable: "no NetworkManager" };
  if (!r.device) return { unavailable: "no wi-fi device" };
  const byId = new Map<string, NetworkRow & { connected: boolean; connecting: boolean }>();
  for (const n of r.networks ?? []) {
    if (typeof n.name !== "string" || n.name.length === 0) continue; // hidden networks have no name to show
    const security = String(n.security ?? "");
    const known = !!n.known;
    const profiles = known && Array.isArray(n.profiles) ? n.profiles.filter((p): p is string => typeof p === "string").sort() : [];
    const id = networkId(n.name, security, profiles);
    const prev = byId.get(id);
    const signal = Math.round(Math.max(0, Math.min(1, Number(n.signal) || 0)) * 100);
    if (prev && prev.signal >= signal && !n.connected) continue;
    byId.set(id, { id, name: n.name, signal, security, known, profiles, connected: !!n.connected, connecting: !!n.connecting });
  }
  const all = [...byId.values()];
  const current = r.enabled ? (all.find((n) => n.connected)?.id ?? null) : null;
  const connecting = r.enabled ? (all.find((n) => n.connecting)?.id ?? null) : null;
  // current first, then by signal.
  all.sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.signal - a.signal || a.name.localeCompare(b.name));
  const networks = r.enabled ? all.map(({ id, name, signal, security, known, profiles }) => ({ id, name, signal, security, known, profiles })) : [];
  const radio: Record<string, RadioRead> = {};
  if (isObject(r.radio))
    for (const [k, v] of Object.entries(r.radio)) if (isObject(v) && typeof v["value"] === "boolean") radio[k] = { value: v["value"], final: v["final"] === true };
  const scans: Record<string, { before: number; latest: number }> = {};
  if (isObject(r.scans))
    for (const [k, v] of Object.entries(r.scans))
      if (isObject(v) && Number.isFinite(v["before"]) && Number.isFinite(v["latest"])) scans[k] = { before: Number(v["before"]), latest: Number(v["latest"]) };
  return { state: { enabled: !!r.enabled, hardware: !!r.hardware, current, scanning: !!r.scanning && !!r.enabled, networks, connecting, radio, scans } };
}

/**
 * the provider writes NetworkManager's WirelessEnabled itself (a D-Bus Set,
 * not Quickshell's optimistic setter) and, once that call succeeds, reads the
 * property back under the request's id, again and again for `radioGraceMs`.
 * NM's getter folds in rfkill state that udev reports after the Set returns,
 * so an early mismatch isn't a refusal: only a readback still mismatched once
 * the provider marks it `final` is. a write error fails through the driver.
 */
export const radioGraceMs = 3000;
export type RadioRead = { value: boolean; final: boolean };
const setEnabled: Op<boolean, Wifi> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  check: (next, s): StartError | undefined => (next && !s.hardware ? "denied" : undefined),
  noop: (next, s) => s.enabled === next,
  settle: (next, s, r): Settle => {
    const read = s.radio[r.id];
    if (read === undefined) return "pending";
    if (read.value === next) return "applied";
    return read.final ? { failed: "denied" } : "pending";
  },
  // the switch doesn't wait for a join or a scan.
  replaces: (_, pending) => pending.op !== "setEnabled",
  timeoutMs: 8000,
};

/**
 * a driver error's text → why it failed. NetworkManager refuses unprivileged
 * callers with org.freedesktop.NetworkManager.PermissionDenied ("Not
 * authorized to perform this operation"); the bus itself with AccessDenied.
 * busctl prints the message, sometimes the name: match both.
 */
export function driverReason(text: string): "denied" | "driver" {
  return /PermissionDenied|AccessDenied|Not authorized|not allowed|Permission denied|Access denied|polkit|InteractiveAuthorizationRequired|Interactive authentication required/i.test(String(text ?? "")) ? "denied" : "driver";
}

/**
 * the row ids a pending connect may now live under: its own id; for an
 * unknown network (no profiles at submission), also a row with the same SSID
 * and security whose saved profiles are all new since then, i.e. the profile
 * the join itself created. a different security, or a profile that existed
 * before, is someone else's network.
 */
export function joinedAs(id: string, s: Wifi, t: NetworkTarget | undefined): string[] {
  const out = s.networks.some((n) => n.id === id) ? [id] : [];
  if (!t || t.profiles.length > 0) return out;
  const before = new Set(t.before);
  for (const n of s.networks)
    if (n.id !== id && n.name === t.name && n.security === t.security && n.known && n.profiles.length > 0 && n.profiles.every((p) => !before.has(p))) out.push(n.id);
  return out;
}

const idPattern = /^w[0-9a-z]{1,7}$/;
const connect: Op<string, Wifi> = {
  parse: (raw) => (typeof raw === "string" && idPattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => {
    if (!s.enabled) return "unavailable";
    const row = s.networks.find((n) => n.id === id);
    if (!row) return "stale";
    // no secrets travel through here: an unknown secured network needs credentials elsewhere.
    // views show "denied" on such a row as "needs a password".
    if (needsCredentials(row)) return "denied";
    return undefined;
  },
  // the driver gets the exact identity, resolved from the opaque id at submission;
  // it connects only a network that still matches all of it.
  target: (id, s): NetworkTarget | undefined => {
    const n = s.networks.find((x) => x.id === id);
    if (!n) return undefined;
    // no flatMap/flat: Qt 6.12's QML engine lacks them (this runs from Logic.js).
    const seen: { [uuid: string]: true } = {};
    for (const x of s.networks) for (const p of x.profiles) seen[p] = true;
    return { name: n.name, security: n.security, profiles: n.profiles, before: Object.keys(seen).sort() };
  },
  noop: (id, s) => s.current === id,
  settle: (id, s, r): Settle => {
    if (!s.enabled) return { failed: "disappeared" };
    if (s.current === id) return "applied";
    const at = joinedAs(id, s, r.target as NetworkTarget | undefined);
    if (s.current !== null && at.includes(s.current)) return "applied";
    return at.length > 0 ? "pending" : { failed: "disappeared" };
  },
  timeoutMs: 30000,
};

/**
 * a rescan applies when NetworkManager reports a scan that finished after the
 * request: the device's LastScan newer than it was just before the provider's
 * RequestScan. a rate-limited request still applies if a scan lands in time
 * (the results are as fresh); otherwise it times out. holding the scanner, so
 * unknown networks show, is separate: the provider does that for list views.
 */
const rescan: Op<null, Wifi> = {
  parse: (raw) => (raw === null ? null : undefined),
  check: (_, s): StartError | undefined => (s.enabled ? undefined : "unavailable"),
  settle: (_, s, r): Settle => {
    if (!s.enabled) return { failed: "disappeared" };
    const scan = s.scans[r.id];
    return scan && scan.latest > scan.before ? "applied" : "pending";
  },
  timeoutMs: 20000,
};

/**
 * the provider's busctl runs print lines tagged with the request id they were
 * started for: `<id> read|final true|false` (radio), `<id> before|latest <ms>`
 * (rescan), `<id> error <text>`. a line whose id isn't the active run's is an
 * expired run's (timed out, superseded) and is dropped, so a late exit can't
 * settle or fail a retry.
 */
export type DriverLine =
  | { request: string; radio: RadioRead }
  | { request: string; scan: "before" | "latest"; at: number }
  | { request: string; failed: "denied" | "driver" };
export function driverLine(line: string, active: string): DriverLine | null {
  const m = /^(\S+) (read|final|before|latest|error)(?: (.*))?$/.exec(String(line ?? "").trim());
  if (!m || !active || m[1] !== active) return null;
  const [, request, kind, rest = ""] = m as unknown as [string, string, string, string | undefined];
  if (kind === "error") return { request, failed: driverReason(rest) };
  if (kind === "read" || kind === "final") {
    if (rest !== "true" && rest !== "false") return { request, failed: "driver" };
    return { request, radio: { value: rest === "true", final: kind === "final" } };
  }
  if (!/^-?\d+$/.test(rest)) return { request, failed: "driver" };
  return { request, scan: kind as "before" | "latest", at: Number(rest) };
}

/**
 * discovery holds: key → expiry (ms). a view refreshes its hold while it
 * lists networks; a rescan holds for `rescanHoldMs` after it settles, so a
 * following `controls read wifi` lists unknown networks without a view open.
 */
export const holdMs = 120000;
export const rescanHoldMs = 30000;
export function prune(holds: Readonly<Record<string, number>>, now: number): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [k, until] of Object.entries(holds)) if (until > now) next[k] = until;
  return next;
}

/**
 * what a view says about a refused or failed request, by op: the same reason
 * means different things to a radio and to a join. `hardware` is false while
 * rfkill hard-blocks the radio. `null` op covers both.
 */
export function wifiMessage(op: string, reason: string, hardware = true): string {
  if (op === "setEnabled") {
    if (reason === "denied") return hardware ? "not allowed" : "blocked (hardware switch)";
    if (reason === "timeout") return "didn't switch · timed out";
    if (reason === "busy") return "busy";
    if (reason === "unavailable" || reason === "invalid") return "unavailable";
    return "didn't switch";
  }
  if (op === "connect") {
    if (reason === "denied" || reason === "credentials") return "needs a password";
    if (reason === "stale") return "gone · refreshing";
    if (reason === "disappeared") return "out of range";
    if (reason === "timeout") return "timed out · tap to retry";
    if (reason === "busy") return "busy";
    if (reason === "unavailable" || reason === "invalid") return "unavailable";
    return "couldn't join · tap to retry";
  }
  if (op === "rescan") return reason === "timeout" ? "scan timed out" : "couldn't scan";
  return reason;
}

const call = <K extends keyof WifiOps>(op: K, input: WifiOps[K]): Call<WifiOps> => ({ op, input }) as Call<WifiOps>;

function summary(s: Wifi): string {
  if (!s.enabled) return "off";
  const current = s.networks.find((n) => n.id === s.current);
  if (current) return current.name;
  if (s.connecting) return "connecting…";
  return "not connected";
}

export const wifi = {
  id: "wifi",
  title: "Wi-Fi",
  keywords: ["wifi", "wi-fi", "wireless", "network", "wlan", "ssid"],
  supports: ["disc", "pill", "member", "card"],
  symbol: "wifi.slash",
  ops: { setEnabled, connect, rescan },
  adopt: adoptWifi,
  publish: (s: Wifi) => ({
    enabled: s.enabled,
    current: s.current,
    scanning: s.scanning,
    networks: s.networks.map(({ id, name, signal, security, known }) => ({ id, name, signal, security, known })),
  }),
  face(s: Wifi): Face {
    const face: Face = { symbol: s.enabled ? "wifi" : "wifi.slash", summary: summary(s) };
    if (s.enabled && s.current) face.value = (s.networks.find((n) => n.id === s.current)?.signal ?? 0) / 100;
    return face;
  },
  toggle: (s: Wifi) => ({ on: s.enabled, change: (next: boolean) => call("setEnabled", next) }),
  sections(s: Wifi, view: "detail" | "settings"): readonly Section<WifiOps>[] {
    const power: Section<WifiOps> = { title: "Wi-Fi", rows: [{ key: "power", kind: "choice", label: "Wi-Fi", checked: s.enabled, action: call("setEnabled", !s.enabled) }] };
    if (!s.enabled) return [power];
    const row = (n: NetworkRow): Row<WifiOps> => {
      const r: Row<WifiOps> = { key: n.id, kind: "choice", label: n.name, checked: n.id === s.current, action: call("connect", n.id) };
      if (view === "settings") r.detail = `${n.signal}% · ${n.security || "open"}`;
      return r;
    };
    if (view === "detail") return [power, { title: "Networks", rows: s.networks.map(row) }];
    return [
      power,
      { title: "Known networks", rows: s.networks.filter((n) => n.known).map(row) },
      { title: "Other networks", rows: s.networks.filter((n) => !n.known).map(row) },
    ];
  },
} satisfies Vertical<Wifi, WifiOps>;
