import { edgeAxis, edgeSlop, edgeVertical, launcherSlop, lisgdEdge } from "./edge.ts";
import { flick, noSwipe, snapTarget, swipeCancel, swipeDown, swipeDrag, swipeUp, trackSample, type Swipe } from "./fluid.ts";
import type { Sample } from "./knob.ts";

// the former one-finger bindings measured straight-line travel in panel pixels,
// not the logical scene coordinates Fingers.qml reports.
const navDistance = 50;
/** how long a swipe's action may take, from the lift on. the finger itself has all the time it wants. */
export const navTimeoutMs = 1500;
/** px further in than the finger a bead with a glyph is, so that a fingertip doesn't cover it. */
export const navLead = 46;
/** the launcher's own (../launcher/droplet.ts dropTravel, dropBack): px deep its drop tears off, and the share of the way under which it is taken back. */
const navTravel = 100;
const navBack = 0.75;
/** 1 where a pull up tears off, with the finger `depth` px in: as the launcher's, for where its bead is. */
function navPulled(depth: number): number {
  return (depth + navLead) / navTravel;
}
/** whether a bead `depth` px in is off its neck: as the launcher's, and also wherever letting go acts. */
export function navTorn(torn: boolean, depth: number, full: boolean): boolean {
  return full || depth / navTravel >= (torn ? navBack : 1);
}
// allow roughly two pixels of drift per three forward, leaving a gap at diagonals.
export const navLeniency = 34;
// only the first two slop lengths can be a mistaken axis or corner.
export const navStartSlop = 2 * edgeSlop;

type NavZone = "left" | "right" | "bottom";
type NavDirection = "up" | "down" | "left" | "right";
type NavPoint = { readonly x: number; readonly y: number; readonly t: number };

// A corner belongs to both bands. The same stroke can mean down from
// the top OR down the side, up from the bottom OR up the side, and
// (lower right) left along the bottom OR in from the right. Break those
// ties by the nearer bezel, keeping exact corners with the horizontal edge.
export function navStart(x: number, y: number, width: number, height: number, scale: number): NavZone | "top" | null {
  const horizontal = Math.min(y, height - y);
  const side = Math.min(x, width - x);
  if (Math.min(horizontal, side) > lisgdEdge / scale) return null;
  if (horizontal <= side) return y < height / 2 ? "top" : "bottom";
  return x < width / 2 ? "left" : "right";
}

// Across either lower corner the bottom can borrow an unclaimed axis
// while the first leg is tentative. An outward vertical swipe has only
// one possible destination: a workspace, not the overview.
export function navCorner(p: Navigation, landed: NavZone, width: number, x: number, y: number): NavZone {
  const dx = x - p.pivot.x;
  const dy = y - p.pivot.y;
  const slop = p.settled ? edgeSlop : launcherSlop;
  // A bottom start can borrow the side for a downward swipe, never
  // its panel. Reclaim a horizontal tie before edgeAxis can lock it
  // inward; the column still has to earn its own cone and distance.
  const across = landed === "bottom" ? Math.abs(dx) >= Math.abs(dy) : edgeVertical(dy, dx, navLeniency);
  if (Math.abs(dx) >= slop && across) {
    return landed === "right" && dx < 0 ? landed : "bottom";
  }
  if (Math.abs(dy) >= slop && edgeVertical(dx, dy, navLeniency)) {
    if (landed === "bottom" && dy > 0 && Math.min(p.swipe.x, width - p.swipe.x) <= lisgdEdge / p.scale)
      return p.swipe.x < width / 2 ? "left" : "right";
    return landed;
  }
  return p.zone;
}

export function navAction(zone: NavZone, direction: NavDirection) {
  if (zone === "bottom") {
    if (direction === "up") return "toggle-overview";
    if (direction === "left") return "focus-column-right";
    if (direction === "right") return "focus-column-left";
  } else if (zone === "left" || zone === "right") {
    if (direction === "up") return "focus-window-or-workspace-down";
    if (direction === "down") return "focus-window-or-workspace-up";
  }
  return null;
}

/**
 * how a bead of radius `r`, its middle `deep` px in, hangs on the bezel. the
 * launcher's neck is as wide as its drop until it is 62px out, and one led by
 * `navLead` lives at about that depth: all neck. this one is a thread from the
 * start, thinner the longer it is, and out no further than the bead. `torn`: 0 on it, 1 off.
 */
export function navNeck(deep: number, r: number, torn: number): { readonly neck: number; readonly foot: number; readonly shoulder: number } {
  const on = 1 - Math.min(Math.max(torn / 0.45, 0), 1);
  const long = Math.min(Math.max((deep - r) / (navTravel - r), 0), 1);
  const out = Math.min(Math.max((deep + r) / r, 0), 1);
  return { neck: (Math.min(15 - 7 * long, Math.max(deep + r, 0)) + 1) * on - 1, foot: (26 - 6 * long) * out * on, shoulder: 22 * on };
}
/**
 * the black in a bead is the bezel's, running into it: whole at the edge, gone
 * at its far side, and only while it hangs there. off its neck there is none.
 * ending any sooner it drew a line across the bead.
 * `clear`: the veil of the glass itself.
 */
