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
 * the bar uses the same pass from the top bezel (barBand, barVeilMax).
 */
import { resist, unresist } from "./fluid.ts";

import { groupSlots, type GroupSlot } from "./stack.ts";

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

/**
 * the edge effect `distance` px in from the bezel, in a band `band` wide, at
 * `progress` (0 closed, 1 open). `blurMax` and `veilMax` default to the
 * center's; the bar passes its own (barBlurMax, barVeilMax).
 */
export function edgeAt(distance: number, band: number, progress: number, blurMax: number = edgeBlurMax, veilMax: number = edgeVeilMax): EdgeSample {
  if (!(band > 0) || !(progress > 0)) return { strength: 0, radius: 0, veil: 0 };
  const t = Math.max(0, distance) / band;
  const s = centerSmooth(1 - t) * Math.min(1, progress);
  return { strength: s, radius: blurMax * s, veil: veilMax * s };
}

/** the band for an output `outputWidth` wide and a column `columnWidth` wide (its margins included): never wider than the output. */
export function edgeBand(outputWidth: number, columnWidth: number): number {
  return Math.max(0, Math.min(outputWidth, columnWidth + edgeFadePast));
}

/**
 * the bar (../Bar.qml) floats over windows on the same pass, turned to the top
 * bezel (edgeblur.frag `edge` 1): strongest at the top edge, gone barFadePast
 * px below the bar's bottom so the fade has no band edge. the bar's band is
 * short, so its veil is deeper than the center's: light ink at mid-bar keeps
 * ≈ 5:1 over a white window (S(2/3) ≈ .74 of barVeilMax there).
 */
export const barBlurMax = 24;
export const barVeilMax = 0.8;
export const barFadePast = 16;

/** the bar's band, from the top bezel: its height plus the fade past it. */
export function barBand(barHeight: number): number {
  return Math.max(0, barHeight) + barFadePast;
}

/**
 * what passes under the bar goes out of sight over these px, centred on its
 * strip's lower edge: a panel above the bar fades over them (UnderBar.qml),
 * and the bar over a panel gives way to it (edgeblur.frag `under`), so neither
 * ends in a line. a panel at rest starts at their end (Tokens space2).
 */
export const barUnder = 16;

/** how much of a panel shows `y` px below the bezel, the strip's lower edge at `strip`. shaders/underbar.frag and edgeblur.frag mirror it. */
export function underBar(y: number, strip: number): number {
  return centerSmooth((y - strip) / barUnder + 0.5);
}

/** limit both spring and finger past home in pixels, without changing the position a regrab inherits. */
export function slideOffset(position: number, travel: number): number {
  const offset = (1 - position) * travel;
  // the bar and launcher already fit their whole drag band inside the limit.
  const limit = 32;
  if (offset >= 0 || travel * 0.3 <= limit) return offset;
  return offset / (1 - offset / limit);
}

/** the column's travel, as a fraction, that a slow drag out must cover to close it. */
export const centerDismiss = 1 / 3;

/**
 * the column's position under a drag of `dx` px (> 0 toward the bezel) that
 * took it at `from`: 1:1 on the way out, rubber-banded left of home, at most
 * .3 in position units before slideOffset. `from` taken past home is
 * already resisted: at dx 0 it stays put.
 */
export function dragPosition(from: number, dx: number, travel: number): number {
  return resist(unresist(from, -Infinity, 1, 0.3) - dx / travel, -Infinity, 1, 0.3);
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
 * hides all but its front), outside a displaced group. a group is displaced
 * when its membership changed (an arrival or a dismissal moves its newest
 * member, so its place) and its place among the unchanged groups changed with
 * it: an arrival pulls it to the top, dismissing its newest sends it down.
 * every other row only shifts by what the displaced group took or left, so it
 * holds. the center's stableAfterArrival (stack.ts), for any change.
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
  // each group's members as an id list, and the groups in list order.
  const members = (rows: readonly { readonly id: number; readonly key: string }[]) => {
    const m: Record<string, string> = Object.create(null);
    const order: string[] = [];
    for (const r of rows) {
      if (m[r.key] === undefined) {
        m[r.key] = "";
        order.push(r.key);
      }
      m[r.key] += r.id + ",";
    }
    return { m: m, order: order };
  };
  const b = members(before);
  const a = members(after);
  const changed = (k: string) => b.m[k] !== a.m[k];
  // k's index among the unchanged groups plus k itself.
  const place = (order: readonly string[], k: string) => order.filter((g) => g === k || (!changed(g) && a.m[g] !== undefined)).indexOf(k);
  const displaced: Record<string, boolean> = Object.create(null);
  for (const k of b.order) displaced[k] = changed(k) && a.m[k] !== undefined && place(b.order, k) !== place(a.order, k);
  return before.map((r, i) => r.id in shownAfter && !displaced[r.key] && shownBefore[i]! && shownAfter[r.id]!);
}

