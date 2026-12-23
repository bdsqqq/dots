/**
 * auto-brightness: the built-in's backlight follows the light sensor.
 * `ambientStep` decides every write DisplayProvider.qml makes, the slider's
 * too, so there is one writer and one order.
 *
 * goal = curve(lux) + offset. the slider doesn't pause it: where it's let go
 * is the goal for the light there is, and the difference becomes the offset.
 * a level somebody else set (keys) counts the same.
 *
 * nothing hunts: light that moves the goal by less than `ambientBand` is
 * ignored; more has to stay on one side for a while, and then counts only as
 * far as it always went (`edge`). the way there is small steps.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { SensorStatus } from "./sensors.ts";

/** [lux, percent], both rising. */
export type AmbientCurve = readonly (readonly [number, number])[];
/** until ../controlcenter/ambient.json is read, and if it never can be. */
export const ambientCurve: AmbientCurve = [[0, 8], [10, 20], [50, 32], [200, 46], [1000, 68], [5000, 90], [15000, 100]];
const ambientFloor = 3;
export const ambientBand = 4;
/** how long more light, or less, has to last: a hand's shadow is short. */
export const ambientBrighterMs = 1000;
export const ambientDarkerMs = 3000;
export const ambientStepMs = 100;
const ambientConfirms = 15;

/** the curve in ambient.json's text, or null if it isn't one. */
export function ambientParse(text: string): AmbientCurve | null {
  let raw: unknown = null;
  try { raw = JSON.parse(text); } catch (_) { return null; }
  if (!isRecord(raw) || !Array.isArray(raw["points"]) || raw["points"].length < 2) return null;
  const out: [number, number][] = [];
  for (const p of raw["points"] as unknown[]) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const lux: unknown = p[0], percent: unknown = p[1];
    if (typeof lux !== "number" || typeof percent !== "number" || !(lux >= 0 && lux < 1e6) || !(percent >= ambientFloor && percent <= 100)) return null;
    const last = out[out.length - 1];
    if (last && (lux <= last[0] || percent < last[1])) return null;
    out.push([lux, percent]);
  }
  return out;
}
/** eyes, and so the curve between two points, go by the light's magnitude. */
export function ambientAt(curve: AmbientCurve, lux: number): number {
  const x = (l: number): number => Math.log(l + 1);
  let a = curve[0]!;
  if (lux <= a[0]) return a[1];
  for (const b of curve) {
    if (lux < b[0]) return a[1] + ((b[1] - a[1]) * (x(lux) - x(a[0]))) / (x(b[0]) - x(a[0]));
    a = b;
  }
  return a[1];
}

export type AmbientState = {
  readonly wanted: boolean;
  readonly status: SensorStatus;
  readonly curve: AmbientCurve;
  readonly lux: number | null;
  readonly offset: number;
  /** the last level read back; null: none. */
  readonly level: number | null;
  /** where it is, or is going. null: to be worked out from the next light. */
  readonly goal: number | null;
  /** the light asks for another goal: which way, and the least it asked for since. */
  readonly drift: { readonly up: boolean; readonly edge: number } | null;
  /** on the way: where it started, the last step written, and whether a reading came since. */
  readonly ramp: { readonly from: number; readonly at: number; readonly moved: boolean } | null;
  /** a level chosen by hand: not read back yet; or chosen before there was light to compare. */
  readonly hand: number | null;
  readonly chosen: number | null;
  /** "write": the writer runs, no timer. "step", "confirm": after a step, after the last. "hand": after the slider's. */
  readonly wait: "" | "drift" | "write" | "step" | "confirm" | "hand";
  readonly tries: number;
  /** the built-in is off: nothing is written for the light. */
  readonly paused: boolean;
  readonly request: string;
  readonly note: string;
  readonly told: boolean;
};
export type AmbientEvent =
  | { kind: "restore"; saved: unknown }
  | { kind: "enable"; request: string; on: boolean }
  | { kind: "sensor"; status: SensorStatus; note: string; lux: number | null }
  | { kind: "level"; percent: number | null }
  /** the slider, or whoever else calls setBrightness. */
  | { kind: "hand"; percent: number }
  | { kind: "wrote"; hand: boolean; ok: boolean }
  | { kind: "curve"; curve: AmbientCurve }
  | { kind: "paused"; paused: boolean }
  | { kind: "timer" };
export type AmbientDo = {
  state: AmbientState;
  /** a level to write; after the one being written, if one is. */
  write: number | null;
  timer: number;
  save: { auto?: boolean; offset?: number } | null;
  failed: string;
};
export const ambientInit: AmbientState = {
  wanted: false, status: "off", curve: ambientCurve, lux: null, offset: 0, level: null, goal: null, drift: null, ramp: null,
  hand: null, chosen: null, wait: "", tries: 0, paused: false, request: "", note: "", told: false,
};

const ambientNear = (a: number, b: number): boolean => Math.abs(a - b) <= 1;

