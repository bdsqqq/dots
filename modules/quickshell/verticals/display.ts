/**
 * the display vertical: backlight brightness, 3–100% (below 3 the panel goes
 * dark on the handheld). DisplayProvider.qml reads BrightnessModule's public
 * `brightness` and runs `brightnessctl set <n>%` with a parsed integer.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { Call, Face, Op, RangeControl, Section, Settle, Vertical } from "./vertical.ts";

export type DisplayReadback = { backend: boolean; percent: number | null };
export type Display = { percent: number };
export type DisplayOps = { setBrightness: number };

export const minBrightness = 3;

export function adoptDisplay(raw: unknown): { state: Display } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as DisplayReadback;
  if (!r.backend) return { unavailable: "no backlight" };
  if (typeof r.percent !== "number" || !Number.isFinite(r.percent)) return undefined;
  return { state: { percent: clampPercent(r.percent, minBrightness) } };
}

const setBrightness: Op<number, Display> = {
  parse: (raw) => (typeof raw === "number" && Number.isFinite(raw) && raw >= minBrightness && raw <= 100 ? Math.round(raw) : undefined),
  noop: (p, s) => s.percent === p,
  // brightnessctl rounds through raw steps: ±1 is the same setting.
  settle: (p, s): Settle => (Math.abs(s.percent - p) <= 1 ? "applied" : "pending"),
  timeoutMs: 5000,
};

const displayCall = (p: number): Call<DisplayOps> => ({ op: "setBrightness", input: clampPercent(p, minBrightness) });
const displayRange = (s: Display): RangeControl<DisplayOps> => ({ percent: s.percent, min: minBrightness, max: 100, change: displayCall });

export const display = {
  id: "display",
  title: "Display",
  keywords: ["display", "brightness", "screen", "backlight"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setBrightness },
  adopt: adoptDisplay,
  publish: (s: Display) => ({ percent: s.percent, min: minBrightness, max: 100 }),
  face: (s: Display): Face => ({ symbol: s.percent < 50 ? "sun.min.fill" : "sun.max.fill", value: s.percent / 100, summary: `${s.percent}%` }),
  range: displayRange,
  sections: (s: Display): readonly Section<DisplayOps>[] => [
    { title: "Brightness", rows: [{ key: "brightness", kind: "range", label: "Brightness", detail: `${s.percent}%`, control: displayRange(s) }] },
  ],
} satisfies Vertical<Display, DisplayOps>;
