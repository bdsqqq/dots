/**
 * who owns which part of an output (../docs/MATERIAL.md, "own space, not just
 * z"). the launcher, the control center and the notification center are
 * exclusive, latest open wins; notices hang on the right, float top left while
 * the control center owns the right, and park while the launcher owns focus or
 * the notification center owns the right (they are in it anyway). the volume OSD (osd.ts)
 * only shows while neither owns the screen.
 *
 * a surface captures the output as it maps (GlassBackdrop.qml), so it must not
 * map while the one it replaces is still on screen: the capture would
 * photograph its exit (`exitHolds` has the exception). `requestOwner` unmaps what leaves first
 * and holds the rest (`settling`) until the shell reports `settle`, a short
 * timer after the unmaps; then the new owner maps and notices remap in their
 * new slot with a fresh capture.
 *
 * pure: shell.qml keeps the state and runs the timer. build.ts bundles this
 * file into FrameLogic.js, so keep to syntax qml's engine runs.
 */

export type Owner = "none" | "launcher" | "controls" | "center";
/** where notices may map; `parked` keeps them alive but unmapped. */
export type NoticeSlot = "right" | "left" | "parked";

export type Surfaces = {
  /** the latest request. */
  readonly wanted: Owner;
  /** the owner whose window is mapped. */
  readonly granted: Owner;
  /** where notices map once nothing is moving. */
  readonly slot: NoticeSlot;
  /** notices are held unmapped while their slot changes. */
  readonly moving: boolean;
  /** waiting for unmapped surfaces to leave the screen before anything captures. */
  readonly settling: boolean;
};

/** what is on screen right now, read off the windows. */
export type Occupancy = {
  readonly noticesMapped: boolean;
  readonly osdMapped: boolean;
  /** the owner that is mapped, open or playing its exit; of two, the one that isn't the launcher (`exitHolds`). */
  readonly sliding?: Owner;
};

export const initialSurfaces: Surfaces = { wanted: "none", granted: "none", slot: "right", moving: false, settling: false };

export function noticeSlotFor(owner: Owner): NoticeSlot {
  if (owner === "launcher" || owner === "center") return "parked";
  if (owner === "controls") return "left";
  return "right";
}

/**
 * open (`open`) or close one owner. opening replaces the other owner; closing
 * an owner that isn't the latest request changes nothing. a surface asked for
 * again while it plays its exit is granted at once: nobody else has mapped (a
 * settle waits for its unmap), its capture is still its own and notices are
 * where it left them or on their way back unmapped, so it turns around with
 * the velocity it had.
 */
export function requestOwner(s: Surfaces, which: Exclude<Owner, "none">, open: boolean, occ: Occupancy): Surfaces {
  const wanted: Owner = open ? which : s.wanted === which ? "none" : s.wanted;
  if (wanted === which && s.granted === "none" && s.slot === noticeSlotFor(wanted) && occ.sliding === wanted && !occ.noticesMapped && !occ.osdMapped) {
    return { wanted, granted: wanted, slot: s.slot, moving: false, settling: false };
  }
  return plan(s, wanted, occ);
}

/** re-plan toward `wanted` from the current state. */
export function plan(s: Surfaces, wanted: Owner, occ: Occupancy): Surfaces {
  const slot = noticeSlotFor(wanted);
  if (wanted === s.granted && slot === s.slot && !s.moving && !s.settling) {
    return s.wanted === wanted ? s : { wanted, granted: s.granted, slot: s.slot, moving: s.moving, settling: s.settling };
  }
  const ownerLeaves = s.granted !== "none" && s.granted !== wanted;
  const noticesLeave = occ.noticesMapped && slot !== s.slot;
  const osdLeaves = wanted !== "none" && occ.osdMapped;
  if (s.settling || ownerLeaves || noticesLeave || osdLeaves) {
    return {
      wanted,
      granted: s.granted === wanted ? s.granted : "none",
      slot: s.slot,
      moving: s.moving || slot !== s.slot,
      settling: true,
    };
  }
  return { wanted, granted: wanted, slot, moving: false, settling: false };
}