export function navBlend(deep: number, r: number, torn: number, clear: number): { readonly length: number; readonly start: number; readonly end: number } {
  const on = 1 - Math.min(Math.max(torn, 0), 1);
  return { length: Math.max(deep + r, 24), start: clear + (1 - clear) * on, end: clear };
}

export type NavAction = NonNullable<ReturnType<typeof navAction>>;
export type Navigation = {
  readonly swipe: Swipe;
  readonly zone: NavZone;
  readonly y: number;
  readonly bezel: number;
  readonly samples: readonly Sample[];
  readonly scale: number;
  readonly anchor: NavPoint;
  readonly pivot: NavPoint;
  readonly settled: NavPoint | null;
  readonly leg: NavDirection | null;
  readonly turned: boolean;
  readonly direction: NavDirection | null;
  readonly peak: number;
  readonly along: number;
  readonly progress: number;
  readonly full: boolean;
  readonly inward: boolean;
};

const navOrigin = { x: 0, y: 0, t: 0 };
export const noNav: Navigation = {
  swipe: noSwipe, zone: "bottom", y: 0, bezel: 0, samples: [], scale: 1, anchor: navOrigin, pivot: navOrigin, settled: null,
  leg: null, turned: false, direction: null, peak: 0, along: 0, progress: 0, full: false, inward: false,
};

/** `bezel` is the output's lower edge: how deep a pull up from it is counts from there, as the launcher's does from the top. */
export function navDown(p: Navigation, zone: NavZone, x: number, y: number, t: number, scale: number, bezel: number = y): Navigation {
  const swipe = swipeDown(p.swipe, x, t);
  if (swipe.fingers > 1) return Object.assign({}, noNav, { swipe });
  const anchor = { x, y, t };
  return Object.assign({}, noNav, { swipe, zone, y, bezel, samples: [{ t, x: bezel - y }], scale, anchor, pivot: anchor });
}

export function navCancel(p: Navigation): Navigation {
  return Object.assign({}, noNav, { swipe: swipeCancel(p.swipe) });
}

/**
 * nothing the one finger does ends this. a wobble or a turn leaves it undecided,
 * a way that leads nowhere has no `progress`, and going back gives up what going
 * on had earned. `full`: letting go acts. `direction` can preview a destination
 * before the leg locks. `leg` survives ambiguity so EdgePull can keep its samples.
 */
