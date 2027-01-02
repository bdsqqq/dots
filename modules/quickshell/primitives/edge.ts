/**
 * pulls that start at a screen edge (EdgePull.qml, ../EdgeStrips.qml): the
 * axis lock, what a release does, and which of lisgd's fallback reports to
 * ignore. all pure; the finger itself is fluid.ts Swipe. see ../docs/FLUID.md
 * "edge input". written for the right edge: x runs out of the screen, y along
 * the edge. the top edge passes its -y as x and its x as y.
 *
 * lisgd reads the same touchscreen beside niri and fires on release, so one
 * finger can reach the shell twice: as a strip pull, and as lisgd's open.
 */
import { flickWindowMs, type Sample } from "./knob.ts";
import type { Swipe } from "./fluid.ts";
import { flick, noSwipe, resist, snapTarget, swipeCancel, swipeDown, swipeDrag, swipeUp, trackSample, unresist } from "./fluid.ts";
import { dragPosition } from "./center.ts";

/** a strip's thickness, px: niri's outer gap (../../niri/home.nix `gaps`), so it covers no tiled window. */
export const edgeWidth = 8;
/** the launcher responds sooner inward, but sideways jitter still gets the full slop. */
export const edgeSlop = 12;
export const launcherSlop = 3;
/** ms a finger rests on an edge before what it would pull shows: the launcher's drop, and the bead of the others. */
export const edgeHoldMs = 200;
/** ms after a pulling finger lifts during which lisgd's open is that same finger's. */
export const edgeDedupe = 300;
/** px of the panel's mode, not logical: a swipe that lands this close to an edge is an edge swipe to lisgd (its config.def.h edgesizeright). */
export const lisgdEdge = 50;
/** lisgd's degree leniency (its -r default): a swipe this close to vertical switches workspace. */
export const lisgdLeniency = 15;

/** how long each of the top edge's outer zones is on an output `width` wide: the bar's on the left, the control center's on the right. */
export function edgeQuarter(width: number): number {
  return Math.round(width / 4);
}

/** cap a slow pull in logical px so a taller panel doesn't demand a longer reach. */
export const edgeCommit = 120;

/** the position a surface `travel` px long opens from: `edgeCommit` px, or half way on a short one. controls mirror this to close; notifications use centerDismiss. */
export function edgeOpenFrom(travel: number): number {
  return travel > 0 ? Math.min(0.5, edgeCommit / travel) : 0.5;
}

/** which way a right-edge touch went: `pull` toward the centre, `other` along or off the edge, `wait` inside the slop. a tie pulls. */
export function edgeAxis(dx: number, dy: number, inward: number = edgeSlop): "wait" | "pull" | "other" {
  if (-dx >= inward && -dx >= Math.abs(dy)) return "pull";
  return Math.max(Math.abs(dx), Math.abs(dy)) < edgeSlop ? "wait" : "other";
}

/** whether lisgd reads a finished (dx, dy) as vertical, so niri switches workspace with it. */
export function edgeVertical(dx: number, dy: number, leniency: number = lisgdLeniency): boolean {
  return Math.abs(dx) <= Math.abs(dy) * Math.tan((leniency * Math.PI) / 180);
}

/**
 * one finger on an edge. `swipe` is its phase: pressed inside the
 * slop, dragging once it pulls, cancelled when it went another way, a second
 * finger landed or the surface was taken. `at` is where the finger's whole move puts the surface
 * (0 gone, 1 open, unclamped), from the bezel rather than from the landing
 * point, so the surface's edge sits under the finger. `thrown` is the
 * velocity it was let go at, null while it is held: a surface that isn't
 * drawn yet takes it later.
 */
export type EdgePull = {
  readonly swipe: Swipe;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly at: number;
  readonly samples: readonly (Sample & { move?: { ms: number; speed: number } })[];
  readonly thrown: number | null;
};

export const noPull: EdgePull = { swipe: noSwipe, y: 0, dx: 0, dy: 0, at: 0, samples: [], thrown: null };

/** a finger landed at (x, y): x from the bezel, so ≤ 0 on the screen. the first starts over from the last pull `p`, another cancels it. */
export function edgeDown(p: EdgePull, x: number, y: number, t: number): EdgePull {
  const swipe = swipeDown(p.swipe, x, t);
  if (swipe.fingers > 1) return { swipe, y: p.y, dx: p.dx, dy: p.dy, at: p.at, samples: p.samples, thrown: p.thrown };
  return { swipe, y, dx: 0, dy: 0, at: 0, samples: [], thrown: null };
}

