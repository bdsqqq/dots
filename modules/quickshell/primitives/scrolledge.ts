/**
 * scroll edge effect math (../docs/MATERIAL.md, "scroll past the fold").
 *
 * the per-pixel part runs in shaders/scrolledge.frag; the per-frame part
 * (hidden extents, bypass, keeping a selection sharp) runs in ScrollEdge.qml.
 * this file is their reference: both mirror it, and scrolledge.test.ts checks
 * the shared constants haven't drifted. change them together.
 */

/** hidden scroll px over which an edge's effect ramps in from its true end. */
export const hiddenRamp = 16;
/** blur radius in logical px at full strength. */
export const blurRadius = 10;
/** premultiplied RGBA is scaled by 1 − fade × b. */
export const fade = 0.85;
/** band under a stationary header: header depth plus this. */
export const headerExtra = 12;
/** band at an edge with nothing floating over it. */
export const bareBand = 32;

/** S(t) = u²(3 − 2u), u = clamp(t, 0, 1). */
export function smooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

/** one edge's strength b at `distance` px inward from the viewport edge. */
export function edgeStrength(hidden: number, distance: number, band: number): number {
  if (!(band > 0) || !(hidden > 0)) return 0;
  return smooth(hidden / hiddenRamp) * smooth(1 - distance / band);
}

export interface Edges {
  readonly hiddenTop: number;
  readonly hiddenBottom: number;
  readonly bandTop: number;
  readonly bandBottom: number;
}

/**
 * b at viewport y: the larger edge, never the sum. `bottomInset` px of the
 * viewport sit below a clip that hides them, so the bottom band is measured
 * from the visible edge instead (the hanging notification stack's tuck).
 */
export function strengthAt(y: number, height: number, e: Edges, bottomInset = 0): number {
  return Math.max(edgeStrength(e.hiddenTop, y, e.bandTop), edgeStrength(e.hiddenBottom, height - bottomInset - y, e.bandBottom));
}

/** shader slots for receding rows: at most two rows recede at once. */
export const maxRows = 2;

/** a row with a blur of its own (stack.ts recession) over viewport [top, bottom). */
export interface BlurRow {
  readonly top: number;
  readonly bottom: number;
  readonly radius: number;
}

/**
 * the blur radius a pixel at viewport y gets: the scroll edge's 10b or the
 * radius of a row covering it, whichever is larger, never both stacked. the
 * shader takes this per pixel, so a row straddling the band is blurred by the
 * band where the band is stronger and by its own recession elsewhere.
 */
export function radiusAt(y: number, height: number, e: Edges, rows: readonly BlurRow[] = [], bottomInset = 0): number {
  let own = 0;
  for (const row of rows.slice(0, maxRows)) if (y >= row.top && y < row.bottom) own = Math.max(own, row.radius);
  return Math.max(blurRadius * strengthAt(y, height, e, bottomInset), own);
}

/** what a pixel at strength b gets: blur radius and premultiplied scale. */
export function treatment(b: number): { radius: number; scale: number } {
  return { radius: blurRadius * b, scale: 1 - fade * b };
}

export interface Viewport {
  readonly contentY: number;
  readonly originY: number;
  readonly contentHeight: number;
  readonly height: number;
  readonly topMargin: number;
  readonly bottomMargin: number;
}

/** whether the content fits: no scrolling, so the effect is bypassed entirely. */
export function fits(v: Viewport): boolean {
  return v.contentHeight + v.topMargin + v.bottomMargin <= v.height + 0.5;
}

/** scrollable px left on each side; zero at each true end and when it fits. */
export function hidden(v: Viewport): { top: number; bottom: number } {
  if (fits(v)) return { top: 0, bottom: 0 };
  const start = v.originY - v.topMargin;
  const end = v.originY + v.contentHeight + v.bottomMargin - v.height;
  return { top: Math.max(0, v.contentY - start), bottom: Math.max(0, end - v.contentY) };
}

/**
 * the contentY that shows a row of `rowHeight` at content y `rowTop` wholly in
 * the sharp area, moving as little as possible. the sharp area is the viewport
 * minus each band, but a band only blurs while that side has hidden px, so the
 * first and last rows just scroll to their true end.
 */
export function reveal(rowTop: number, rowHeight: number, v: Viewport, bandTop: number, bandBottom: number): number {
  const start = v.originY - v.topMargin;
  const end = Math.max(start, v.originY + v.contentHeight + v.bottomMargin - v.height);
  if (fits(v)) return start;
  // above: put its top at the band's inner edge, unless the true end is closer.
  const upper = rowTop - bandTop;
  // below: its bottom at the lower band's inner edge.
  const lower = rowTop + rowHeight - (v.height - bandBottom);
  // b is zero at a band's inner edge, and at a true end the band is off, so
  // clamping to the ends keeps the row sharp there too.
  let y = v.contentY;
  if (y > upper) y = upper;
  else if (y < lower) y = lower;
  return Math.min(end, Math.max(start, y));
}
