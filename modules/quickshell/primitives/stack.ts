/**
 * receding rows (../docs/MATERIAL.md, "cards that recede"): as a row scrolls
 * up past the header bottom H it lifts a little, shrinks about its top centre,
 * dims, blurs and is covered by the next row, which keeps moving at finger
 * speed. everything here is a pure function of the row's untransformed top, so
 * scrolling back replays the same frames in reverse.
 *
 * coordinates are viewport px: y is a row's untransformed top minus contentY.
 * NotificationPopups.qml applies one transform per row from `recede`.
 */

/** the most a row lifts above H as it recedes. */
export const recedeLift = 24;
/** ...or this fraction of its height, whichever is smaller. */
export const recedeLiftFraction = 0.2;
/** scale lost at full recession: 1 − recedeShrink × p. */
export const recedeShrink = 0.1;
/** opacity lost at full recession, before the final fade. */
export const recedeDim = 0.3;
/** the last fifth of t fades the row out entirely. */
export const recedeFadeFrom = 0.8;
/** blur radius at full recession, logical px. */
export const recedeBlur = 6;
/** S(t) = u²(3 − 2u), u = clamp(t, 0, 1); the same curve as scrolledge.ts. */
export function stackSmooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

export interface Recede {
  /** progress, 0 at H, 1 once the row and its gap have passed H. */
  readonly t: number;
  /** eased progress S(t). */
  readonly p: number;
  /** painted top in viewport px. */
  readonly top: number;
  /** uniform scale about the top centre. */
  readonly scale: number;
  readonly opacity: number;
  /** the recession's own blur radius; the scroll edge takes max(this, 10b) per pixel (scrolledge.ts radiusAt). */
  readonly blur: number;
  /** untouched: only resting rows take taps. */
  readonly resting: boolean;
  /** fully covered and faded: paint nothing. */
  readonly retired: boolean;
}

/**
 * one row's transform. `y` untransformed top, `h` height, `g` the gap after
 * it, `H` header bottom (0 if absent). below H the row is left alone.
 */
export function recede(y: number, h: number, g: number, H: number): Recede {
  if (!(y < H)) return { t: 0, p: 0, top: y, scale: 1, opacity: 1, blur: 0, resting: true, retired: false };
  const span = Math.max(1, h + g);
  const t = Math.min(1, Math.max(0, (H - y) / span));
  const p = stackSmooth(t);
  const lift = Math.min(recedeLift, recedeLiftFraction * h) * (2 * t - t * t);
  return {
    t,
    p,
    top: H - lift,
    scale: 1 - recedeShrink * p,
    opacity: (1 - recedeDim * p) * (1 - stackSmooth((t - recedeFadeFrom) / (1 - recedeFadeFrom))),
    blur: recedeBlur * p,
    resting: t <= 0,
    retired: t >= 1,
  };
}

/**
 * the visible span of a receding row in viewport px, after clipping its ink
 * where the next row (at y + h + g, still resting) covers it. `bottom` may
 * equal `top`: nothing shows.
 */
export function visibleSpan(r: Recede, y: number, h: number, g: number): { top: number; bottom: number } {
  if (r.retired) return { top: r.top, bottom: r.top };
  const bottom = Math.max(r.top, Math.min(r.top + h * r.scale, y + h + g));
  return { top: r.top, bottom };
}

export interface Row {
  readonly y: number;
  readonly h: number;
  readonly g: number;
}

/** untransformed viewport tops of rows laid out top to bottom with `spacing`. */
export function rowTops(heights: readonly number[], spacing: number, contentY: number): Row[] {
  const rows: Row[] = [];
  let y = -contentY;
  heights.forEach((h, i) => {
    const g = i < heights.length - 1 ? spacing : 0;
    rows.push({ y, h, g });
    y += h + g;
  });
  return rows;
}

/**
 * which row a tap at (px, py) reaches, or −1. later rows are drawn in front,
 * so the frontmost painted row containing the point wins; a receding row
 * swallows the tap rather than pass it through, and never activates itself.
 */
export function hitRow(rows: readonly Row[], H: number, width: number, px: number, py: number): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const r = recede(row.y, row.h, row.g, H);
    if (r.retired) continue;
    const span = visibleSpan(r, row.y, row.h, row.g);
    const half = (width * r.scale) / 2;
    if (py >= span.top && py < span.bottom && px >= width / 2 - half && px < width / 2 + half) {
      return r.resting ? i : -1;
    }
  }
  return -1;
}

/**
 * what keeps a scrolled stack still while rows arrive and leave: the first
 * row whose bottom is below contentY, and how far contentY sits into it. null
 * at the top (contentY at `start`): new rows then appear in view at the top.
 * `skip` marks rows on their way out, which can't hold the view.
 */
export function scrollAnchor(
  rows: readonly { readonly y: number; readonly h: number }[],
  contentY: number,
  start: number,
  skip: (index: number) => boolean = () => false,
): { index: number; offset: number } | null {
  if (contentY <= start + 0.5) return null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (skip(i) || row.y + row.h <= contentY) continue;
    return { index: i, offset: contentY - row.y };
  }
  return null;
}

/** the contentY that puts an anchored row back where it was, within [start, end]. */
export function anchoredY(rowY: number, offset: number, start: number, end: number): number {
  return Math.min(Math.max(start, end), Math.max(start, rowY + offset));
}

/**
 * the anchor to hold while row `leaving` goes: the next row that stays (else
 * the closest one before it), with contentY's offset into it measured now,
 * before the leaver collapses, so the rows that stay keep their viewport
 * place through the collapse. null when nothing stays.
 */
export function anchorHandoff(
  rows: readonly { readonly y: number; readonly h: number }[],
  contentY: number,
  leaving: number,
  skip: (index: number) => boolean = () => false,
): { index: number; offset: number } | null {
  const stays = (i: number) => i !== leaving && !skip(i);
  for (let i = leaving + 1; i < rows.length; i++) if (stays(i)) return { index: i, offset: contentY - rows[i]!.y };
  for (let i = leaving - 1; i >= 0; i--) if (stays(i)) return { index: i, offset: contentY - rows[i]!.y };
  return null;
}

/**
 * whether a leaving row's wrapper waits for an exit animation: only a row
 * with a delegate that shows inside the viewport plays one. `span` is the
 * delegate's untransformed viewport top and bottom, or null without one;
 * anything else releases its wrapper at once.
 */
export function exitPlays(span: { readonly top: number; readonly bottom: number } | null, viewportHeight: number): boolean {
  return span !== null && span.bottom > 0 && span.top < viewportHeight && span.bottom > span.top;
}
