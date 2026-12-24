/**
 * the expansion's gooey morph and its one-at-a-time queue. ExpansionLayer.qml
 * calls these through GridLogic.js (build.ts); goo.test.ts pins them;
 * ../primitives/shaders/googlass.frag and goomask.frag mirror `gooField`.
 *
 * one distance field for the whole transition (the-best-liquid-glass's js/app.js
 * at 6ee84fc, L769-772 and its droplet pass): the source tile's rounded rect
 * smooth-min'd with the moving card's. the card's x/y/w/h follow an
 * underdamped spring (L369: ω = 2π/.46), its radii swell toward a blob
 * mid-flight, so the tile's square-ish corners poke out of it and the smooth
 * minimum pulls necks between them: the tile stretches into the card, then
 * the necks thin as k shrinks toward m = 1 and the card settles with a few px
 * of overshoot. optical progress stays clamped to 0..1 (../docs/MATERIAL.md,
 * "materialize vs morph").
 */
import { mix, rect, type Rect } from "./grid.ts";

/** the morph's spring: underdamped, period .46s (app.js L369), ζ .68. */
export const gooSpring = { omega: (2 * Math.PI) / 0.46, zeta: 0.68 } as const;
/** smooth-min k at its peak, px: fields within k of each other join. */
export const gooMerge = 28;
/** the furthest the card's geometry runs past either endpoint, px. */
export const gooOvershoot = 6;
/** how far toward a blob (half the short side) the radii swell mid-flight. */
export const gooSwell = 0.55;
/**
 * the card's width leads its height by this much: it first stretches out of
 * the tile as a pill along the row, then drops open (and folds back the
 * other way on close). 0 grows both axes together.
 */
export const gooLead = 0.45;

/** m warped so 0 → 0 and 1 → 1, ahead (lead > 0) or behind (< 0) in between. */
export function leadWarp(m: number, lead: number): number {
  return m * (1 + lead * (1 - m));
}

export type GooFrame = {
  /** the slot's rect and radius: the tail the card grows out of. */
  readonly source: Rect;
  readonly sourceRadius: number;
  /** the moving card's rect and radius (radius capped at half its short side). */
  readonly card: Rect;
  readonly cardRadius: number;
  /** smooth-min k between the two, px. 0 at both ends. */
  readonly merge: number;
  /** spring position clamped to 0..1: crossfade, veil, blur. */
  readonly optical: number;
  /** the field's bounds: source ∪ card, grown by k/4 (the smooth min's reach). */
  readonly bounds: Rect;
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function smooth01(u: number): number {
  const t = clamp(u, 0, 1);
  return t * t * (3 - 2 * t);
}

/** smallest rect holding both. */
export function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return rect(x, y, Math.max(a.x + a.width, b.x + b.width) - x, Math.max(a.y + a.height, b.y + b.height) - y);
}

/** a rect grown by `by` on every side. */
export function growRect(r: Rect, by: number): Rect {
  return rect(r.x - by, r.y - by, r.width + by * 2, r.height + by * 2);
}

/**
 * the morph at spring position `m` (0 = in the slot, 1 = open; the spring may
 * run past either). geometry may overshoot by at most `gooOvershoot` px on the
 * edge that travels furthest; everything optical uses m clamped to 0..1.
 */
export function gooFrame(source: Rect, target: Rect, sourceRadius: number, radius: number, m: number): GooFrame {
  const optical = clamp(m, 0, 1);
  const span = Math.max(
    Math.abs(target.x - source.x),
    Math.abs(target.y - source.y),
    Math.abs(target.x + target.width - source.x - source.width),
    Math.abs(target.y + target.height - source.y - source.height),
    1,
  );
  const reach = gooOvershoot / span;
  const tx = clamp(leadWarp(m, gooLead), -reach, 1 + reach);
  const ty = clamp(leadWarp(m, -gooLead), -reach, 1 + reach);
  const card = rect(
    mix(source.x, target.x, tx),
    mix(source.y, target.y, ty),
    Math.max(1, mix(source.width, target.width, tx)),
    Math.max(1, mix(source.height, target.height, ty)),
  );
  const cap = Math.min(card.width, card.height) / 2;
  const base = Math.min(mix(sourceRadius, radius, optical), cap);
  const bell = 4 * optical * (1 - optical);
  const cardRadius = Math.min(cap, base + (cap - base) * gooSwell * bell);
  const merge = gooMerge * smooth01(optical / 0.2) * (1 - optical);
  return {
    source,
    sourceRadius: Math.min(sourceRadius, Math.min(source.width, source.height) / 2),
    card,
    cardRadius,
    merge,
    optical,
    bounds: growRect(unionRect(source, card), merge / 4),
  };
}

/** px of a finger's move that count as the whole way back: what a release is judged by, never drawn. */
export const gooTravel = 480;
/** px a finger must have gone, slowly, for its release to dismiss the card. */
export const gooCommit = 96;
/** the furthest a finger takes a card off its place, px each way: it rubber-bands toward this (iOS 26's control center: 13pt at most seen). */
export const gooReach = 16;
/** out there it is this much longer along the pull and narrower across (iOS 26: 2.4% at 12.5pt, nothing yet at 6.5: with the square)… */
export const gooStretch = 0.04;
/** …and this much smaller, toward leaving. */
export const gooShrink = 0.06;

