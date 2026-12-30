/**
 * the battery vertical: level, charging, measured draw and the power mode.
 * BatteryProvider.qml reads BatteryModule's public state and calls its
 * `setProfile`; this file never does I/O. a mode the readback calls
 * "custom" (something else set the knobs) is shown as no mode checked.
 * the power button's light (powerlight.ts) is a section of its detail.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Section, Settle, StartError, Vertical } from "./vertical.ts";
import { isLightPolicy, lightPolicies, lightProblem, lightSettled, type LightPolicy, type PowerLight } from "./powerlight.ts";
import type { SymbolName } from "../symbols/names.ts";

export const profiles = ["power-saver", "balanced", "performance"] as const;
export type Profile = (typeof profiles)[number];
export type BatteryReadback = { backend: boolean; percent: number; status: string; watts: number; profile: string; modeRead?: string; light?: PowerLight | null };
/** `modeRead`: the setMode request after whose write `profile` was read. */
export type Battery = { percent: number; charging: boolean; full: boolean; status: string; watts: number; profile: Profile | null; modeRead: string; light: PowerLight | null };
export type BatteryOps = { setMode: Profile; setPowerLight: LightPolicy };

const profileLabels: Record<Profile, string> = { "power-saver": "Low Power", balanced: "Balanced", performance: "Performance" };
const profileSymbols: Record<Profile, SymbolName> = { "power-saver": "leaf.fill", balanced: "gauge.with.dots.needle.50percent", performance: "bolt.fill" };
export const isProfile = (raw: unknown): raw is Profile => typeof raw === "string" && (profiles as readonly string[]).indexOf(raw) >= 0;

export function adoptBattery(raw: unknown): { state: Battery } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as BatteryReadback;
  if (!r.backend) return { unavailable: "no battery" };
  const status = String(r.status ?? "unknown").toLowerCase();
  // the module starts at "unknown" before its first read: nothing to show yet.
  if (status === "unknown" && !(Number(r.percent) > 0)) return undefined;
  const watts = Number(r.watts);
  return {
    state: {
      percent: Math.max(0, Math.min(100, Math.round(Number(r.percent) || 0))),
      charging: status === "charging",
      full: status === "full",
      status,
      watts: Number.isFinite(watts) && watts > 0 ? Math.round(watts * 10) / 10 : 0,
      profile: isProfile(r.profile) ? r.profile : null,
      modeRead: typeof r.modeRead === "string" ? r.modeRead : "",
      light: r.light ?? null,
    },
  };
}

// no noop: the mode is read only as a card opens, and others set it too. set
// again it changes nothing, and the reading after it is this request's own.
const setMode: Op<Profile, Battery> = {
  parse: (raw) => (isProfile(raw) ? raw : undefined),
  settle: (p, s, r): Settle => (s.modeRead !== r.id ? "pending" : s.profile === p ? "applied" : { failed: "driver" }),
  timeoutMs: 15000,
};

const setPowerLight: Op<LightPolicy, Battery> = {
  parse: (raw) => (isLightPolicy(raw) ? raw : undefined),
  check: (_p, s) => (s.light && s.light.present ? undefined : "unavailable"),
  noop: (p, s) => s.light !== null && lightSettled(s.light, p),
  settle: (p, s): Settle => (s.light && lightSettled(s.light, p) ? "applied" : "pending"),
  // the light takes the latest choice; a power mode in flight is another matter.
  replaces: (_p, pending) => pending.op === "setPowerLight",
  timeoutMs: 20000,
};

const lightLabels: Record<LightPolicy, string> = { follow: "Follow Screen", on: "Always On", off: "Always Off" };

function lightSections(l: PowerLight | null): Section<BatteryOps>[] {
  if (!l) return [];
  const problem = lightProblem(l);
  const rows: Section<BatteryOps>["rows"][number][] = problem === "" ? [] : [{ key: "light", kind: "status", label: problem }];
  if (l.present) for (const p of lightPolicies) rows.push({ key: `light-${p}`, kind: "choice", label: lightLabels[p], checked: l.policy === p, action: { op: "setPowerLight", input: p } });
  return [{ title: "Power Button Light", rows }];
}

export function batterySymbol(s: Battery): SymbolName {
  return s.charging ? "battery.100percent.bolt" : batteryLevelSymbol(s);
}
/** the level alone: the bolt's battery is always full. */
export function batteryLevelSymbol(s: Battery): SymbolName {
  if (s.percent >= 88) return "battery.100percent";
  if (s.percent >= 63) return "battery.75percent";
  if (s.percent >= 38) return "battery.50percent";
  if (s.percent >= 13) return "battery.25percent";
  return "battery.0percent";
}

const batteryCall = (p: Profile): Call<BatteryOps> => ({ op: "setMode", input: p });

function batteryStatusText(s: Battery): string {
  const parts = [s.charging ? "charging" : s.full ? "full" : s.status === "discharging" ? "on battery" : s.status];
  if (s.watts > 0) parts.push(`${s.watts.toFixed(1)} W`);
  return parts.join(" · ");
}

export const battery = {
  id: "battery",
  title: "Battery",
  keywords: ["battery", "power", "mode", "profile", "performance", "low power", "charging"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setMode, setPowerLight },
  adopt: adoptBattery,
  publish: (s: Battery) => ({ percent: s.percent, charging: s.charging, status: s.status, watts: s.watts, mode: s.profile, modes: profiles.slice(), powerLight: s.light }),
  face: (s: Battery): Face => ({ symbol: batterySymbol(s), value: s.percent / 100, summary: s.profile ? profileLabels[s.profile] : `${s.percent}%` }),
  sections: (s: Battery): readonly Section<BatteryOps>[] => [
    { title: "Battery", rows: [{ key: "level", kind: "status", label: `${s.percent}%`, detail: batteryStatusText(s) }] },
    { title: "Power Mode", rows: profiles.map((p) => ({ key: p, kind: "choice" as const, label: profileLabels[p], checked: s.profile === p, action: batteryCall(p) })) },
    ...lightSections(s.light),
  ],
} satisfies Vertical<Battery, BatteryOps>;

/** views: the symbol of a mode row (sections carry no symbols). */
export function modeSymbol(p: string): SymbolName | "" {
  return isProfile(p) ? profileSymbols[p] : "";
}
