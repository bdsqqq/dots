/**
 * fluid motion: Apple's spring parameters, projection, rubber-banding and the
 * open/closed snap, all pure. Fluid.qml steps springs with knob.ts springStep
 * through FrameLogic.js (build.ts); fluid.test.ts pins the numbers.
 * see ../docs/FLUID.md.
 *
 * sources:
 * - "Designing Fluid Interfaces", WWDC18 803
 *   (https://developer.apple.com/videos/play/wwdc2018/803/): springs by damping
 *   ratio and response (?time=2114), redirection (?time=426), projection
 *   (https://developer.apple.com/videos/play/wwdc2018/803/?time=2724),
 *   rubber-banding (?time=1021).
 * - "Animate with springs", WWDC23 10158
 *   (https://developer.apple.com/videos/play/wwdc2023/10158/?time=1166):
 *   mass 1, stiffness (2π / duration)², damping 4π(1 − bounce) / duration.
 *   the page's code snippet is wrong: it reads 1 − 4π · bounce / duration,
 *   -4.03 at (.5, .2). SwiftUI's own Spring(duration: .5, bounce: .2) gives
 *   damping 20.106, as here.
 */
import type { Sample } from "./knob.ts";
import { flickWindowMs, releaseVelocity } from "./knob.ts";

/** a spring's angular frequency (rad/s) and damping ratio. */
export type Tuning = { readonly omega: number; readonly zeta: number };

/** the shortest response, s: springStep's 1/240s substeps diverge near .03. */
export const minResponse = 0.05;
/** the longest, s: past it a spring barely moves and holds the frame callback on for minutes. */
export const maxResponse = 10;

/**
 * Apple's two parameters to ω/ζ: ω = 2π / response, ζ = 1 − bounce. response
 * is clamped to minResponse..maxResponse, or `minResponse` if it isn't finite;
 * bounce to 0..0.99, or 0: SwiftUI's negative ("flattened") springs also
 * change the stiffness, and nothing here wants one.
 */
export function spring(response: number, bounce: number = 0): Tuning {
  const r = isFinite(response) ? Math.min(Math.max(response, minResponse), maxResponse) : minResponse;
  const b = isFinite(bounce) ? Math.min(Math.max(bounce, 0), 0.99) : 0;
  return { omega: (2 * Math.PI) / r, zeta: 1 - b };
}

/** whether a hand-written tuning ever comes to rest: at ω or ζ ≤ 0, or not finite, it doesn't. */
export function springRests(k: Tuning): boolean {
  return k.omega > 0 && k.zeta > 0 && isFinite(k.omega) && isFinite(k.zeta);
}

/** UIScrollView.DecelerationRate.normal, the rate 803 uses. */
export const decelerationNormal = 0.998;

/**
 * where a release at `velocity` (units/s) comes to rest past where it is:
 * (v / 1000) · d / (1 − d), 803's `project`, verbatim from its slides.
 * d = 0.998 → 0.499 · v.
 */
export function project(velocity: number, deceleration: number = decelerationNormal): number {
  return ((velocity / 1000) * deceleration) / (1 - deceleration);
}

/**
 * displayed overshoot for a raw one of `over` (≥ 0) past a bound:
 * (1 − 1 / (over · c / dim + 1)) · dim. monotone, bounded by `dim`, slope c
 * at 0. 803 describes the behaviour (?time=1021) but shows no formula; this
 * one and c = 0.55 are the commonly quoted UIScrollView curve, not Apple's text.
 */
export function rubberband(over: number, dim: number, c: number = 0.55): number {
  if (over <= 0 || dim <= 0) return 0;
  return (1 - 1 / ((over * c) / dim + 1)) * dim;
}

/** raw position → displayed: identity inside [lo, hi], rubber-banded outside. */
export function resist(x: number, lo: number, hi: number, dim: number): number {
  if (x < lo) return lo - rubberband(lo - x, dim);
  if (x > hi) return hi + rubberband(x - hi, dim);
  return x;
}

/** displayed position → raw: undoes `resist`, up to 99.9% of `dim` (at `dim` the finger would be infinitely far). */
export function unresist(x: number, lo: number, hi: number, dim: number, c: number = 0.55): number {
  const raw = (y: number) => {
    const d = Math.min(y, dim * 0.999);
    return (d * dim) / (c * (dim - d));
  };
  if (dim <= 0) return x;
  if (x < lo) return lo - raw(lo - x);
  if (x > hi) return hi + raw(x - hi);
  return x;
}

/** open (1) or closed (0) from a 0..1 position and its velocity in 1/s: open when the projected rest reaches `openFrom`. */
export function snapTarget(position: number, velocity: number, openFrom: number = 0.5): 0 | 1 {
  return position + project(velocity) >= openFrom ? 1 : 0;
}