/** a card's header, px: its back row (../controls/DetailCard.qml). */
export const gooHeader = 56;
/** px of a card that stay in view above one stacked on it: its title, or the two read as one that changed. */
export const gooPeek = 48;
/** a stacked card this tall, or its whole content if shorter, comes before that. */
export const gooStackMin = 360;

/** the part of `panel` a card stacked on `below` may take: under that one's title while there's room. taller than that, it scrolls. */
export function stackPanel(panel: Rect, below: Rect, contentHeight: number): Rect {
  const bottom = panel.y + panel.height;
  const top = Math.max(panel.y, Math.min(below.y + gooPeek, bottom - Math.min(contentHeight, gooStackMin)));
  return rect(panel.x, top, panel.width, bottom - top);
}

/** the frame with its card pulled `dx`, `dy` px off its path by a finger, and out of shape by it. that fades out near the slot, where the card must land. */
export function gooLean(f: GooFrame, dx: number, dy: number): GooFrame {
  const near = clamp(f.optical * 5, 0, 1);
  // caught springing back, what is left of one pull adds to the next.
  const x = clamp(dx, -gooReach, gooReach) * near;
  const y = clamp(dy, -gooReach, gooReach) * near;
  if (x === 0 && y === 0) return f;
  const xx = (x / gooReach) ** 2;
  const yy = (y / gooReach) ** 2;
  const size = 1 - gooShrink * Math.min(xx + yy, 1);
  const width = f.card.width * size * (1 + gooStretch * (xx - yy));
  const height = f.card.height * size * (1 + gooStretch * (yy - xx));
  const card = rect(f.card.x + x + (f.card.width - width) / 2, f.card.y + y + (f.card.height - height) / 2, width, height);
  return {
    source: f.source,
    sourceRadius: f.sourceRadius,
    card,
    cardRadius: Math.min(f.cardRadius, width / 2, height / 2),
    merge: f.merge,
    optical: f.optical,
    bounds: growRect(unionRect(f.source, card), f.merge / 4),
  };
}

/** signed distance to a rounded rect, one radius, negative inside. the shaders' sdRR at equal corners. */
export function roundedRectDistance(px: number, py: number, r: Rect, radius: number): number {
  const hx = r.width / 2;
  const hy = r.height / 2;
  const rad = clamp(radius, 0, Math.min(hx, hy));
  const dx = Math.abs(px - r.x - hx) - hx + rad;
  const dy = Math.abs(py - r.y - hy) - hy + rad;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - rad;
}

/** polynomial smooth minimum, k ≤ 0 the plain one (glass.ts smoothMin, the shaders' smin). */
export function gooMin(a: number, b: number, k: number): number {
  if (!(k > 0)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.min(a, b) - (h * h) / (4 * k);
}

/** the one field the glass, its rim and the ink's clip all read. */
export function gooField(px: number, py: number, f: GooFrame): number {
  return gooMin(roundedRectDistance(px, py, f.source, f.sourceRadius), roundedRectDistance(px, py, f.card, f.cardRadius), f.merge);
}

/**
 * one expansion at a time. `wanted` is the disclosure the user asked for
 * ("" none); `lifted` the one whose card is on screen, open or collapsing.
 * a request lifts at once only when nothing is out; another key waits until
 * the current card has closed. the same key reverses immediately.
 */
export function liftOnRequest(lifted: string, wanted: string): string {
  return lifted === "" ? wanted : lifted;
}

/** the card settled back in its slot: lift whatever is wanted now ("" none). */
export function liftOnClosed(wanted: string): string {
  return wanted;
}

/** the card heads open only for the key it carries. */
export function expansionShown(open: boolean, lifted: string, wanted: string): boolean {
  return open && wanted !== "" && wanted === lifted;
}

/** how close (px, every edge) the moving card must be to its open rect before its rows take input. */
export const gooInputSlack = 1;

/**
 * the card's rows take taps only once it has arrived: shown, its geometry
 * within `gooInputSlack` of the open rect on every edge, and its content
 * fully faded in. the goo shader masks pixels, not pointer hits, so a row
 * laid out at the open rect but outside the card's current outline must stay
 * inert (ExpansionLayer also clips input to the live card rect).
 */
export function contentInteractive(shown: boolean, card: Rect, target: Rect, opacity: number): boolean {
  if (!shown || !(opacity >= 0.999)) return false;
  return (
    Math.abs(card.x - target.x) <= gooInputSlack &&
    Math.abs(card.y - target.y) <= gooInputSlack &&
    Math.abs(card.x + card.width - target.x - target.width) <= gooInputSlack &&
    Math.abs(card.y + card.height - target.y - target.height) <= gooInputSlack
  );
}

export type Disclosure = { readonly key: string; readonly rect: Rect };

function inside(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
}

/**
 * a tap on the expansion's full-panel catcher (outside the card). returns the
 * new `wanted` key, or null to ignore the tap.
 *
 * - on an exposed disclosure (another tile's, or the source tile's own):
 *   the same request a tap on it would make. the same key toggles (open →
 *   collapse, collapsing → reverse); another key queues (liftOnRequest).
 * - a disclosure under the card's current rect is hidden: inert.
 * - anywhere else: dismiss ("") if anything is wanted, else ignore.
 */
export function catcherTap(px: number, py: number, disclosures: readonly Disclosure[], card: Rect | null, wanted: string): string | null {
  if (card !== null && inside(px, py, card)) return null;
  for (const d of disclosures) {
    if (inside(px, py, d.rect)) return wanted === d.key ? "" : d.key;
  }
  return wanted === "" ? null : "";
}
