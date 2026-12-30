/**
 * the bluetooth vertical. the provider (BluetoothProvider.qml) copies
 * BluetoothModule's public state into a `BluetoothReadback` and calls its
 * actions; this file never does I/O. addresses stay in state for the driver
 * and never leave through `publish`.
 */
import { handlePattern, isRecord, opaqueId } from "./ids.ts";
import type { Call, Face, Op, Section, Settle, StartError, Vertical } from "./vertical.ts";

export type BluetoothReadback = {
  backend: boolean;
  powered: boolean;
  scanning: boolean;
  devices: readonly { address: string; name: string; connected: boolean; battery?: number | null }[];
};
export type Device = { id: string; name: string; connected: boolean; battery: number | null; address: string };
export type Bluetooth = { enabled: boolean; scanning: boolean; devices: readonly Device[] };
export type BluetoothOps = { setEnabled: boolean; setScanning: boolean; setConnected: { id: string; connected: boolean } };

export const deviceId = (address: string): string => opaqueId("b", [address.toUpperCase()]);
const btIdPattern = handlePattern("b");
const addressShaped = /^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i;

/** a name worth showing: bluez falls back to the address as the alias, which must not leave through publish. */
export function deviceName(name: unknown, address: string): string {
  const n = typeof name === "string" ? name.trim() : "";
  if (n === "" || addressShaped.test(n) || n.toUpperCase() === address.toUpperCase() || n.replace(/-/g, ":").toUpperCase() === address.toUpperCase()) return "Bluetooth device";
  return n;
}

export function adoptBluetooth(raw: unknown): { state: Bluetooth } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as BluetoothReadback;
  if (!r.backend) return { unavailable: "no bluetooth adapter" };
  const devices: Device[] = [];
  const seen: { [id: string]: true } = {};
  for (const d of Array.isArray(r.devices) ? r.devices : []) {
    if (!isRecord(d) || typeof d.address !== "string" || d.address === "") continue;
    const id = deviceId(d.address);
    if (seen[id]) continue;
    seen[id] = true;
    const b = Number(d.battery);
    const battery = d.battery === null || d.battery === undefined || !Number.isFinite(b) ? null : Math.max(0, Math.min(100, Math.round(b)));
    devices.push({ id, name: deviceName(d.name, d.address), connected: !!r.powered && !!d.connected, battery, address: d.address });
  }
  devices.sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
  return { state: { enabled: !!r.powered, scanning: !!r.powered && !!r.scanning, devices } };
}

const btSetEnabled: Op<boolean, Bluetooth> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (next, s) => s.enabled === next,
  settle: (next, s): Settle => (s.enabled === next ? "applied" : "pending"),
  // the switch doesn't wait for a device or a scan.
  replaces: (_, pending) => pending.op !== "setEnabled",
  timeoutMs: 8000,
};

const btSetScanning: Op<boolean, Bluetooth> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  check: (_, s): StartError | undefined => (s.enabled ? undefined : "unavailable"),
  noop: (next, s) => s.scanning === next,
  settle: (next, s): Settle => {
    if (!s.enabled) return next ? { failed: "disappeared" } : "applied";
    return s.scanning === next ? "applied" : "pending";
  },
  timeoutMs: 8000,
};

const btSetConnected: Op<{ id: string; connected: boolean }, Bluetooth> = {
  parse: (raw) =>
    isRecord(raw) && typeof raw["id"] === "string" && btIdPattern.test(raw["id"]) && typeof raw["connected"] === "boolean"
      ? { id: raw["id"], connected: raw["connected"] }
      : undefined,
  check: (input, s): StartError | undefined => {
    if (!s.enabled) return "unavailable";
    return s.devices.some((d) => d.id === input.id) ? undefined : "stale";
  },
  // the driver gets the address resolved at submission, nothing typed by a caller.
  target: (input, s) => {
    const d = s.devices.find((x) => x.id === input.id);
    return d ? { address: d.address, connected: input.connected } : undefined;
  },
  noop: (input, s) => s.devices.some((d) => d.id === input.id && d.connected === input.connected),
  settle: (input, s): Settle => {
    if (!s.enabled) return { failed: "disappeared" };
    const d = s.devices.find((x) => x.id === input.id);
    if (!d) return { failed: "disappeared" };
    return d.connected === input.connected ? "applied" : "pending";
  },
  timeoutMs: 20000,
};

const btCall = <K extends keyof BluetoothOps>(op: K, input: BluetoothOps[K]): Call<BluetoothOps> => ({ op, input }) as Call<BluetoothOps>;

function btSummary(s: Bluetooth): string {
  if (!s.enabled) return "off";
  const c = s.devices.filter((d) => d.connected);
  if (c.length === 1) return c[0]!.name;
  if (c.length > 1) return `${c.length} devices`;
  return s.scanning ? "scanning" : "on";
}

export const bluetooth = {
  id: "bluetooth",
  title: "Bluetooth",
  keywords: ["bluetooth", "bt", "headphones", "pair", "devices"],
  supports: ["disc", "pill", "member", "card"],
  symbol: "bluetooth.slash",
  ops: { setEnabled: btSetEnabled, setScanning: btSetScanning, setConnected: btSetConnected },
  adopt: adoptBluetooth,
  publish: (s: Bluetooth) => ({
    enabled: s.enabled,
    scanning: s.scanning,
    devices: s.devices.map(({ id, name, connected, battery }) => ({ id, name, connected, battery })),
  }),
  face: (s: Bluetooth): Face => ({ symbol: s.enabled ? "bluetooth" : "bluetooth.slash", summary: btSummary(s) }),
  toggle: (s: Bluetooth) => ({ on: s.enabled, change: (next: boolean) => btCall("setEnabled", next) }),
  sections(s: Bluetooth, view: "detail" | "settings"): readonly Section<BluetoothOps>[] {
    const power: Section<BluetoothOps> = { title: "Bluetooth", rows: [{ key: "power", kind: "choice", label: "Bluetooth", checked: s.enabled, action: btCall("setEnabled", !s.enabled) }] };
    if (!s.enabled) return [power];
    const rows = s.devices.map((d) => {
      const parts = [d.connected ? "connected" : view === "settings" ? "paired" : ""];
      if (d.battery !== null) parts.push(`${d.battery}%`);
      const detail = parts.filter((p) => p !== "").join(" · ");
      const row = { key: d.id, kind: "choice" as const, label: d.name, checked: d.connected, action: btCall("setConnected", { id: d.id, connected: !d.connected }) };
      return detail ? Object.assign(row, { detail }) : row;
    });
    return [
      power,
      { title: "Devices", rows },
      { title: "", rows: [{ key: "scan", kind: "button", label: s.scanning ? "Stop scanning" : "Scan for devices", action: btCall("setScanning", !s.scanning) }] },
    ];
  },
} satisfies Vertical<Bluetooth, BluetoothOps>;