/** the unmapped surfaces have left: map the latest request and the notices' new slot. */
export function settle(s: Surfaces): Surfaces {
  if (!s.settling) return s;
  return { wanted: s.wanted, granted: s.wanted, slot: noticeSlotFor(s.wanted), moving: false, settling: false };
}

/**
 * whether the next owner waits for `leaving`, still mapped, to play its exit.
 * not for the launcher's while the compositor keeps glass out of captures
 * (`hidden`): it takes no input and no keys from the moment it is closed, and
 * what comes maps over it.
 */
export function exitHolds(leaving: Owner, hidden: boolean): boolean {
  return leaving !== "none" && !(leaving === "launcher" && hidden);
}

/** the longest a settle waits for a closing surface to play its exit, ms. */
export const settleWatchdog = 1000;

/**
 * a settle tick, `waited` ms after the settle began: `grant` once no closing
 * surface is mapped, `wait` (tick again) while one still plays its exit, and
 * `force` past `settleWatchdog`: unmap the closing ones, then grant. so a
 * surface whose unmapped() never comes (its screen left mid-exit) can't hold
 * the next owner off the screen.
 */
export function settleAction(closingMapped: boolean, waited: number): "grant" | "wait" | "force" {
  if (!closingMapped) return "grant";
  return waited >= settleWatchdog ? "force" : "wait";
}

/**
 * what a volume change does now: `show`, `defer` (retry after the settle; a
 * fresh change, not a replay) or `drop` (an owner holds the screen; never
 * replayed later).
 */
export function osdAction(s: Surfaces): "show" | "defer" | "drop" {
  if (s.wanted !== "none") return "drop";
  if (s.settling || s.granted !== "none") return "defer";
  return "show";
}

/** how one output shows notices: its slot, or parked where the left slot can't fit. */
export function noticeMode(s: Surfaces, fitsLeft: boolean): NoticeSlot {
  if (s.slot === "left" && !fitsLeft) return "parked";
  return s.slot;
}

import type { Size } from "./glass.ts";

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** a rect grown by `d` on every side: a surface's reserved bounds including its shadow. */
export function inflate(r: Rect, d: number): Rect {
  return { x: r.x - d, y: r.y - d, width: r.width + d * 2, height: r.height + d * 2 };
}

/** overlap with positive area; touching edges are disjoint. */
export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * whether a floating stack `width` wide fits left of a control center
 * `controlsWidth` wide, `gap` clear of the screen edge and of the panel.
 */
export function fitsLeft(outputWidth: number, controlsWidth: number, width: number, gap = 16): boolean {
  return gap + width + gap <= outputWidth - controlsWidth;
}

/**
 * the tallest a notice stack whose top-left is (x, top), `width` wide, may
 * grow: down to `limit`, or to `gap` above `reserve` (the OSD's bounds) when
 * the two would share columns. they coexist only while disjoint. a reserve
 * that starts above the stack is `stackTop`'s, not this one's.
 */
export function stackMaxHeight(x: number, top: number, width: number, limit: number, reserve: Rect | null, gap = 8): number {
  let bottom = limit;
  if (reserve && reserve.y > top && x < reserve.x + reserve.width && reserve.x < x + width) {
    bottom = Math.min(bottom, reserve.y - gap);
  }
  return Math.max(0, bottom - top);
}

/**
 * where a stack that would start at `top` starts as it maps: under `reserve`
 * when that stands in its columns and leaves less than `room` above itself.
 */
export function stackTop(x: number, top: number, width: number, room: number, reserve: Rect | null, gap = 8): number {
  if (!reserve || x >= reserve.x + reserve.width || reserve.x >= x + width) return top;
  if (reserve.y - gap - top >= room || reserve.y + reserve.height + gap <= top) return top;
  return reserve.y + reserve.height + gap;
}