/** edgeDown for an open surface that covers its strip, to tell the swipes lisgd reports, from the outer `reach` px, from the rest. */
export function edgeDownWithin(p: EdgePull, x: number, y: number, t: number, reach: number): EdgePull {
  const next = edgeDown(p, x, y, t);
  return x < -reach ? edgeCancel(next) : next;
}

/**
 * the surface's position with the finger `x` px from the bezel, on a surface found
 * at `from`. past home it stretches as something `size` px long; the launcher
 * passes none, as its drop hangs by a curve of its own (../launcher/droplet.ts).
 */
export function edgePosition(from: number, x: number, travel: number, size: number = 0): number {
  if (size > 0) return dragPosition(from, x, travel, size);
  return resist(unresist(from, -Infinity, 1, 0.3) - x / travel, -Infinity, 1, 0.3);
}

/** how many travels from the bezel the finger is that has a surface without a `size` at `position`. */
export function edgeReach(position: number): number {
  return unresist(position, -Infinity, 1, 0.3);
}

/** the finger moved to (x, y) at `speed` inward and `sideSpeed` along the edge, px/s. `position` is where the surface is taken from when the pull starts, `size` its Slide's. */
export function edgeMove(p: EdgePull, x: number, y: number, t: number, position: number, travel: number, speed?: number, sideSpeed?: number, size?: number): EdgePull {
  const dx = x - p.swipe.x;
  const dy = y - p.y;
  let swipe = p.swipe;
  let samples = p.samples;
  if (swipe.phase === "pressed") {
    const axis = edgeAxis(dx, dy);
    // no threshold absorbed: nothing was under the finger to jump.
    if (axis === "pull") swipe = swipeDrag(swipe, x, position, 0);
    else if (axis === "other") swipe = swipeCancel(swipe);
    if (swipe.phase === "dragging") samples = [{ t: swipe.t, x: edgePosition(swipe.from, swipe.x, travel, size) }];
  }
  if (swipe.phase !== "dragging") return { swipe, y: p.y, dx, dy, at: p.at, samples: p.samples, thrown: p.thrown };
  const at = edgePosition(swipe.from, x, travel, size);
  // PointHandler doesn't expose the move's timestamp. estimate its duration
  // from travel and Qt velocity, including time spent moving along the edge.
  let ms = Infinity;
  if (speed) ms = ((p.dx - dx) * 1000) / speed;
  else if (p.dx === dx && dy !== p.dy) ms = sideSpeed ? ((dy - p.dy) * 1000) / sideSpeed : t - samples[samples.length - 1]!.t;
  const sample = { t, x: at, move: speed === undefined ? undefined : { ms, speed } };
  return { swipe, y: p.y, dx, dy, at, samples: trackSample(samples, sample), thrown: p.thrown };
}

/** show a bead even at the bezel, giving the finger back its exact depth by 40px. */
export function previewDepth(depth: number): number {
  return depth + 14 * Math.max(0, 1 - depth / 40);
}

/** only the slide sees this, never the release or its samples. */
export function launcherPreview(p: EdgePull, travel: number): EdgePull {
  if (p.at * travel >= 40) return p;
  return Object.assign({}, p, { at: previewDepth(-(p.swipe.x + p.dx)) / travel });
}

type ReleasePoint = { pressTimestamp: number; lastTimestamp: number; timestamp: number };

