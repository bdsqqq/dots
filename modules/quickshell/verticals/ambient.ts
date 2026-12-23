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
 * far as it always went (`edge`). the way there is small steps, and ends early
 * where the light no longer asks for more, or at once when the sensor goes.
 *
 * every write is read back before the next. a level that is neither what was
 * just written nor what was there before is somebody else's; one that stays
 * what it was is a write that didn't take.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { SensorStatus } from "./sensors.ts";

/** [lux, percent], both rising. */
export type AmbientCurve = readonly (readonly [number, number])[];
/** until ../controlcenter/ambient.json is read, and if it never can be. */
export const ambientCurve: AmbientCurve = [[0, 8], [10, 20], [50, 32], [200, 46], [1000, 68], [5000, 90], [15000, 100]];
const ambientFloor = 3;
export const ambientBand = 4;
/** how long more light, or less, has to last: a flash is short, and so is a hand's shadow. the sensor speaks about once a second. */
export const ambientBrighterMs = 2000;
export const ambientDarkerMs = 3000;
export const ambientStepMs = 100;
/** writes in a row that change nothing. */
const ambientTries = 5;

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
  /** on the way: the last step written, and the level before it. */
  readonly ramp: { readonly from: number; readonly at: number } | null;
  /** a level chosen by hand: being written; or chosen while there was no light to compare. */
  readonly hand: number | null;
  readonly chosen: number | null;
  /** a step still being written though its ramp is over. */
  readonly stray: number | null;
  /** a level somebody set while a step was being written, which may land on top of it. */
  readonly over: number | null;
  /** "write": the writer runs, no timer. "step": between two steps. */
  readonly wait: "" | "drift" | "write" | "step";
  readonly tries: number;
  /** the built-in is off: nothing is written for the light. */
  readonly paused: boolean;
  readonly request: string;
  readonly note: string;
  readonly told: boolean;
  /** saved as on: a failure turns it off without that. */
  readonly saved: boolean;
};
export type AmbientEvent =
  | { kind: "restore"; saved: unknown }
  | { kind: "enable"; request: string; on: boolean }
  | { kind: "sensor"; status: SensorStatus; note: string; lux: number | null }
  | { kind: "level"; percent: number | null }
  /** the slider, or whoever else calls setBrightness. */
  | { kind: "hand"; percent: number }
  /** a write is over. ok: `level` was read after it; else it's the last one read. */
  | { kind: "wrote"; hand: boolean; percent: number; ok: boolean; level: number | null }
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
  hand: null, chosen: null, stray: null, over: null, wait: "", tries: 0, paused: false, request: "", note: "", told: false, saved: false,
};

const ambientNear = (a: number, b: number): boolean => Math.abs(a - b) <= 1;