/**
 * the notice window stays mapped after its last row leaves (`lingering`) so
 * the exit can play out. an arrival or parking ends the linger: a parked
 * stack has nothing to play out, and a linger left set across a park would
 * remap an empty window on release.
 */
export type LingerEvent = "arrive" | "empty" | "park" | "elapsed";
export function lingerStep(lingering: boolean, event: LingerEvent, parked: boolean): { lingering: boolean; timer: "start" | "stop" } {
  if (event === "empty" && !parked) return { lingering: true, timer: "start" };
  if (event === "elapsed") return { lingering: false, timer: "stop" };
  if (event === "empty") return { lingering, timer: "stop" };
  return { lingering: false, timer: "stop" };
}

/** whether the notice window maps: rows, or an exit still playing, and not parked. */
export function noticeMapped(rows: number, lingering: boolean, parked: boolean): boolean {
  return !parked && (rows > 0 || lingering);
}

/**
 * the reserve a mapped stack honours: the live one, else the one present when
 * it mapped. its capture froze whatever stood there, so it must not grow over
 * that spot until it remaps.
 */
export function stackReserve(live: Rect | null, atMap: Rect | null): Rect | null {
  return live ?? atMap;
}

/**
 * a notice's expiry left after running from `startedAt` until `now` (ms).
 * parking pauses it here; resuming runs only what's left, so handoffs never
 * extend a notice.
 */
export function expiryLeft(remaining: number, startedAt: number, now: number): number {
  return Math.max(0, remaining - Math.max(0, now - startedAt));
}

/**
 * a notice's expiry clock, owned by its notice rather than whatever draws it:
 * `remaining` ms left as of `since`, running unless `since` is null (parked).
 * scrolling a row out of the list's cache destroys its view, never this.
 */
export interface ExpiryClock {
  readonly remaining: number;
  readonly since: number | null;
}

export function startExpiry(ms: number, now: number): ExpiryClock {
  return { remaining: ms, since: now };
}

/** park: freeze what's left. pausing a paused clock changes nothing. */
export function pauseExpiry(c: ExpiryClock, now: number): ExpiryClock {
  return c.since === null ? c : { remaining: expiryLeft(c.remaining, c.since, now), since: null };
}

/** resume with only what was left. */
export function resumeExpiry(c: ExpiryClock, now: number): ExpiryClock {
  return c.since === null ? { remaining: c.remaining, since: now } : c;
}

/** ms until it expires at `now`, or null while parked. */
export function expiryDue(c: ExpiryClock, now: number): number | null {
  return c.since === null ? null : expiryLeft(c.remaining, c.since, now);
}

/** `rects` without what `holes` cover: a rect a hole reaches into is split into what is left around it. */
export function cutRects(rects: readonly Rect[], holes: readonly Rect[]): Rect[] {
  let out = rects.slice();
  for (const h of holes) {
    const next: Rect[] = [];
    for (const r of out) {
      const left = Math.max(r.x, h.x);
      const top = Math.max(r.y, h.y);
      const right = Math.min(r.x + r.width, h.x + h.width);
      const bottom = Math.min(r.y + r.height, h.y + h.height);
      if (right <= left || bottom <= top) {
        next.push(r);
        continue;
      }
      if (top > r.y) next.push({ x: r.x, y: r.y, width: r.width, height: top - r.y });
      if (left > r.x) next.push({ x: r.x, y: top, width: left - r.x, height: bottom - top });
      if (right < r.x + r.width) next.push({ x: right, y: top, width: r.x + r.width - right, height: bottom - top });
      if (bottom < r.y + r.height) next.push({ x: r.x, y: bottom, width: r.width, height: r.y + r.height - bottom });
    }
    out = next;
  }
  return out;
}