export function ambientStep(before: AmbientState, e: AmbientEvent): AmbientDo {
  const s: { -readonly [K in keyof AmbientState]: AmbientState[K] } = Object.assign({}, before);
  const out: AmbientDo = { state: s, write: null, timer: -1, save: null, failed: "" };
  const wait = (what: AmbientState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const rest = (): void => { s.drift = null; s.ramp = null; s.tries = 0; if (s.wait !== "") wait("", 0); };
  const stop = (note: string): void => {
    s.wanted = false; s.status = "off"; s.lux = null; s.goal = null; s.hand = null; s.chosen = null;
    rest();
    s.note = note; s.told = s.request !== "" && note !== "";
    if (note !== "") out.failed = s.request;
    s.request = "";
  };
  /** this level is right for this light. */
  const rebase = (percent: number): void => {
    rest();
    s.goal = percent;
    if (s.lux === null) { s.chosen = percent; return; }
    s.chosen = null;
    const offset = Math.round(percent - ambientAt(s.curve, s.lux));
    if (offset !== s.offset) { s.offset = offset; out.save = Object.assign({}, out.save, { offset }); }
  };
  const step = (): void => {
    const goal = s.goal!, ramp = s.ramp!;
    if (ramp.at === goal) { wait("confirm", ambientStepMs); return; }
    // the same change shows more in the dark.
    const most = Math.min(ramp.at, goal) < 20 ? 1 : 2;
    const at = goal > ramp.at ? Math.min(goal, ramp.at + most) : Math.max(goal, ramp.at - most);
    s.ramp = { from: ramp.from, at, moved: ramp.moved };
    out.write = at;
    wait("write", 0);
  };
  const go = (goal: number): void => {
    s.goal = goal; s.drift = null; s.tries = 0;
    if (ambientNear(goal, s.level!)) { if (s.wait !== "") wait("", 0); return; }
    s.ramp = { from: s.level!, at: s.level!, moved: false };
    step();
  };
  /** what the light asks for now. never mid-way, nor against a level still being set by hand. */
  const look = (): void => {
    if (!s.wanted || s.paused || s.lux === null || s.level === null || s.ramp !== null || s.hand !== null) return;
    if (s.chosen !== null) { rebase(s.chosen); return; }
    const goal = clampPercent(ambientAt(s.curve, s.lux) + s.offset, ambientFloor);
    if (s.goal === null) { go(goal); return; }
    if (Math.abs(goal - s.goal) < ambientBand) { if (s.drift !== null) rest(); return; }
    const up = goal > s.goal;
    if (s.drift === null || s.drift.up !== up) {
      s.drift = { up, edge: goal };
      wait("drift", up ? ambientBrighterMs : ambientDarkerMs);
    } else s.drift = { up, edge: up ? Math.min(s.drift.edge, goal) : Math.max(s.drift.edge, goal) };
  };

  if (e.kind === "restore") {
    const saved = isRecord(e.saved) ? e.saved : {};
    const offset = saved["offset"];
    s.wanted = saved["auto"] === true;
    s.offset = typeof offset === "number" && Number.isFinite(offset) ? Math.max(-100, Math.min(100, Math.round(offset))) : 0;
  } else if (e.kind === "enable") {
    out.save = { auto: e.on };
    if (e.on) { s.wanted = true; s.request = e.request; s.note = ""; s.told = false; }
    else { s.request = ""; stop(""); }
  } else if (e.kind === "sensor") {
    if (!s.wanted) return out;
    if (e.status === "failed") { stop(e.note); return out; }
    s.status = e.status;
    if (e.lux !== null) { s.lux = e.lux; s.request = ""; }
    if (e.status === "live") look();
    // what the light was doing when the sensor went says nothing now.
    else if (s.drift !== null) rest();
  } else if (e.kind === "level") {
    s.level = e.percent;
    if (!s.wanted || s.paused || e.percent === null) return out;
    if (s.hand !== null) {
      if (!ambientNear(e.percent, s.hand)) return out;
      s.hand = null;
      if (s.wait === "hand") wait("", 0);
    } else if (s.ramp !== null) {
      const lo = Math.min(s.ramp.from, s.ramp.at) - 1, hi = Math.max(s.ramp.from, s.ramp.at) + 1;
      if (e.percent < lo || e.percent > hi) rebase(e.percent);
      else s.ramp = { from: s.ramp.from, at: s.ramp.at, moved: true };
    } else if (s.goal !== null && !ambientNear(e.percent, s.goal)) rebase(e.percent);
    look();
  } else if (e.kind === "hand") {
    out.write = e.percent;
    if (s.wanted) { rebase(e.percent); s.hand = e.percent; }
  } else if (e.kind === "wrote") {
    if (e.hand) {
      if (s.hand === null) return out;
      if (e.ok) wait("hand", 1000);
      else { s.hand = null; if (s.level !== null) rebase(s.level); }
    } else if (s.wait === "write") {
      if (e.ok) wait("step", ambientStepMs);
      else stop("Couldn't set the brightness");
    }
  } else if (e.kind === "curve") {
    s.curve = e.curve;
    if (s.goal !== null && s.ramp === null) look();
  } else if (e.kind === "paused") {
    if (s.paused === e.paused) return out;
    s.paused = e.paused;
    rest();
    s.goal = null;
    look();
  } else {
    const was = s.wait;
    s.wait = "";
    if (was === "drift" && s.drift !== null) go(s.drift.edge);
    else if (was === "step") step();
    else if (was === "confirm") {
      if (s.level !== null && ambientNear(s.level, s.goal!)) { s.ramp = null; s.tries = 0; look(); }
      else if (s.tries < ambientConfirms) { s.tries += 1; wait("confirm", ambientStepMs); }
      // it moves, but not to where we put it: someone else put it there.
      else if (s.ramp!.moved && s.level !== null) { rebase(s.level); look(); }
      else stop("The brightness didn't change");
    } else if (was === "hand") {
      // its reading never came: what there is counts.
      s.hand = null;
      if (s.level !== null) rebase(s.level);
      look();
    }
  }
  return out;
}

/** auto-brightness as the display vertical shows it; null: no light sensor, so no switch. */
export type AmbientReadback = { on: boolean; busy: boolean; paused: boolean; note: string; told: boolean; offset: number };
export function ambientReadback(s: AmbientState, missing: string): AmbientReadback | null {
  if (missing !== "" && !s.wanted && s.note === "") return null;
  const on = s.wanted && s.status === "live" && s.lux !== null;
  return { on, busy: s.wanted && !on, paused: on && s.paused, note: s.note, told: s.told, offset: s.offset };
}
