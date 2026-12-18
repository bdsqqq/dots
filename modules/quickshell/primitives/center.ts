/**
 * the notification center (../NotificationCenter.qml): a full-height column on
 * the right over a progressive edge blur, like macOS's. pure, so qml runs the
 * same code the tests do: build.ts bundles this file into FrameLogic.js; keep
 * to syntax qml's engine runs (no object spread, no Array.flat/at).
 *
 * the backdrop: one pass over the live capture (GlassBackdrop) across a band
 * `band` px wide at the right bezel. t = distance from the right edge / band;
 * s = S(1 − t) × progress; blur radius = edgeBlurMax × s and the rgb is
 * darkened by edgeVeilMax × s. at the bezel the backdrop is soft and dim, at
 * the band's inner edge untouched. ./shaders/edgeblur.frag mirrors edgeAt.
 */

import { groupSlots } from "./stack.ts";

/** blur radius at the bezel, logical px. */
export const edgeBlurMax = 28;
/** darkening at the bezel: rgb × (1 − this). light ink reads on it. */
export const edgeVeilMax = 0.38;
/** the band reaches this far past the column's inner edge. */
export const edgeFadePast = 160;

/** S(t) = u²(3 − 2u), u = clamp(t, 0, 1); the curve scrolledge.ts and stack.ts use. */
function centerSmooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

export interface EdgeSample {
  /** 0..1 at this pixel. */
  readonly strength: number;
  /** blur radius, logical px. */
  readonly radius: number;
  /** rgb darkening, 0..1. */
  readonly veil: number;
}

/** the edge effect `distance` px in from the right bezel, in a band `band` wide, at `progress` (0 closed, 1 open). */
export function edgeAt(distance: number, band: number, progress: number): EdgeSample {
  if (!(band > 0) || !(progress > 0)) return { strength: 0, radius: 0, veil: 0 };
  const t = Math.max(0, distance) / band;
  const s = centerSmooth(1 - t) * Math.min(1, progress);
  return { strength: s, radius: edgeBlurMax * s, veil: edgeVeilMax * s };
}

/** the band for an output `outputWidth` wide and a column `columnWidth` wide (its margins included): never wider than the output. */
export function edgeBand(outputWidth: number, columnWidth: number): number {
  return Math.max(0, Math.min(outputWidth, columnWidth + edgeFadePast));
}

/** the column's x offset while sliding in from the right: `travel` px out at 0, home at 1; a drag `dx` (≥ 0, toward the bezel) adds to it. */
export function slideOffset(progress: number, travel: number, dx: number): number {
  return (1 - Math.min(1, Math.max(0, progress))) * travel + Math.max(0, dx);
}

/** the cards materialize as the column lands: 0 until half way, then up to 1. */
export function cardProgress(progress: number): number {
  return centerSmooth((progress - 0.5) / 0.5);
}

/** a drag toward the bezel closes past a third of the column or on a flick (px/s); anything else springs back. */
export function swipeCloses(dx: number, velocity: number, width: number): boolean {
  return dx > width / 3 || (velocity > 600 && dx > 16);
}

/**
 * history order: newest first, each group contiguous at its newest member's
 * place. `keys` are the entries' group keys, newest first; returns their
 * indices in display order.
 */
export function centerOrder(keys: readonly string[]): number[] {
  const groups: string[] = [];
  const members: Record<string, number[]> = Object.create(null);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    if (!members[k]) {
      members[k] = [];
      groups.push(k);
    }
    (members[k] as number[]).push(i);
  }
  let out: number[] = [];
  for (const k of groups) out = out.concat(members[k] as number[]);
  return out;
}

/** history keeps at most this many; the oldest go first. */
export const historyLimit = 100;

/**
 * a history entry's place after a record: the index of the entry it replaces
 * (the same live notification, or the same server id), or −1 for a new one.
 * entries keep the live notification as `live` (null once detached).
 */
export function historyMatch(entries: readonly { readonly live: unknown; readonly id: number }[], live: unknown, id: number): number {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as { readonly live: unknown; readonly id: number };
    if ((live && e.live === live) || (id > 0 && e.id === id)) return i;
  }
  return -1;
}

/**
 * the swipe's displacement after a DragHandler update: `translation` while
 * `active`, else the last tracked value. qt zeroes the axes (and emits
 * translationChanged) with `active` already false, before activeChanged, so
 * the release must read what was tracked, never translation.
 */
export function swipeTrack(active: boolean, translation: number, previous: number): number {
  return active ? Math.max(0, translation) : previous;
}

export type ModelOp =
  | { readonly op: "remove"; readonly at: number }
  | { readonly op: "insert"; readonly at: number; readonly id: number }
  | { readonly op: "move"; readonly from: number; readonly to: number };

/**
 * the ListModel ops (remove, then insert/move, applied in order) that turn
 * the rows `before` into `after` (unique ids each), so the list keeps its
 * delegates and its scroll: a dismissal is one remove, an arrival one insert,
 * a replacement one move.
 */
export function modelOps(before: readonly number[], after: readonly number[]): ModelOp[] {
  const ops: ModelOp[] = [];
  const keep: Record<string, true> = Object.create(null);
  for (const id of after) keep[id] = true;
  const cur = before.slice();
  for (let i = cur.length - 1; i >= 0; i--) {
    if (keep[cur[i] as number]) continue;
    ops.push({ op: "remove", at: i });
    cur.splice(i, 1);
  }
  for (let i = 0; i < after.length; i++) {
    const id = after[i] as number;
    if (cur[i] === id) continue;
    const j = cur.indexOf(id, i + 1);
    if (j < 0) {
      ops.push({ op: "insert", at: i, id: id });
      cur.splice(i, 0, id);
    } else {
      ops.push({ op: "move", from: j, to: i });
      cur.splice(j, 1);
      cur.splice(i, 0, id);
    }
  }
  return ops;
}

/**
 * which rows (`before`, in list order) may hold the scroll through a change
 * to `after`: rows that stay, shown before and after (a group that collapses
 * hides all but its front), and that modelOps doesn't move (a group pulled to
 * the top by an arrival). the center's stableAfterArrival (stack.ts), for any
 * change, not only an arrival at the top.
 */
export function holdStable(
  before: readonly { readonly id: number; readonly key: string }[],
  after: readonly { readonly id: number; readonly key: string }[],
  expanded: Readonly<Record<string, boolean>>,
): boolean[] {
  const shownBefore = groupSlots(before.map((r) => r.key), expanded).map((s) => s.shown);
  const shownAfter: Record<string, boolean> = Object.create(null);
  groupSlots(after.map((r) => r.key), expanded).forEach((s, i) => {
    shownAfter[after[i]!.id] = s.shown;
  });
  const ids = before.map((r) => r.id);
  const moved: Record<string, true> = Object.create(null);
  const cur = ids.filter((id) => id in shownAfter);
  for (const o of modelOps(ids, after.map((r) => r.id))) {
    if (o.op === "move") moved[cur[o.from]!] = true;
    // replay on the survivors so `from` reads the right id.
    if (o.op === "insert") cur.splice(o.at, 0, o.id);
    else if (o.op === "move") cur.splice(o.to, 0, cur.splice(o.from, 1)[0]!);
  }
  return before.map((r, i) => r.id in shownAfter && !moved[r.id] && shownBefore[i]! && shownAfter[r.id]!);
}
