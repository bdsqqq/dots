/**
 * the display vertical: backlight brightness, by hand or following the light
 * sensor (ambient.ts), 3–100% (below 3 the panel goes
 * dark on the handheld). DisplayProvider.qml reads BrightnessModule's public
 * `brightness` and runs `brightnessctl set <n>%` with a parsed integer.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { AmbientReadback } from "./ambient.ts";
import type { OpCall } from "../launcher/results.ts";
import type { Call, Face, Op, RangeControl, Row, Section, Settle, Vertical } from "./vertical.ts";

export type DisplayReadback = { backend: boolean; percent: number | null; auto?: AmbientReadback | null; writing?: string };
/** `auto` null: no light sensor. `writing`: the request whose level is being written and hasn't been read back; "" for none. */
export type Display = { percent: number; auto: AmbientReadback | null; writing: string };
export type DisplayOps = { setBrightness: number; setAuto: boolean };

export const minBrightness = 3;

export function adoptDisplay(raw: unknown): { state: Display } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as DisplayReadback;
  if (!r.backend) return { unavailable: "no backlight" };
  if (typeof r.percent !== "number" || !Number.isFinite(r.percent)) return undefined;
  return { state: { percent: clampPercent(r.percent, minBrightness), auto: r.auto ?? null, writing: r.writing ?? "" } };
}

const setBrightness: Op<number, Display> = {
  parse: (raw) => (typeof raw === "number" && Number.isFinite(raw) && raw >= minBrightness && raw <= 100 ? Math.round(raw) : undefined),
  // auto may be on its way past this very level: then it still has to hear of it.
  noop: (p, s) => s.percent === p && !(s.auto !== null && (s.auto.on || s.auto.busy)),
  // turning auto on can take a while, and a level chosen meanwhile is one it keeps.
  apart: true,
  // the latest drag wins over one not read back yet.
  replaces: () => true,
  // brightnessctl rounds through raw steps: ±1 is the same setting.
  settle: (p, s, r): Settle => (s.writing !== r.id && Math.abs(s.percent - p) <= 1 ? "applied" : "pending"),
  timeoutMs: 5000,
};

/** off by a failure but saved as on isn't off yet: off still has to reach the file. */
const autoIs = (on: boolean, a: AmbientReadback | null): boolean => (a === null ? !on : a.on === on && !a.busy && (on || !a.saved));
const setAuto: Op<boolean, Display> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  check: (_on, s) => (s.auto === null ? "unavailable" : undefined),
  noop: (on, s) => autoIs(on, s.auto),
  settle: (on, s): Settle => (autoIs(on, s.auto) ? "applied" : "pending"),
  // sensors.ts gives up well before.
  timeoutMs: 25000,
};

/** the line beside the switch: why it's off, or not doing anything. */
export function autoNote(a: AmbientReadback): string {
  return a.note !== "" ? a.note : a.busy ? "Turning on" : a.paused ? "Paused: built-in display off" : "";
}
const displayInvoke = (on: boolean): OpCall => ({ vertical: "display", op: "setAuto", input: on });
const displayCall = (p: number): Call<DisplayOps> => ({ op: "setBrightness", input: clampPercent(p, minBrightness) });
const displayRange = (s: Display): RangeControl<DisplayOps> => ({ percent: s.percent, min: minBrightness, max: 100, change: displayCall });

export const display = {
  id: "display",
  title: "Display",
  keywords: ["display", "brightness", "screen", "backlight", "auto-brightness"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setBrightness, setAuto },
  adopt: adoptDisplay,
  publish: (s: Display) => ({ percent: s.percent, min: minBrightness, max: 100, auto: s.auto }),
  face: (s: Display): Face => ({ symbol: s.percent < 50 ? "sun.min.fill" : "sun.max.fill", value: s.percent / 100, summary: `${s.percent}%` }),
  range: displayRange,
  explain: (op, reason, s) => (op === "setAuto" && reason === "driver" && s !== undefined && s.auto !== null && s.auto.note !== "" ? s.auto.note : undefined),
  sections: (s: Display): readonly Section<DisplayOps>[] => {
    const rows: Row<DisplayOps>[] = [{ key: "brightness", kind: "range", label: "Brightness", detail: `${s.percent}%`, control: displayRange(s) }];
    if (s.auto !== null) rows.push({ key: "auto", kind: "toggle", label: "Auto-brightness", checked: s.auto.on, detail: autoNote(s.auto), action: { op: "setAuto", input: !s.auto.on } });
    return [{ title: "Brightness", rows }];
  },
  commands: [
    { id: "auto-brightness-on", kind: "run", title: "turn on auto-brightness", icon: "sun.max.fill", tags: ["display"], keywords: ["ambient light", "backlight"], steps: [displayInvoke(true)] },
    { id: "auto-brightness-off", kind: "run", title: "turn off auto-brightness", icon: "sun.min.fill", tags: ["display"], keywords: ["ambient light", "backlight"], steps: [displayInvoke(false)] },
  ],
} satisfies Vertical<Display, DisplayOps>;
