/**
 * pulls that start on a touch strip at a screen edge (../EdgeStrips.qml): the
 * axis lock, what a release does, and which of lisgd's fallback toggles to
 * ignore. all pure; the finger itself is fluid.ts Swipe. see ../docs/FLUID.md
 * "edge input".
 *
 * lisgd reads the same touchscreen beside niri and fires on release, so one
 * finger can reach the shell twice: as a strip pull, and as lisgd's toggle.
 */
import type { Sample } from "./knob.ts";
import type { Swipe } from "./fluid.ts";
import { flick, snapTarget, swipeCancel, swipeDown, swipeDrag, swipeUp, trackSample } from "./fluid.ts";
import { dragPosition } from "./center.ts";

/** a strip's thickness, px: niri's outer gap (../../niri/home.nix `gaps`), so it covers no tiled window. */
export const edgeWidth = 8;
/** px the finger moves before the pull has an axis. */
export const edgeSlop = 12;
/** ms after a pull ends during which lisgd's toggle is the same finger's. */
export const edgeDedupe = 300;
/** lisgd's degree leniency (its -r default): a swipe this close to vertical switches workspace. */
export const lisgdLeniency = 15;

/** which way a right-edge touch went: `pull` toward the centre, `other` along or off the edge, `wait` inside the slop. a tie pulls. */
export function edgeAxis(dx: number, dy: number, slop: number = edgeSlop): "wait" | "pull" | "other" {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < slop) return "wait";
  return dx < 0 && -dx >= Math.abs(dy) ? "pull" : "other";
}

/** whether lisgd reads a finished (dx, dy) as vertical, so niri switches workspace with it. */
export function edgeVertical(dx: number, dy: number, leniency: number = lisgdLeniency): boolean {
  return Math.abs(dx) <= Math.abs(dy) * Math.tan((leniency * Math.PI) / 180);
}

/**
 * one finger on the right strip. `swipe` is its phase: pressed inside the
 * slop, dragging once it pulls, cancelled when it went another way or the
 * surface was taken. `at` is where the finger's whole move puts the surface
 * (0 gone, 1 open, unclamped), from the bezel rather than from the landing
 * point, so the surface's edge sits under the finger.
 */
export type EdgePull = {
  readonly swipe: Swipe;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly at: number;
  readonly samples: readonly Sample[];
};

/** landed at (x, y): x from the bezel, so ≤ 0 on the screen. `idle` is the last pull's swipe or fluid.ts noSwipe. */
export function edgeDown(idle: Swipe, x: number, y: number, t: number): EdgePull {
  return { swipe: swipeDown(idle, x, t), y, dx: 0, dy: 0, at: 0, samples: [] };
}

/** the surface's position with the finger `x` px from the bezel, on a surface found at `from`. */
export function edgePosition(from: number, x: number, travel: number): number {
  return dragPosition(from, x, travel);
}

/** the finger moved to (x, y). `position` is where the surface is now: it is taken from there when the pull starts. */
export function edgeMove(p: EdgePull, x: number, y: number, t: number, position: number, travel: number): EdgePull {
  const dx = x - p.swipe.x;
  const dy = y - p.y;
  let swipe = p.swipe;
  let samples = p.samples;
  if (swipe.phase === "pressed") {
    const axis = edgeAxis(dx, dy);
    // no threshold absorbed: nothing was under the finger to jump.
    if (axis === "pull") swipe = swipeDrag(swipe, x, position, 0);
    else if (axis === "other") swipe = swipeCancel(swipe);
    if (swipe.phase === "dragging") samples = [{ t: swipe.t, x: edgePosition(swipe.from, swipe.x, travel) }];
  }
  if (swipe.phase !== "dragging") return { swipe, y: p.y, dx, dy, at: p.at, samples: p.samples };
  const at = edgePosition(swipe.from, x, travel);
  return { swipe, y: p.y, dx, dy, at, samples: trackSample(samples, { t, x: at }) };
}

/** the finger lifted; the phase stays for edgeOpens. */
export function edgeUp(p: EdgePull): EdgePull {
  return { swipe: swipeUp(p.swipe), y: p.y, dx: p.dx, dy: p.dy, at: p.at, samples: p.samples };
}

/** nothing more comes of this touch. */
export function edgeCancel(p: EdgePull): EdgePull {
  return { swipe: swipeCancel(p.swipe), y: p.y, dx: p.dx, dy: p.dy, at: p.at, samples: p.samples };
}

/** a released pull's velocity, in positions per second. */
export function edgeVelocity(p: EdgePull, t: number): number {
  return p.samples.length === 0 ? 0 : flick(p.samples, t);
}

/** whether a released pull opens: projected past half way, unless the whole move ended up vertical, where niri switches workspace instead. */
export function edgeOpens(p: EdgePull, t: number): boolean {
  if (p.swipe.phase !== "dragging" || edgeVertical(p.dx, p.dy)) return false;
  return snapTarget(p.at, edgeVelocity(p, t)) === 1;
}

/** ms lisgd allows a swipe (its -m, ../../niri/home.nix). */
export const lisgdTimeout = 1500;
/** ms a toggle lisgd is sure to send may take to arrive: `qs` starting beside a stalled shell. */
export const edgeOwedFor = 2000;

/** whether lisgd reads a finished pull, `ms` long, as its own swipe left from the edge, and so sends a toggle for it. */
export function edgeOwes(p: EdgePull, ms: number): boolean {
  return ms < lisgdTimeout && p.dx < 0 && Math.abs(p.dy) <= -p.dx * Math.tan((lisgdLeniency * Math.PI) / 180);
}

/**
 * whether a toggle from lisgd is the finger a strip already followed: that
 * finger is still down (`following`), or it lifted at `endedAt` (ms) inside
 * the window. a stalled shell reads the toggle late, so while one is `owed`
 * (edgeOwes) the window is longer; the caller drops one per pull. a touch
 * that never pulled doesn't count, so lisgd still handles it.
 */
export function edgeDuplicate(following: boolean, endedAt: number, owed: boolean, now: number): boolean {
  return following || (now >= endedAt && now - endedAt < (owed ? edgeOwedFor : edgeDedupe));
}