/** release velocity in units/s over the last 80ms of samples (knob.ts releaseVelocity is per ms). */
export function flick(samples: readonly Sample[], releaseT: number): number {
  return releaseVelocity(samples, releaseT, flickWindowMs) * 1000;
}

/** `samples` plus one more, without those the 80ms window no longer needs (it keeps the last one before it). */
export function trackSample(samples: readonly Sample[], next: Sample): Sample[] {
  let from = 0;
  while (from + 1 < samples.length && samples[from + 1]!.t <= next.t - flickWindowMs) from++;
  const kept = samples.slice(from);
  kept.push(next);
  return kept;
}

/**
 * one swipe, from its first finger down to the next first finger down:
 * - idle: nothing yet
 * - pressed: one finger, not recognised as a drag. a tap is still possible
 * - dragging: it moves the surface
 * - cancelled: a second finger landed, or the surface closed under it. no
 *   drag and no tap until every finger lifts and one lands anew. one that was
 *   stretched stays with the fingers (Slide.qml `shared`)
 *
 * the last finger's up leaves the phase as it was: qt may report it before or
 * after the tap or the drag's release in that same event, and those must still
 * see what the sequence was.
 */
export type SwipePhase = "idle" | "pressed" | "dragging" | "cancelled";

/** a swipe: `x`, `t` where (px) and when (ms) its finger landed; `from` the surface's position when recognised, `slop` the px absorbed then. */
export type Swipe = {
  readonly phase: SwipePhase;
  readonly fingers: number;
  readonly x: number;
  readonly t: number;
  readonly from: number;
  readonly slop: number;
};

export const noSwipe: Swipe = { phase: "idle", fingers: 0, x: 0, t: 0, from: 0, slop: 0 };

function swipeAs(s: Swipe, phase: SwipePhase, fingers: number): Swipe {
  return { phase, fingers, x: s.x, t: s.t, from: s.from, slop: s.slop };
}

/** a finger landed at `x`, `t`: the first starts a swipe, another cancels it. */
export function swipeDown(s: Swipe, x: number, t: number): Swipe {
  if (s.fingers > 0) return swipeAs(s, "cancelled", s.fingers + 1);
  return { phase: "pressed", fingers: 1, x, t, from: 0, slop: 0 };
}

/** a finger lifted. */
export function swipeUp(s: Swipe): Swipe {
  return swipeAs(s, s.phase, Math.max(s.fingers - 1, 0));
}

/** nothing more comes of this swipe. */
export function swipeCancel(s: Swipe): Swipe {
  return swipeAs(s, "cancelled", s.fingers);
}

/**
 * recognised as a drag with the finger at `x` and the surface at `from`; only
 * a pressed swipe with its finger still down can be: qt may deliver a move it
 * held back after the touch was cancelled, and no release would follow. the recogniser's `threshold` px were spent telling a
 * drag from a tap, so they are absorbed: the surface starts from where it is
 * and stays 1:1, that far behind the finger (803,
 * https://developer.apple.com/videos/play/wwdc2018/803/?time=3136). only the
 * threshold: what a fast first update moved past it shows at once.
 */
export function swipeDrag(s: Swipe, x: number, from: number, threshold: number): Swipe {
  if (s.phase !== "pressed" || s.fingers !== 1) return s;
  const dx = x - s.x;
  return { phase: "dragging", fingers: s.fingers, x: s.x, t: s.t, from, slop: Math.sign(dx) * Math.min(Math.abs(dx), threshold) };
}

/** px the surface moves under a drag with the finger at `x`; the finger's own move, which velocity and projection use, is `x - s.x`. */
export function swipeShown(s: Swipe, x: number): number {
  return x - s.x - s.slop;
}

/** how far fingers on one stretched thing pull it together: the mean of those that moved. one that holds is never quite still, so less than a quarter of the furthest is none. */
export function sharedStep(steps: readonly { readonly u: number; readonly v: number }[]): { readonly u: number; readonly v: number } {
  const far = steps.map((s) => Math.hypot(s.u, s.v));
  const most = Math.max(0, ...far);
  const moved = steps.filter((_, i) => far[i]! > 0 && far[i]! >= most / 4);
  const n = Math.max(moved.length, 1);
  return { u: moved.reduce((a, s) => a + s.u, 0) / n, v: moved.reduce((a, s) => a + s.v, 0) / n };
}

/**
 * the press scale of a w × h control: 1 + min(swell / short side, cap), so a
 * small control swells and a card barely moves (FLUID.md "press"). also at most
 * `swell` px per side along the long one, or a full-width row would leave its
 * card. a negative `swell` shrinks instead (Tokens.qml pressSwell).
 */
export function pressScale(w: number, h: number, swell: number, cap: number = 0.06): number {
  if (!(w > 0 && h > 0)) return 1;
  const px = Math.abs(swell);
  const s = Math.min(px / Math.min(w, h), (2 * px) / Math.max(w, h), cap);
  return swell >= 0 ? 1 + s : 1 - s;
}
