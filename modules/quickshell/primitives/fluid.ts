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

/**
 * Apple's two parameters to ω/ζ: ω = 2π / response, ζ = 1 − bounce. response
 * is at least `minResponse`; bounce is clamped to 0..0.99: SwiftUI's negative
 * ("flattened") springs also change the stiffness, and nothing here wants one.
 */
export function spring(response: number, bounce: number = 0): Tuning {
  const omega = (2 * Math.PI) / Math.max(response, minResponse);
  return { omega, zeta: 1 - Math.min(Math.max(bounce, 0), 0.99) };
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
