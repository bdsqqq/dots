import { edgeAxis, edgeSlop, edgeVertical } from "./edge.ts";
import { noSwipe, swipeCancel, swipeDown, swipeDrag, swipeUp, type Swipe } from "./fluid.ts";

// the former one-finger bindings measured straight-line travel in panel pixels,
// not the logical scene coordinates Fingers.qml reports.
const navDistance = 50;
export const navTimeoutMs = 1500;

type NavZone = "left" | "right" | "bottom";
type NavDirection = "up" | "down" | "left" | "right";

function navAction(zone: NavZone, direction: NavDirection) {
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
  readonly direction: NavDirection | null;
  readonly peak: number;
  readonly progress: number;
};

export const noNav: Navigation = { swipe: noSwipe, zone: "bottom", y: 0, scale: 1, direction: null, peak: 0, progress: 0 };

export function navDown(p: Navigation, zone: NavZone, x: number, y: number, t: number, scale: number): Navigation {
  const swipe = swipeDown(p.swipe, x, t);
  if (swipe.fingers > 1) return Object.assign({}, noNav, { swipe });
  return { swipe, zone, y, scale, direction: null, peak: 0, progress: 0 };
}

export function navCancel(p: Navigation): Navigation {
  return Object.assign({}, noNav, { swipe: swipeCancel(p.swipe) });
}

export function navMove(p: Navigation, x: number, y: number, t: number): Navigation {
  if (p.swipe.fingers !== 1 || p.swipe.phase === "cancelled") return p;
  const dx = x - p.swipe.x;
  const dy = y - p.y;
  const elapsed = t - p.swipe.t;
  if (!(elapsed >= 0 && elapsed < navTimeoutMs) || !Number.isFinite(dx) || !Number.isFinite(dy)) return navCancel(p);

  // share the right strip's lock: even an inward tie belongs to notifications.
  const axis = edgeAxis(dx, dy);
  if (!p.direction && axis === "wait") return p;
  if (p.zone === "right" && axis === "pull") return navCancel(p);
  const vertical = Math.abs(dy) > Math.abs(dx);
  const direction = vertical ? (dy < 0 ? "up" : "down") : (dx < 0 ? "left" : "right");
  const along = Math.abs(vertical ? dy : dx);
  // a deliberate retreat cancels even if the finger is still past the threshold.
  if (!navAction(p.zone, direction) || (p.direction && p.direction !== direction) || p.peak - along >= edgeSlop) return navCancel(p);

  const inCone = vertical ? edgeVertical(dx, dy) : edgeVertical(dy, dx);
  const distance = Math.hypot(dx, dy) * p.scale;
  const progress = inCone && Number.isFinite(distance) && distance > 0 ? Math.min(1, distance / navDistance) : 0;
  return { swipe: swipeDrag(p.swipe, x, 0, 0), zone: p.zone, y: p.y, scale: p.scale, direction, peak: Math.max(p.peak, along), progress };
}

/** wl_touch.up has no coordinates. use the last move and, when available, the event clock rather than delivery delay. */
export function navUp(p: Navigation, released: boolean, t: number, point?: { pressTimestamp: number; timestamp: number } | null): { nav: Navigation; action: NavAction | null } {
  const elapsed = point && point.pressTimestamp > 0 && point.timestamp >= point.pressTimestamp
    ? point.timestamp - point.pressTimestamp : t - p.swipe.t;
  const action = released && p.swipe.fingers === 1 && p.direction && p.progress === 1 && elapsed >= 0 && elapsed < navTimeoutMs
    ? navAction(p.zone, p.direction) : null;
  const swipe = swipeUp(p.swipe);
  return { nav: swipe.fingers ? Object.assign({}, noNav, { swipe }) : noNav, action };
}