export function navMove(p: Navigation, x: number, y: number, t: number, panelArmed = false): Navigation {
  if (p.swipe.fingers !== 1 || p.swipe.phase === "cancelled" || !Number.isFinite(x) || !Number.isFinite(y)) return p;

  // until there's a clear leg, try each new run from the last undecided
  // sample outside the slop. neither a diagonal nor a wrong axis commits us.
  const here = { x, y, t };
  let settled = p.settled;
  let anchor = settled ? p.anchor : p.pivot;
  let pivot = here;
  let advancing = false;
  let leg = settled ? p.leg : null;
  let peak = settled ? p.peak : 0;
  const samples = trackSample(p.samples, { t, x: p.bezel - y });
  let ambiguous = false;
  if (leg) {
    const upright = leg === "up" || leg === "down";
    const forward = (upright ? y - p.pivot.y : x - p.pivot.x) * (leg === "up" || leg === "left" ? -1 : 1);
    const across = Math.abs(upright ? x - p.pivot.x : y - p.pivot.y);
    const fromPanel = p.zone === "right" && leg === "left";
    // keep the sharper elbow for established panel handoffs. an early
    // vertical lock can still be the start of a slanted inward pull.
    const earlyPull = p.zone === "right" && upright && peak <= navStartSlop && x < p.pivot.x;
    const turn = across >= edgeSlop && edgeVertical(forward, across, p.zone === "bottom" || earlyPull ? navLeniency : undefined);
    const straightened = fromPanel && settled && Math.abs(y - settled.y) >= edgeSlop
      && edgeVertical(x - settled.x, y - settled.y, navLeniency) && edgeVertical(x - anchor.x, y - anchor.y, navLeniency);
    // the panel follows the finger both ways. measure drift from the last
    // full horizontal segment, including a retreat, not a single jittery step.
    const from = p.inward && settled ? settled : p.pivot;
    const drift = Math.abs(y - from.y);
    advancing = fromPanel ? edgeAxis(-Math.abs(x - from.x), drift) === "pull"
      : forward > 0 && edgeVertical(across, forward, navLeniency);
    const confirmed = !p.direction && forward >= edgeSlop && advancing;
    if (turn || straightened) {
      anchor = !turn && settled ? settled : p.pivot;
      settled = null;
      leg = null;
      peak = 0;
    } else {
      const sideways = across > Math.abs(forward);
      if (Math.max(across, Math.abs(forward)) < edgeSlop && (!p.direction || sideways)) pivot = p.pivot;
      // a sequence of tiny zigzags can lean farther than any one pivot.
      const leaning = p.inward && drift >= edgeSlop && drift > Math.abs(x - from.x);
      // of a swipe that isn't the center's, the cone alone decides.
      if (fromPanel && !confirmed && (!p.direction || (sideways && across >= edgeSlop) || leaning)) {
        ambiguous = !(p.inward && panelArmed && drift <= 2 * edgeSlop);
      }
    }
  }
  const dx = x - anchor.x;
  const dy = y - anchor.y;
  const axis = edgeAxis(dx, dy);
  const preview = !leg && axis === "wait";
  if (!leg) leg = Math.abs(dy) > Math.abs(dx) ? (dy < 0 ? "up" : "down") : (dx < 0 ? "left" : "right");
  const panel = p.zone === "right" && leg === "left";
  const vertical = leg === "up" || leg === "down";
  const along = (vertical ? dy : dx) * (leg === "up" || leg === "left" ? -1 : 1);
  const action = navAction(p.zone, leg);
  // all the way back: this finger sets out anew from there, any way.
  if (settled && !panel && along < launcherSlop) {
    const pivot = vertical ? { x, y: anchor.y, t } : { x: anchor.x, y, t };
    return navMove(Object.assign({}, p, { pivot, settled: null, leg: null, turned: true, direction: null, peak: 0, along: 0, progress: 0, full: false, inward: false }), x, y, t, panelArmed);
  }
  // a few pixels of jitter on a center pull shouldn't flash a workspace.
  const leniency = preview && p.zone === "right" ? 20 : navLeniency;
  // in from the left leads nowhere: a mistaken start, until it is far from where
  // it landed. back out, on any edge, is no way at all.
  const nowhere = p.zone === "left" && leg === "right" && Math.max(Math.abs(x - p.swipe.x), Math.abs(y - p.y)) > navStartSlop;
  const inCone = panel ? axis === "pull" : (action || nowhere) && along >= launcherSlop && edgeVertical(vertical ? dx : dy, along, leniency);
  const direction = !ambiguous && inCone ? leg : null;
  const distance = Math.hypot(dx, dy) * p.scale;
  const progress = action && direction && Number.isFinite(distance) && distance > 0 ? Math.min(1, distance / navDistance) : 0;
  if (preview) return Object.assign({}, p, { samples, leg: null, direction, progress, full: false });
  // a pull up is the launcher's: it also has to be as deep as that tears off.
  const enough = p.full && leg === p.leg && anchor === p.anchor ? navBack : 1;
  const full = progress >= enough && (action !== "toggle-overview" || navPulled(p.bezel - y) >= enough);

  if (direction && (!settled || advancing)) settled = here;
  const inward = panel && direction !== null;
  const turned = p.turned || anchor !== p.anchor;
  return Object.assign({}, p, {
    swipe: swipeDrag(p.swipe, x, 0, 0), samples, anchor, pivot, settled, leg, turned, direction,
    peak: Math.max(peak, along), along, progress, full, inward,
  });
}

/** `inward` permits a normal EdgePull release. only EdgePull decides whether the panel opens. */
export function navUp(p: Navigation, released: boolean, t: number, point?: { lastTimestamp: number; timestamp: number } | null): { nav: Navigation; action: NavAction | null; inward: boolean } {
  const single = released && p.swipe.fingers === 1;
  // a lift hook can have enough velocity to open a center by itself.
  // a turned pull must first earn a swipe; direct pulls keep their flick.
  const inward = single && p.inward && (!p.turned || p.along * p.scale >= navDistance);
  let acts = p.full;
  if (p.zone === "bottom" && p.direction === "up" && (acts || p.progress === 1)) {
    // thrown, as the launcher's. the event clock knows how long it had rested
    // even when the lift is delivered late.
    const last = p.samples[p.samples.length - 1]!;
    const at = point && point.lastTimestamp > 0 && point.timestamp >= point.lastTimestamp ? last.t + point.timestamp - point.lastTimestamp : t;
    acts = snapTarget(navPulled(last.x), flick(p.samples, at) / navTravel, acts ? navBack : 1) === 1;
  }
  const action = single && !inward && acts && p.direction ? navAction(p.zone, p.direction) : null;
  const swipe = swipeUp(p.swipe);
  return { nav: swipe.fingers ? Object.assign({}, noNav, { swipe }) : noNav, action, inward };
}