export function ambientStep(before: AmbientState, e: AmbientEvent): AmbientDo {
  const s: { -readonly [K in keyof AmbientState]: AmbientState[K] } = Object.assign({}, before);
  const out: AmbientDo = { state: s, write: null, timer: -1, save: null, failed: "" };
  const wait = (what: AmbientState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const save = (what: { auto?: boolean; offset?: number }): void => { out.save = Object.assign({}, out.save, what); };
  const rest = (): void => {
    if (s.wait === "write") s.stray = s.ramp!.at;
    s.drift = null; s.ramp = null; s.over = null; s.tries = 0;
    if (s.wait !== "") wait("", 0);
  };
  const stop = (note: string): void => {
    s.wanted = false; s.status = "off"; s.lux = null; s.goal = null; s.chosen = null;
    rest();
    s.note = note; s.told = s.request !== "" && note !== "";
    if (note !== "") out.failed = s.request;
    s.request = "";
  };
  /** this level is right for this light. */
  const rebase = (percent: number): void => {
    rest();
    s.goal = percent;
    if (s.lux === null || s.status !== "live") { s.chosen = percent; return; }
    s.chosen = null;
    const offset = Math.round(percent - ambientAt(s.curve, s.lux));
    if (offset !== s.offset) { s.offset = offset; save({ offset }); }
  };
  const put = (at: number): void => {
    s.ramp = { from: s.level ?? at, at };
    out.write = at;
    wait("write", 0);
  };
  const step = (): void => {
    const goal = s.goal!, at = s.ramp!.at;
    // the last one didn't take: once more.
    if (s.level !== null && !ambientNear(s.level, at)) { put(at); return; }
    if (at === goal) { rest(); return; }
    // the same change shows more in the dark.
    const most = Math.min(at, goal) < 20 ? 1 : 2;
    put(goal > at ? Math.min(goal, at + most) : Math.max(goal, at - most));
  };
  const go = (goal: number): void => {
    rest();
    s.goal = goal;
    if (s.level === null || ambientNear(goal, s.level)) return;
    s.ramp = { from: s.level, at: s.level };
    step();
  };
  /** what the light asks for now. never against a level still being set. */
  const look = (): void => {
    if (!s.wanted || s.status !== "live" || s.paused || s.lux === null || s.level === null || s.hand !== null || s.stray !== null || s.over !== null) return;
    const goal = clampPercent(ambientAt(s.curve, s.lux) + s.offset, ambientFloor);
    if (s.ramp !== null) {
      // no further than the light still asks for; back, or further, only once it's there.
      const at = s.ramp.at, was = s.goal!;
      const to = was > at ? Math.max(at, Math.min(was, goal)) : Math.min(at, Math.max(was, goal));
      if (to === at || Math.abs(was - to) >= ambientBand) s.goal = to;
      return;
    }
    if (s.chosen !== null) { rebase(s.chosen); return; }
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
    s.wanted = s.saved = saved["auto"] === true;
    s.offset = typeof offset === "number" && Number.isFinite(offset) ? Math.max(-100, Math.min(100, Math.round(offset))) : 0;
  } else if (e.kind === "enable") {
    save({ auto: e.on });
    s.saved = e.on;
    if (e.on) { s.wanted = true; s.request = e.request; s.note = ""; s.told = false; }
    // off already, by a failure: why stays readable.
    else { s.request = ""; stop(s.wanted ? "" : s.note); }
  } else if (e.kind === "sensor") {
    if (!s.wanted) return out;
    if (e.status === "failed") { stop(e.note); return out; }
    s.status = e.status;
    if (e.status === "live") {
      if (e.lux !== null) { s.lux = e.lux; s.request = ""; }
      look();
    }
    // what the light was doing when the sensor went says nothing now: it stays where it is.
    else if (s.ramp !== null) s.goal = s.ramp.at;
    else if (s.drift !== null) rest();
  } else if (e.kind === "level") {
    s.level = e.percent;
    // while a level by hand, or a step whose ramp is over, is being written: `wrote` tells.
    if (!s.wanted || s.paused || e.percent === null || s.hand !== null || s.stray !== null) return out;
    if (s.wait === "write") {
      if (!ambientNear(e.percent, s.ramp!.at) && !ambientNear(e.percent, s.ramp!.from)) s.over = e.percent;
      return out;
    }
    const ours = s.ramp !== null ? s.ramp.at : s.goal;
    // not while a step is about to be written again: then it's where it was.
    if (ours !== null && !ambientNear(e.percent, ours) && !(s.tries > 0 && s.ramp !== null && ambientNear(e.percent, s.ramp.from))) rebase(e.percent);
    look();
  } else if (e.kind === "hand") {
    out.write = e.percent;
    rest();
    s.hand = e.percent;
  } else if (e.kind === "wrote") {
    const was = s.level;
    s.level = e.level;
    if (e.hand) {
      if (s.hand !== e.percent) return out;
      s.hand = null;
      if (!s.wanted) return out;
      const got = e.ok ? e.level : null;
      if (got !== null && ambientNear(got, e.percent)) rebase(e.percent);
      else if (got !== null && was !== null && !ambientNear(got, was)) rebase(got);
      // it didn't take, so it wasn't chosen: on from where it is.
      else if (s.goal !== null) s.goal = s.level;
      look();
    } else if (s.stray !== null) {
      if (s.stray === e.percent) s.stray = null;
      look();
    } else if (s.wait === "write" && s.ramp!.at === e.percent) {
      const ramp = s.ramp!, over = s.over, got = e.level;
      s.wait = ""; s.over = null;
      if (!e.ok || got === null) stop("Couldn't set the brightness");
      else if (over !== null) {
        // ours came after theirs: theirs goes back.
        const undo = ambientNear(got, ramp.at) && !ambientNear(got, over);
        rebase(undo ? over : got);
        if (undo) put(over); else look();
      } else if (!ambientNear(got, ramp.at) && !ambientNear(got, ramp.from)) { rebase(got); look(); }
      else {
        s.tries = got === ramp.from ? s.tries + 1 : 0;
        if (s.tries >= ambientTries) stop("The brightness didn't change");
        else if (ramp.at === s.goal && ambientNear(got, ramp.at)) { rest(); look(); }
        else wait("step", ambientStepMs);
      }
    }
  } else if (e.kind === "curve") {
    s.curve = e.curve;
    look();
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
    else if (was === "step") { step(); if (s.ramp === null) look(); }
  }
  return out;
}

/** auto-brightness as the display vertical shows it; null: no light sensor, so no switch. */
export type AmbientReadback = { on: boolean; busy: boolean; paused: boolean; note: string; told: boolean; saved: boolean; offset: number };
export function ambientReadback(s: AmbientState, missing: string): AmbientReadback | null {
  if (missing !== "" && !s.wanted && s.note === "") return null;
  const on = s.wanted && s.status === "live" && s.lux !== null;
  return { on, busy: s.wanted && !on, paused: on && s.paused, note: s.note, told: s.told, saved: s.saved, offset: s.offset };
}
