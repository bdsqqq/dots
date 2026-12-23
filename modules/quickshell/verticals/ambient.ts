/**
 * auto-brightness: the built-in's backlight follows the light sensor.
 * `ambientStep` decides every write DisplayProvider.qml makes, the slider's
 * too, so there is one writer and one order.
 *
 * goal = curve(lux) + offset. the slider doesn't pause it: where it's let go
 * is the goal for the light there is, and the difference becomes the offset.
 * a level somebody else set (keys) counts the same.
 *
 * it starts from the level there is, on, restarted, or the built-in back on:
 * the first light has to last like any other. the sensor's first word is often
 * 0 lux, a second before it has measured any, so a level by hand is compared
 * with a second word, or with one that lasted.
 *
 * nothing hunts: light that moves the goal by less than `ambientBand` is
 * ignored; more has to stay on one side for a while, and then counts only as
 * far as it always went (`edge`). the way there is small steps, and ends early
 * where the light no longer asks for more, or at once when the sensor goes.
 *
 * every write is read back before the next. a level other than the last one
 * read is somebody else's, by however little, unless it's what was just written
 * (give or take the point a coarse backlight rounds); one that stays what it
 * was is a write that didn't take.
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
/** between two steps, after the one before was read back: so never more than 600 a minute. */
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
  /** `lux` is the light there is, not just the first thing the sensor said. */
  readonly sure: boolean;
  readonly offset: number;
  /** the last level read back; null: none. */
  readonly level: number | null;
  /** where it is, or is going. null: to be worked out from the next light. */
  readonly goal: number | null;
  /** the light asks for another goal: which way, and the least it asked for since. */
  readonly drift: { readonly up: boolean; readonly edge: number } | null;
  /** on the way: the last step written, and the level before it. */
  readonly ramp: { readonly from: number; readonly at: number } | null;
  /** a level chosen by hand: being written; or chosen while there was no sure light to compare. */
  readonly hand: number | null;
  readonly chosen: number | null;
  /** a step still being written though its ramp is over. */
  readonly stray: { readonly from: number; readonly at: number } | null;
  /** a level somebody set while one of ours was being written, which may land on top of it. */
  readonly over: number | null;
  /** "write": the writer runs, no timer. "step": between two steps. "light": `chosen` waits for a sure one. */
  readonly wait: "" | "drift" | "write" | "step" | "light";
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
  wanted: false, status: "off", curve: ambientCurve, lux: null, sure: false, offset: 0, level: null, goal: null, drift: null, ramp: null,
  hand: null, chosen: null, stray: null, over: null, wait: "", tries: 0, paused: false, request: "", note: "", told: false, saved: false,
};

/** whether a level read is the one written: for our own writes only. */
const ambientNear = (a: number, b: number): boolean => Math.abs(a - b) <= 1;