/** a `ModelOp`, or a run of them ListModel does in one go. */
export type ModelRun =
  | { readonly op: "remove"; readonly at: number; readonly count: number }
  | { readonly op: "insert"; readonly at: number; readonly ids: readonly number[] }
  | { readonly op: "move"; readonly from: number; readonly to: number };

/** `ops` with neighbouring removes, and neighbouring inserts, as one. */
export function modelRuns(ops: readonly ModelOp[]): ModelRun[] {
  const out: ModelRun[] = [];
  for (const o of ops) {
    const was = out[out.length - 1];
    if (o.op === "remove" && was?.op === "remove" && (o.at === was.at || o.at === was.at - 1)) out[out.length - 1] = { op: "remove", at: o.at, count: was.count + 1 };
    else if (o.op === "insert" && was?.op === "insert" && o.at === was.at + was.ids.length) out[out.length - 1] = { op: "insert", at: was.at, ids: was.ids.concat([o.id]) };
    else if (o.op === "remove") out.push({ op: "remove", at: o.at, count: 1 });
    else if (o.op === "insert") out.push({ op: "insert", at: o.at, ids: [o.id] });
    else out.push(o);
  }
  return out;
}

interface CenterRow {
  readonly id: number;
  readonly key: string;
}

/** a row's group slot, and whether a gap follows it (any but the last card). */
export interface CenterPlace {
  readonly slot: GroupSlot;
  readonly spaced: boolean;
}

/** a row past the end of the last list. */
export const plainPlace: CenterPlace = { slot: { key: "", pos: 0, size: 1, collapsed: false, shown: true, header: false }, spaced: false };

/** whether a row in place `a` keeps its height in `b`. */
export function samePlace(a: CenterPlace, b: CenterPlace | undefined): boolean {
  return !!b && a.spaced === b.spaced && a.slot.shown === b.slot.shown && a.slot.header === b.slot.header && a.slot.collapsed === b.slot.collapsed;
}

export interface CenterSync {
  /** entries came, went or moved; else only groups opened or closed. */
  readonly changed: boolean;
  readonly slots: GroupSlot[];
  /** without a row, about to show: they get one first, to open from. */
  readonly opening: number[];
  /** the same, past the first `most`: theirs comes once these have opened a little. */
  readonly late: number[];
  /** the ids with a row after: every card but the late ones, and what is still closing. */
  readonly list: number[];
  /** each row's place, by id. */
  readonly places: Record<string, CenterPlace>;
  /** each row's while the list changes: the one its index had. an arrival's height starts there. */
  readonly from: Record<string, CenterPlace>;
  /** holdStable, by id. */
  readonly stable: Record<string, boolean>;
}

/**
 * the list's change from `before` (with its `slots`) to `after`, when the
 * ids `listed` have a row. `standing` are the rows that take up room: hidden,
 * they stay until they have closed; null while unmapped, where nothing moves.
 * `waiting` were late before and have no row yet.
 */
export function centerSync(
  before: readonly CenterRow[],
  slots: readonly GroupSlot[],
  after: readonly CenterRow[],
  expanded: Readonly<Record<string, boolean>>,
  listed: readonly number[],
  standing: readonly number[] | null,
  waiting: readonly number[],
  most: number,
): CenterSync {
  const now = groupSlots(after.map((r) => r.key), expanded);
  const places: Record<string, CenterPlace> = Object.create(null);
  const from: Record<string, CenterPlace> = Object.create(null);
  const stable: Record<string, boolean> = Object.create(null);
  const last = now.map((s) => s.shown).lastIndexOf(true);
  const lastBefore = slots.map((s) => s.shown).lastIndexOf(true);
  after.forEach((r, i) => {
    places[r.id] = { slot: now[i]!, spaced: i < last };
    const s = slots[i];
    from[r.id] = s ? { slot: s, spaced: i < lastBefore } : plainPlace;
  });
  holdStable(before, after, expanded).forEach((s, i) => {
    stable[before[i]!.id] = s;
  });
  const known = before.map((r) => r.id);
  const coming = standing ? after.filter((r, i) => now[i]!.shown && known.includes(r.id) && !listed.includes(r.id) && !waiting.includes(r.id)).map((r) => r.id) : [];
  const late = coming.slice(most);
  const list = after
    .filter((r, i) => (now[i]!.shown ? !standing || !(late.includes(r.id) || waiting.includes(r.id)) : !!standing && standing.includes(r.id)))
    .map((r) => r.id);
  const changed = known.length !== after.length || after.some((r, i) => r.id !== known[i]);
  return { changed: changed, slots: now, opening: coming.slice(0, most), late: late, list: list, places: places, from: from, stable: stable };
}

/**
 * two bands in one pass (./shaders/edgeblur.frag): the right band and the
 * bar's top band; the larger radius and the larger darkening win, so where
 * the center covers the bar it redraws the bar's own blur, no double tint.
 */
