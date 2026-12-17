/**
 * the wi-fi vertical: parsers, checks, readback rules, face and sections.
 * NetworkModule.qml supplies readbacks (`WifiReadback`) from
 * Quickshell.Networking and runs the driver; this file never does I/O.
 */
import type { Call, Face, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

export type NetworkRow = { id: string; name: string; signal: number; security: string; known: boolean };
export type Wifi = {
  enabled: boolean;
  /** rfkill hard block or missing hardware: enabling is denied. */
  hardware: boolean;
  /** opaque id of the connected network, or null. */
  current: string | null;
  scanning: boolean;
  networks: readonly NetworkRow[];
  /** id → network name, for the driver and settle checks; never published. */
  connecting: string | null;
};

/** what the provider reads back: plain data, copied out of the network objects. */
export type WifiReadback = {
  backend: boolean;
  device: boolean;
  enabled: boolean;
  hardware: boolean;
  scanning: boolean;
  networks: readonly { name: string; signal: number; security: string; known: boolean; connected: boolean; connecting: boolean }[];
};

export type WifiOps = { setEnabled: boolean; connect: string; rescan: null };

/** FNV-1a: a stable, opaque handle for a network name. not an index, not the name. */
export function networkId(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `w${h.toString(36)}`;
}

const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null && !Array.isArray(raw);
const open = (security: string): boolean => security === "" || security === "Open" || security === "Owe";

export function adoptWifi(raw: unknown): { state: Wifi } | { unavailable: string } | undefined {
  if (!isObject(raw)) return undefined;
  const r = raw as WifiReadback;
  if (!r.backend) return { unavailable: "no NetworkManager" };
  if (!r.device) return { unavailable: "no wi-fi device" };
  const byName = new Map<string, NetworkRow & { connected: boolean; connecting: boolean }>();
  for (const n of r.networks ?? []) {
    if (typeof n.name !== "string" || n.name.length === 0) continue; // hidden networks have no name to show
    const prev = byName.get(n.name);
    const signal = Math.round(Math.max(0, Math.min(1, Number(n.signal) || 0)) * 100);
    if (prev && prev.signal >= signal && !n.connected) continue;
    byName.set(n.name, {
      id: networkId(n.name),
      name: n.name,
      signal,
      security: String(n.security ?? ""),
      known: !!n.known,
      connected: !!n.connected,
      connecting: !!n.connecting,
    });
  }
  const all = [...byName.values()];
  const current = r.enabled ? (all.find((n) => n.connected)?.id ?? null) : null;
  const connecting = r.enabled ? (all.find((n) => n.connecting)?.id ?? null) : null;
  // current first, then by signal.
  all.sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.signal - a.signal || a.name.localeCompare(b.name));
  const networks = r.enabled ? all.map(({ id, name, signal, security, known }) => ({ id, name, signal, security, known })) : [];
  return { state: { enabled: !!r.enabled, hardware: !!r.hardware, current, scanning: !!r.scanning && !!r.enabled, networks, connecting } };
}

const setEnabled: Op<boolean, Wifi> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  check: (next, s): StartError | undefined => (next && !s.hardware ? "denied" : undefined),
  settle: (next, s): Settle => (s.enabled === next ? "applied" : "pending"),
  timeoutMs: 8000,
};

const idPattern = /^w[0-9a-z]{1,7}$/;
const connect: Op<string, Wifi> = {
  parse: (raw) => (typeof raw === "string" && idPattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => {
    if (!s.enabled) return "unavailable";
    const row = s.networks.find((n) => n.id === id);
    if (!row) return "stale";
    // no secrets travel through here: an unknown secured network needs credentials elsewhere.
    if (!row.known && !open(row.security)) return "denied";
    return undefined;
  },
  // the driver gets the network name, resolved from the opaque id at submission.
  target: (id, s) => s.networks.find((n) => n.id === id)?.name,
  settle: (id, s): Settle => {
    if (s.current === id) return "applied";
    if (!s.enabled || !s.networks.some((n) => n.id === id)) return { failed: "disappeared" };
    return "pending";
  },
  timeoutMs: 30000,
};

const rescan: Op<null, Wifi> = {
  parse: (raw) => (raw === null || raw === undefined || raw === "" ? null : undefined),
  check: (_, s): StartError | undefined => (s.enabled ? undefined : "unavailable"),
  settle: (_, s): Settle => (s.scanning ? "applied" : s.enabled ? "pending" : { failed: "disappeared" }),
  timeoutMs: 5000,
};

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
  ops: { setEnabled, connect, rescan },
  adopt: adoptWifi,
  publish: (s: Wifi) => ({ enabled: s.enabled, current: s.current, scanning: s.scanning, networks: s.networks }),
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
