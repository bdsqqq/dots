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
 * anything else (a hidden group member, a parked or unmapped stack:
 * `mapped` false) releases its wrapper at once.
 */
export function exitPlays(span: { readonly top: number; readonly bottom: number } | null, viewportHeight: number, mapped = true): boolean {
  return mapped && span !== null && span.bottom > 0 && span.top < viewportHeight && span.bottom > span.top;
}

/**
 * grouped notifications (../docs/MATERIAL.md, "cards that recede"): a
 * collapsed group shows its newest card in front with up to two blank faces
 * peeking below it. face `d` (1…min(count−1, 2)) is the front scaled by
 * 1 − .06d about its bottom centre, moved down .022 × frontWidth × d, at
 * opacity 1 − .2d. rects are true outlines in the front's coordinates, not a
 * scaled snapshot, so glass can refract at the real place.
 */
export const peekShrink = 0.06;
export const peekDrop = 0.022;
export const peekFade = 0.2;
export const maxPeeks = 2;

export interface PeekFace {
  readonly d: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly opacity: number;
}

/** the faces behind a collapsed group's front card, farthest first (paint order). */
export function peekFaces(count: number, width: number, height: number): PeekFace[] {
  const n = Math.max(0, Math.min(maxPeeks, Math.floor(count) - 1));
  const faces: PeekFace[] = [];
  for (let d = n; d >= 1; d--) {
    const scale = 1 - peekShrink * d;
    const drop = peekDrop * width * d;
    faces.push({
      d,
      x: (width - width * scale) / 2,
      y: height - height * scale + drop,
      width: width * scale,
      height: height * scale,
      scale,
      opacity: 1 - peekFade * d,
    });
  }
  return faces;
}

/** the room a collapsed group reserves below its front card for its peeks. */
export function peekReserve(count: number, width: number): number {
  return peekDrop * width * Math.max(0, Math.min(maxPeeks, Math.floor(count) - 1));
}

export interface GroupSlot {
  /** the group's key (the app). */
  readonly key: string;
  /** newest first within the group: 0 is the front. */
  readonly pos: number;
  readonly size: number;
  /** collapsed groups of two or more show only their front. */
  readonly collapsed: boolean;
  /** this row paints a card (collapsed fronts, every member of an expanded group, singles). */
  readonly shown: boolean;
  /** this row carries the expanded group's header ("app" · show less · ×). */
  readonly header: boolean;
}

/**
 * each row's place in its group. `keys` are the rows' group keys in list
 * order (newest first, groups contiguous: see regroupMoves); `expanded` the
 * keys the user opened. a group of one is a plain card.
 */
export function groupSlots(keys: readonly string[], expanded: Readonly<Record<string, boolean>>): GroupSlot[] {
  // null-prototype: an app called "constructor" is just a key.
  const size: Record<string, number> = Object.create(null);
  for (const k of keys) size[k] = (size[k] ?? 0) + 1;
  const seen: Record<string, number> = Object.create(null);
  return keys.map((key) => {
    const pos = seen[key] ?? 0;
    seen[key] = pos + 1;
    const n = size[key]!;
    const collapsed = n > 1 && !(owns(expanded, key) && expanded[key]);
    return { key, pos, size: n, collapsed, shown: !collapsed || pos === 0, header: n > 1 && !collapsed && pos === 0 };
  });
}

/**
 * after a new row is inserted at 0, the ListModel moves that bring the rest of
 * its group right behind it, in order, so groups stay contiguous and the
 * newest group leads. each [from, to] applies to the list as left by the
 * previous move.
 */
export function regroupMoves(keys: readonly string[]): [number, number][] {
  const list = keys.slice();
  const key = list[0];
  const moves: [number, number][] = [];
  if (key === undefined) return moves;
  let next = 1;
  for (let i = 1; i < list.length; i++) {
    if (list[i] !== key) continue;
    if (i !== next) {
      moves.push([i, next]);
      const [k] = list.splice(i, 1);
      list.splice(next, 0, k!);
    }
    next++;
  }
  return moves;
}

/**
 * a rect laid out in a row's untransformed coordinates (`width` wide, top at
 * viewport `y`), after that row's recession: scaled about its top centre and
 * moved to `r.top`, relative to the row's untransformed top. glass gets these
 * as real geometry (its placement tracks x/y/size, not transforms), so it
 * refracts at the place the transformed ink shows.
 */
export function recedeRect(
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  r: Recede,
  y: number,
  width: number,
): { x: number; y: number; width: number; height: number } {
  const s = r.scale;
  return { x: width / 2 + (rect.x - width / 2) * s, y: r.top - y + rect.y * s, width: rect.width * s, height: rect.height * s };
}

/** own keys only: QML hands plain objects, which inherit `constructor` and friends. */
function owns(dict: Readonly<Record<string, unknown>> | null | undefined, key: string): boolean {
  return !!dict && Object.prototype.hasOwnProperty.call(dict, key);
}

/**
 * a notice's group key: its sender's desktop entry, namespaced so it never
 * meets a display name; without one, its app name; without that, itself.
 * the app name is only ever a label.
 */
export function groupKey(desktopEntry: string | null | undefined, appName: string | null | undefined, uid: number): string {
  if (desktopEntry) return "desktop:" + desktopEntry;
  if (appName) return "name:" + appName;
  return "notice:" + uid;
}