export function edgeMix(a: EdgeSample, b: EdgeSample): EdgeSample {
  return { strength: Math.max(a.strength, b.strength), radius: Math.max(a.radius, b.radius), veil: Math.max(a.veil, b.veil) };
}

/**
 * the bar's top band over a fullscreen window (../Bar.qml): its capture is
 * frozen there, so the pass draws no captured pixels, only the darkening as
 * translucent black, and the window shows through live. premultiplied rgba,
 * one channel since rgb is 0: the alpha at `distance` px below the top bezel.
 * live, the pass's alpha is the capture's (opaque).
 */
export function veilAlpha(distance: number, band: number, veilMax: number = barVeilMax): number {
  return edgeAt(distance, band, 1, 0, veilMax).veil;
}

/**
 * the center below the bar's strip while the bar is a veil (a fullscreen
 * window, veilAlpha): above the strip the bar shows the live window under its
 * veil, below it the center's captured blur, so a hard step there would read
 * as a seam. inside the center's band the bar hands that seam to the center
 * (it draws nothing there, ./shaders/edgeveil.frag `handoffBelow`), so the
 * stacking order no longer matters, and the center fades from the live window
 * to its blur over the bar's fade (the barFadePast px between the strip and
 * the bar's band end) along the bar's own ramp: the weight is how much of the
 * bar's veil at the strip (`stripVeil`) has faded by this row (`barVeil`),
 * 0 at the strip, 1 at the band's end. ./shaders/edgeblur.frag `seamFade`.
 */
export function seamWeight(barVeil: number, stripVeil: number): number {
  if (!(stripVeil > 0)) return 1;
  return Math.min(1, Math.max(0, 1 - barVeil / stripVeil));
}

/**
 * the center's premultiplied pixel in the seam: one lerp at weight k
 * (seamWeight) from the live window darkened as at the strip, by the larger
 * of the right band's `rightVeil` and the bar's `stripVeil`, to its blurred
 * capture darkened by the right band alone (the bar's band ends with the
 * fade). the captured part is rgb; the window's part is what the alpha lets
 * through. at the band's inner edge (rightVeil 0, nothing blurred) it is the
 * bar's veil beside it, 1 − barVeil, row for row.
 */
export function seamLayer(blurred: number, rightVeil: number, barVeil: number, stripVeil: number): { readonly rgb: number; readonly alpha: number } {
  const k = seamWeight(barVeil, stripVeil);
  const v0 = Math.max(rightVeil, stripVeil);
  return { rgb: k * (1 - rightVeil) * blurred, alpha: 1 - (1 - k) * (1 - v0) };
}

/**
 * what shows at one channel over the live window `window`: the center's layer
 * (seamLayer) and the bar's, translucent black of `barAlpha` (0: handed off,
 * what the bar draws in the center's band below its strip). niri stacks
 * overlay surfaces by map order, so either may be on top (`centerOnTop`).
 */
export function seamComposite(window: number, blurred: number, rightVeil: number, barVeil: number, stripVeil: number, centerOnTop: boolean = true, barAlpha: number = 0): number {
  const layer = seamLayer(blurred, rightVeil, barVeil, stripVeil);
  if (centerOnTop) return layer.rgb + (1 - layer.alpha) * (1 - barAlpha) * window;
  return (1 - barAlpha) * (layer.rgb + (1 - layer.alpha) * window);
}

/**
 * the center's black fallback (no capture by the deadline,
 * ./shaders/edgeveil.frag): the same lerp with the window in place of the
 * blur, as translucent black of this alpha.
 */
export function seamFallback(rightVeil: number, barVeil: number, stripVeil: number): number {
  const k = seamWeight(barVeil, stripVeil);
  return 1 - (1 - k) * (1 - Math.max(rightVeil, stripVeil)) - k * (1 - rightVeil);
}

/**
 * how much of the bezel covers the point (x, y) on an output w × h with
 * corners of `radius` (../ScreenCorners.qml): 0 inside the rounded rect, 1
 * past a corner's arc, a one-physical-px ramp across it (`scale` px per
 * logical px). ./shaders/edgeblur.frag cornerCover mirrors this, so the blur
 * leaves the cutouts pure black.
 */
export function cornerCover(x: number, y: number, w: number, h: number, radius: number, scale: number = 1): number {
  if (!(radius > 0)) return 0;
  // a fractional scale can leave the output's last pixel centred past its
  // logical edge: that pixel is not the bezel.
  const px = Math.min(x, w - 0.5 / scale);
  const py = Math.min(y, h - 0.5 / scale);
  const cx = Math.min(Math.max(px, radius), w - radius);
  const cy = Math.min(Math.max(py, radius), h - radius);
  const d = Math.hypot(px - cx, py - cy);
  return Math.min(1, Math.max(0, (d - radius) * scale + 0.5));
}