// only the grab change carries event times. if the whole pull fits in the
// flick window we know both endpoints, even if mapping delayed delivery.
function releaseSpeed(p: EdgePull, t: number, point: ReleasePoint, travel?: number): number {
  const { pressTimestamp: down, lastTimestamp: last, timestamp: up } = point;
  if (!(down > 0 && down <= last && last <= up && up > down)) return edgeVelocity(p, t);
  const idle = up - last;
  if (idle >= flickWindowMs) return 0;
  // the center uses event time only to rule out throws after a hold.
  if (!travel) return edgeVelocity(p, t);
  const elapsed = up - down;
  if (elapsed <= flickWindowMs) return ((p.at - edgePosition(p.swipe.from, p.swipe.x, travel)) * 1000) / elapsed;

  const end = p.samples[p.samples.length - 1];
  if (!end) return 0;
  // mapping can stall a move or batch a slow drag into one frame. if the
  // move windows measured from press don't overlap, or dispatch aged out
  // the last move, estimate the moving part of the window from Qt's speeds.
  const skew = (end.t - p.swipe.t) - (last - down);
  const expired = t - end.t >= flickWindowMs;
  // even a prompt lift can follow a whole window of coalesced moves.
  const gap = end.t - (p.samples[p.samples.length - 2]?.t ?? p.swipe.t);
  if (end.move && (expired || gap >= flickWindowMs || Math.abs(skew) >= flickWindowMs)) {
    // work backwards, never projecting a segment beyond its actual travel:
    // a final pixel of jitter isn't a whole window at that speed.
    let remaining = flickWindowMs - idle;
    let px = 0;
    for (let i = p.samples.length - 1; i >= 0 && remaining > 0; i--) {
      const move = p.samples[i]!.move;
      if (!move) break;
      const dt = Math.min(remaining, move.ms);
      if (dt <= 0) continue; // coalesced moves can disagree with the final direction
      let speed = move.speed;
      // one segment spanning the window may be several merged updates with
      // only the last one's velocity. count only speed both ends support.
      if (move.ms >= flickWindowMs) {
        const before = p.samples[i - 1]?.move?.speed ?? 0;
        speed = speed * before > 0 ? Math.sign(speed) * Math.min(Math.abs(speed), Math.abs(before)) : 0;
      }
      px += (speed * dt) / 1000;
      remaining -= dt;
    }
    return (px * 1000) / (travel * flickWindowMs);
  }
  if (!expired) return edgeVelocity(p, t);

  // without a move speed, revive only a continuous run of moves.
  for (let i = 1; i < p.samples.length; i++) {
    const dt = p.samples[i]!.t - p.samples[i - 1]!.t;
    if (dt <= 0 || dt >= flickWindowMs) return 0;
  }
  return edgeVelocity(p, Math.max(end.t + idle, p.swipe.t + elapsed));
}

/** a finger lifted at `t`; only `launcherTravel` opts into recovering a delayed flick. */
export function edgeUp(p: EdgePull, t: number, point?: ReleasePoint | null, launcherTravel?: number): EdgePull {
  const thrown = point && p.swipe.phase === "dragging" ? releaseSpeed(p, t, point, launcherTravel) : edgeVelocity(p, t);
  return { swipe: swipeUp(p.swipe), y: p.y, dx: p.dx, dy: p.dy, at: p.at, samples: p.samples, thrown };
}

/** nothing more comes of this touch. */
export function edgeCancel(p: EdgePull): EdgePull {
  return { swipe: swipeCancel(p.swipe), y: p.y, dx: p.dx, dy: p.dy, at: p.at, samples: p.samples, thrown: p.thrown };
}

/** the finger's velocity at `t`, or the one it let go at, in positions per second. */
export function edgeVelocity(p: EdgePull, t: number): number {
  if (p.thrown !== null) return p.thrown;
  return p.samples.length === 0 ? 0 : flick(p.samples, t);
}

/** whether a released pull opens: projected past `openFrom`, unless the whole move ended up along the edge: on the right one niri switches workspace instead. */
export function edgeOpens(p: EdgePull, t: number, openFrom: number = 0.5): boolean {
  if (p.swipe.phase !== "dragging" || edgeVertical(p.dx, p.dy)) return false;
  return snapTarget(p.at, edgeVelocity(p, t), openFrom) === 1;
}

/**
 * what lisgd's report does. `ignored`: it is the finger a strip, the bar or an
 * open surface over the strip already followed, still down (`following`) or
 * lifted at `endedAt` (ms). also after a pull that opened: the report may come
 * after the user closed the surface again, or gave the screen to the launcher.
 * `already`: it is open or asked for, and asking again would restart the
 * shell's settling.
 */
export function edgeFallback(following: boolean, endedAt: number, wanted: boolean, now: number): "ignored" | "already" | "open" {
  if (following || (now >= endedAt && now - endedAt < edgeDedupe)) return "ignored";
  return wanted ? "already" : "open";
}
