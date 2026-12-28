import { edgeAxis, edgeSlop, edgeVertical, launcherSlop, lisgdEdge } from "./edge.ts";
import { noSwipe, swipeCancel, swipeDown, swipeDrag, swipeUp, type Swipe } from "./fluid.ts";

// the former one-finger bindings measured straight-line travel in panel pixels,
// not the logical scene coordinates Fingers.qml reports.
const navDistance = 50;
export const navTimeoutMs = 1500;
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

export type NavAction = NonNullable<ReturnType<typeof navAction>>;
export type Navigation = {
  readonly swipe: Swipe;
  readonly zone: NavZone;
  readonly y: number;
  readonly scale: number;
  readonly anchor: NavPoint;
  readonly pivot: NavPoint;
  readonly settled: NavPoint | null;
  readonly leg: NavDirection | null;
  readonly legTime: number;
  readonly turned: boolean;
  readonly direction: NavDirection | null;
  readonly peak: number;
  readonly along: number;
  readonly progress: number;
  readonly inward: boolean;
};

const navOrigin = { x: 0, y: 0, t: 0 };
export const noNav: Navigation = {
  swipe: noSwipe, zone: "bottom", y: 0, scale: 1, anchor: navOrigin, pivot: navOrigin, settled: null,
  leg: null, legTime: 0, turned: false, direction: null, peak: 0, along: 0, progress: 0, inward: false,
};

export function navDown(p: Navigation, zone: NavZone, x: number, y: number, t: number, scale: number): Navigation {
  const swipe = swipeDown(p.swipe, x, t);
  if (swipe.fingers > 1) return Object.assign({}, noNav, { swipe });
  const anchor = { x, y, t };
  return Object.assign({}, noNav, { swipe, zone, y, scale, anchor, pivot: anchor, legTime: t });
}

export function navCancel(p: Navigation): Navigation {
  return Object.assign({}, noNav, { swipe: swipeCancel(p.swipe) });
}

/** `direction` can preview a destination before the leg locks. `leg` survives ambiguity so EdgePull can keep its samples. */
export function navMove(p: Navigation, x: number, y: number, t: number, panelArmed = false): Navigation {
  if (p.swipe.fingers !== 1 || p.swipe.phase === "cancelled") return p;
  if (!(t >= p.legTime) || !Number.isFinite(x) || !Number.isFinite(y)) return navCancel(p);

  // until there's a clear leg, try each new run from the last undecided
  // sample outside the slop. neither a diagonal nor a wrong axis commits us.
  const here = { x, y, t };
  let settled = p.settled;
  let anchor = settled ? p.anchor : p.pivot;
  let pivot = here;
  let advancing = false;
  let leg = settled ? p.leg : null;
  let peak = settled ? p.peak : 0;
  let legTime = p.legTime;
  let ambiguous = false;
  if (leg && p.zone !== "left") {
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
      if (fromPanel) legTime = t;
      anchor = !turn && settled ? settled : p.pivot;
      settled = null;
      leg = null;
      peak = 0;
    } else {
      const sideways = across > Math.abs(forward);
      if (Math.max(across, Math.abs(forward)) < edgeSlop && (!p.direction || sideways)) pivot = p.pivot;
      // a sequence of tiny zigzags can lean farther than any one pivot.
      const leaning = p.inward && drift >= edgeSlop && drift > Math.abs(x - from.x);
      if (!confirmed && (!p.direction || (sideways && across >= edgeSlop) || leaning)) {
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
  if (!panel && !action && (p.settled || Math.max(Math.abs(x - p.swipe.x), Math.abs(y - p.y)) > navStartSlop)) return navCancel(p);
  // a few pixels of jitter on a center pull shouldn't flash a workspace.
  const leniency = preview && p.zone === "right" ? 20 : navLeniency;
  const inCone = panel ? axis === "pull" : action && along >= launcherSlop && edgeVertical(vertical ? dx : dy, along, leniency);
  const direction = !ambiguous && inCone ? leg : null;
  const distance = Math.hypot(dx, dy) * p.scale;
  const progress = !panel && direction && Number.isFinite(distance) && distance > 0 ? Math.min(1, distance / navDistance) : 0;
  if (preview) return Object.assign({}, p, { direction, progress });
  if (!panel && (t - legTime >= navTimeoutMs || peak - along >= edgeSlop)) return navCancel(p);

  if (direction && (!settled || advancing)) settled = here;
  const inward = panel && direction !== null;
  const turned = p.turned || anchor !== p.anchor;
  return Object.assign({}, p, {
    swipe: swipeDrag(p.swipe, x, 0, 0), anchor, pivot, settled, leg, legTime, turned, direction,
    peak: Math.max(peak, along), along, progress, inward,
  });
}

/** `inward` permits a normal EdgePull release. only EdgePull decides whether the panel opens. */
export function navUp(p: Navigation, released: boolean, t: number, point?: { pressTimestamp: number; timestamp: number } | null): { nav: Navigation; action: NavAction | null; inward: boolean } {
  const single = released && p.swipe.fingers === 1;
  // a lift hook can have enough velocity to open a center by itself.
  // a turned pull must first earn a swipe; direct pulls keep their flick.
  const inward = single && p.inward && (!p.turned || p.along * p.scale >= navDistance);
  // the event clock knows the first press, never the end of a center hold.
  const elapsed = p.legTime === p.swipe.t && point && point.pressTimestamp > 0 && point.timestamp >= point.pressTimestamp
    ? point.timestamp - point.pressTimestamp : t - p.legTime;
  const action = single && !inward && p.settled && p.direction && p.progress === 1 && elapsed >= 0 && elapsed < navTimeoutMs
    ? navAction(p.zone, p.direction) : null;
  const swipe = swipeUp(p.swipe);
  return { nav: swipe.fingers ? Object.assign({}, noNav, { swipe }) : noNav, action, inward };
}
