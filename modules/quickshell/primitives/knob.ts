/**
 * the glass knob's motion: a damped spring, drag stretch, the switch's flick
 * decision and the slider's release snap. ../controls/Slider.qml and
 * Switch.qml call these through KnobLogic.js (build.ts); knob.test.ts pins them.
 *
 * Apple: "for sliders and toggles, the knob transforms into Liquid Glass
 * during interaction" (developer.apple.com/documentation/technologyoverviews/
 * adopting-liquid-glass#Controls); sliders "preserve momentum and stretch when
 * they are moved" (WWDC25 284 @18:07). numbers from bilalgursen/liquid-glass
 * (physics.ts, RangeSlider.tsx, Switch.tsx).
 */

/** a spring's position and velocity, in whatever unit it animates. */
export type Spring = { readonly x: number; readonly v: number };

/** the press spring: ω ≈ 16 rad/s, ζ ≈ 0.6 (physics.ts:32,123). */
export const pressSpring = { omega: 16, zeta: 0.6 } as const;
/** the switch knob's travel and settle: ω ≈ 15, ζ ≈ 0.7 (Switch.tsx). */
export const switchSpring = { omega: 15, zeta: 0.7 } as const;

/**
 * advances a damped spring toward `target` by `dt` seconds:
 * a = ω²(target − x) − 2ζωv, semi-implicit euler in ≤ 1/240 s substeps so a
 * long frame (or a stalled one, capped at 1/15 s) stays stable.
 */
export function springStep(s: Spring, target: number, omega: number, zeta: number, dt: number): Spring {
  let x = s.x;
  let v = s.v;
  const total = Math.min(Math.max(dt, 0), 1 / 15);
  const n = Math.max(1, Math.ceil(total * 240));
  const h = total / n;
  for (let i = 0; i < n; i++) {
    v += (omega * omega * (target - x) - 2 * zeta * omega * v) * h;
    x += v * h;
  }
  return { x, v };
}

/** time to stop animating: within `eps` of target and nearly still, or no longer finite (it would never settle). */
export function springSettled(s: Spring, target: number, eps: number): boolean {
  if (!isFinite(s.x) || !isFinite(s.v)) return true;
  return Math.abs(s.x - target) < eps && Math.abs(s.v) < eps * 10;
}

/**
 * drag stretch from pointer velocity (px/s): s = clamp(v · 3e-5, ±0.04);
 * scaleX = 1 + |s|, scaleY = 1 − 0.45|s| (RangeSlider.tsx:126-150).
 */
export function stretch(velocity: number): { readonly x: number; readonly y: number } {
  const s = Math.min(Math.abs(velocity * 3e-5), 0.04);
  return { x: 1 + s, y: 1 - 0.45 * s };
}

/** exponential decay of a velocity over `dt` seconds with time constant `tau`. */
export function decay(v: number, dt: number, tau: number): number {
  return tau > 0 ? v * Math.exp(-Math.max(dt, 0) / tau) : 0;
}

/** a pointer sample: time in ms, position in px. */
export type Sample = { readonly t: number; readonly x: number };

/**
 * velocity (px/ms) over the `windowMs` ending at `releaseT`, the finger held
 * at each sample's x until the next: moving then holding still reads as slow.
 * a press shorter than the window divides by its own length.
 */
export function releaseVelocity(samples: readonly Sample[], releaseT: number, windowMs: number): number {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) return 0;
  const from = Math.max(releaseT - windowMs, first.t);
  let x0 = first.x;
  for (const s of samples) {
    if (s.t > from) break;
    x0 = s.x;
  }
  const dt = releaseT - from;
  return dt > 0 ? (last.x - x0) / dt : 0;
}

/** the switch's flick threshold, px/ms over the last 80ms (Switch.tsx). */
export const flickThreshold = 0.11;
export const flickWindowMs = 80;

/**
 * where a released switch lands: a flick (|v| ≥ threshold) wins by its
 * direction, else the side of 0.5 the knob is on (`position` 0..1).
 */
export function switchDecision(position: number, velocity: number): boolean {
  if (Math.abs(velocity) >= flickThreshold) return velocity > 0;
  return position >= 0.5;
}

/**
 * the slider's release snap: the nearest of `ticks` plus both ends when it's
 * within `radius` (in value units), else `value` unchanged. no ticks, no snap.
 * the radius is inclusive up to a range-scaled epsilon, so .28 → .25 at .03.
 */
export function snapToTicks(value: number, ticks: readonly number[], min: number, max: number, radius: number): number {
  if (ticks.length === 0) return value;
  const limit = radius + Math.abs(max - min) * 1e-9;
  let best = value;
  let bestDist = Infinity;
  for (const t of [min, ...ticks, max]) {
    const d = Math.abs(value - t);
    if (d <= limit && d < bestDist) {
      best = t;
      bestDist = d;
    }
  }
  return best;
}

/** a press's committed axis: none until it moves `slop` px, then the dominant one. */
export type DragAxis = "none" | "x" | "y";

/**
 * locks a slider press to an axis once it travels `slop` px; ties go to x.
 * once locked it stays: pass the current lock as `locked`.
 */
export function dragAxis(dx: number, dy: number, slop: number, locked: DragAxis = "none"): DragAxis {
  if (locked !== "none") return locked;
  if (Math.hypot(dx, dy) < slop) return "none";
  return Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
}

/**
 * whether a slider press ends by committing its value: a release on the x axis
 * or a tap does; a vertical swipe, or a cancel (the flickable took the
 * gesture), restores the pre-press value instead.
 */
export function sliderCommits(axis: DragAxis, canceled: boolean): boolean {
  return !canceled && axis !== "y";
}

/** a control's long press (CONTROLS.md "hold any vertical"): this long, stationary. */
export const holdMs = 450;

/**
 * whether a press still counts toward a hold after moving (dx, dy) px: it
 * does until it passes the control's axis slop, where a drag (or the
 * Flickable) takes over and the hold is cancelled for good.
 */
export function holdSurvives(dx: number, dy: number, slop: number): boolean {
  return Math.hypot(dx, dy) < slop;
}