export function ambientStep(before: AmbientState, e: AmbientEvent): AmbientDo {
  const s: { -readonly [K in keyof AmbientState]: AmbientState[K] } = Object.assign({}, before);
  const out: AmbientDo = { state: s, write: null, timer: -1, save: null, failed: "" };
  const wait = (what: AmbientState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const save = (what: { auto?: boolean; offset?: number }): void => { out.save = Object.assign({}, out.save, what); };
  const rest = (): void => {
    if (s.wait === "write") s.stray = s.ramp;
    s.drift = null; s.ramp = null; s.over = null; s.tries = 0;
    if (s.wait !== "") wait("", 0);
  };
  const stop = (note: string): void => {
    s.wanted = false; s.status = "off"; s.lux = null; s.sure = false; s.goal = null; s.chosen = null;
    rest();
    s.note = note; s.told = s.request !== "" && note !== "";
    if (note !== "") out.failed = s.request;
    s.request = "";
  };
  /** this level is right for this light. */
  const rebase = (percent: number): void => {
    rest();
    s.goal = percent;
    if (s.lux === null || s.status !== "live" || !s.sure) { s.chosen = percent; return; }
    s.chosen = null;
    const offset = Math.round(percent - ambientAt(s.curve, s.lux));
    if (offset !== s.offset) { s.offset = offset; save({ offset }); }
  };
  const put = (to: number): void => {
    // what the writer will write: `wrote` has to name the same.
    const at = clampPercent(to, ambientFloor);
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
  /** our write is over and `got` was read after it. whether somebody else set a level meanwhile: that one stands. */
  const theirs = (at: number, from: number, got: number): boolean => {
    const over = s.over;
    s.over = null;
    if (over !== null && over !== got && ambientNear(got, at)) {
      // ours came after theirs: theirs goes back.
      rebase(over);
      put(over);
      s.goal = s.ramp!.at;
      return true;
    }
    if (ambientNear(got, at) || (got === from && over === null)) return false;
    rebase(got);
    return true;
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
    if (s.chosen !== null) {
      if (s.sure) rebase(s.chosen);
      else if (s.wait !== "light") wait("light", ambientDarkerMs);
      return;
    }
    if (s.goal === null) s.goal = s.level;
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
    const first = s.status !== "live" || s.lux === null;
    s.status = e.status;
    if (first) s.sure = false;
    if (e.status === "live") {
      if (!first && e.lux !== null && e.lux !== s.lux) s.sure = true;
      if (e.lux !== null) { s.lux = e.lux; s.request = ""; }
      look();
    }
    // what the light was doing when the sensor went says nothing now: it stays where it is.
    // a step being written lands first; one that didn't take isn't tried again.
    else if (s.wait === "write") s.goal = s.ramp!.at;
    else if (s.wait !== "") {
      if (s.ramp !== null) s.goal = s.level;
      rest();
    }
  } else if (e.kind === "level") {
    const was = s.level;
    s.level = e.percent;
    if (!s.wanted || s.paused || e.percent === null) return out;
    // BrightnessModule.qml lifts a level under the floor up to it: nobody's choice.
    const lifted = was !== null && was < ambientFloor && e.percent === ambientFloor;
    const writing = s.hand ?? s.stray?.at ?? (s.wait === "write" ? s.ramp!.at : null);
    if (writing !== null) {
      // `wrote` tells which came last.
      if (was !== null && e.percent !== was && !lifted && e.percent !== writing) s.over = e.percent;
      return out;
    }
    const ours = s.ramp !== null ? s.ramp.at : s.goal;
    // read again after it couldn't be: only the level it should have is known.
    if (was !== null ? e.percent !== was && !lifted : ours !== null && !ambientNear(e.percent, ours)) rebase(e.percent);
    look();
  } else if (e.kind === "hand") {
    rest();
    s.hand = out.write = clampPercent(e.percent, ambientFloor);
  } else if (e.kind === "wrote") {
    const was = s.level;
    s.level = e.level;
    if (e.hand) {
      if (s.hand !== e.percent) return out;
      const got = e.ok ? e.level : null, over = s.over;
      s.hand = null; s.over = null;
      if (!s.wanted) return out;
      if (got !== null && ambientNear(got, e.percent)) rebase(e.percent);
      else if (got !== null && (over !== null || (was !== null && got !== was))) rebase(got);
      // it didn't take, so it wasn't chosen: on from where it is.
      else if (s.goal !== null) s.goal = s.level;
      look();
    } else if (s.stray !== null) {
      const stray = s.stray;
      if (stray.at !== e.percent) return out;
      s.stray = null;
      if (!s.wanted || s.paused || !e.ok || e.level === null) s.over = null;
      else theirs(stray.at, stray.from, e.level);
      look();
    } else if (s.wait === "write" && s.ramp!.at === e.percent) {
      const ramp = s.ramp!, got = e.level;
      s.wait = "";
      if (!e.ok || got === null) stop("Couldn't set the brightness");
      else if (theirs(ramp.at, ramp.from, got)) look();
      else if (s.status !== "live") { rest(); s.goal = got; }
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
    if (was === "drift" || was === "light") s.sure = true;
    if (was === "drift" && s.drift !== null) go(s.drift.edge);
    else if (was === "light") look();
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