/** why a notice leaves its stack. */
export type LeaveReason = "dismissed" | "expired" | "closed";

/**
 * the one server call a leaving notice makes, if any. leaving the stack (the
 * wrapper's release, after its exit plays) is separate and never calls the
 * server. the user's dismissals (×, group ×, clear all) dismiss; the clock
 * expires; a notice the server already closed (its `closed` signal: an
 * action, the sender, our own call re-entering) makes none.
 */
export function leaveCall(reason: LeaveReason, serverClosed: boolean): "dismiss" | "expire" | null {
  if (serverClosed || reason === "closed") return null;
  return reason === "dismissed" ? "dismiss" : "expire";
}

/**
 * for each row before an arrival keyed `key` goes in at 0 (inserted, or moved
 * there from `from` and re-keyed; then regroupMoves): whether it can hold the
 * scroll. it must be shown both before and after (a collapsed group's old
 * front hides behind the new one; re-keying a front can reveal its hidden
 * successor) and never be moved itself: its group's older rows move up behind
 * the arrival, but an expanded group already in place moves nothing.
 */
export function stableAfterArrival(keys: readonly string[], expanded: Readonly<Record<string, boolean>>, key: string, from = -1): boolean[] {
  const shownBefore = groupSlots(keys, expanded).map((s) => s.shown);
  // the list after, as original indices (-1: the arrival).
  const ids: number[] = [-1];
  for (let i = 0; i < keys.length; i++) if (i !== from) ids.push(i);
  const list = ids.map((id) => (id < 0 ? key : keys[id]!));
  const moved = new Set<number>();
  for (const [a, b] of regroupMoves(list)) {
    const [id] = ids.splice(a, 1);
    const [k] = list.splice(a, 1);
    ids.splice(b, 0, id!);
    list.splice(b, 0, k!);
    moved.add(id!);
  }
  const shownAfter: boolean[] = [];
  groupSlots(list, expanded).forEach((s, i) => {
    if (ids[i]! >= 0) shownAfter[ids[i]!] = s.shown;
  });
  return keys.map((_, i) => i !== from && !moved.has(i) && shownBefore[i]! && !!shownAfter[i]);
}

/**
 * the anchor to hold through an arrival: `anchor` itself if it stays, else
 * the next stable row (else the closest before), with contentY's offset into
 * it measured now. null: keep no anchor.
 */
export function arrivalAnchor(
  rows: readonly { readonly y: number; readonly h: number }[],
  contentY: number,
  anchor: number,
  stable: readonly boolean[],
): { index: number; offset: number } | null {
  if (anchor < 0) return null;
  for (let i = anchor; i < rows.length; i++) if (stable[i]) return { index: i, offset: contentY - rows[i]!.y };
  for (let i = anchor - 1; i >= 0; i--) if (stable[i]) return { index: i, offset: contentY - rows[i]!.y };
  return null;
}

export interface HitRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * the stack's input region: each painted card's span (viewport px, as
 * visibleSpan) clipped to the viewport [0, viewportHeight] and moved by
 * (x, top) into window px, a sliding one by its own `x` too, a `corner` square over its top-left corner for its
 * × (when that corner shows), plus the title row. the gaps between cards and
 * everything else pass through.
 */
export function hitRects(
  spans: readonly { readonly top: number; readonly bottom: number; readonly x?: number }[],
  x: number,
  top: number,
  width: number,
  viewportHeight: number,
  corner: number,
  title: HitRect | null,
): HitRect[] {
  const out: HitRect[] = title && title.height > 0 ? [title] : [];
  for (const s of spans) {
    const a = Math.max(0, s.top);
    const b = Math.min(viewportHeight, s.bottom);
    if (b - a < 1) continue;
    const left = x + (s.x ?? 0);
    out.push({ x: Math.round(left), y: Math.round(top + a), width: Math.round(width), height: Math.round(b - a) });
    // the × hangs into the list's top margin, so it may start above 0.
    if (corner > 0 && s.top >= 0) out.push({ x: Math.round(left - corner / 2), y: Math.round(top + s.top - corner / 2), width: corner, height: corner });
  }
  return out;
}

/**
 * how many mask regions the stack keeps for `needed` rects (hitRects) when it
 * holds `current`: never fewer than needed, so no painted card loses its
 * input, grown in steps of eight so a scroll that adds a rect or two doesn't
 * create one region per frame, and never shrunk (an unused region is empty
 * and adds nothing to the mask).
 */
export function regionPool(current: number, needed: number): number {
  return needed <= current ? current : Math.ceil(needed / 8) * 8;
}

/**
 * a card's app icon (macOS refs 17/18): the notice's `image`, else its
 * `appIcon`, else its desktop entry's icon. a path or url loads as is; a bare
 * name is a theme icon for `resolve` (Quickshell.iconPath(name, true): "" when
 * missing). "" means no icon: the card draws none and keeps its text where it
 * was.
 */
export function iconSource(
  image: string | null | undefined,
  appIcon: string | null | undefined,
  entryIcon: string | null | undefined,
  resolve: (name: string) => string,
): string {
  for (const s of [image, appIcon, entryIcon]) {
    if (!s) continue;
    if (s.startsWith("/")) return "file://" + s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
    const p = resolve(s);
    if (p) return p;
  }
  return "";
}
