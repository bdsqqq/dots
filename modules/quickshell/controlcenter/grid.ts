/**
 * the control center's grid: where its five tiles sit, from the panel's width
 * and each tile's content height. see ../docs/MATERIAL.md, "control center ·
 * 1280×800 landscape".
 *
 * four 88px columns, 12px gaps, 16px outer padding: 420 wide, right-aligned
 * by the window. top left a 2×2 connectivity tile; top right two 2×1 pills
 * (output, battery) stacked; below, 4×1 display and sound slider cards. a
 * screen narrower than 420 gets two columns of whatever width fits, and every
 * tile spans both (all five are at least two columns wide).
 *
 * a tile is at least its span in rows; inline detail (an open accordion)
 * grows it downward, and whatever sits below moves down with it. the gaps
 * stay open: no slab joins the tiles.
 */

export const column = 88;
export const row = 88;
export const gap = 12;
export const padding = 16;
/** four columns and their gaps, plus the padding on both sides: 420. */
export const fullWidth = column * 4 + gap * 3 + padding * 2;

import { spanOf, type SlotSize } from "./layout.ts";

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** content heights; 0 (or anything under the span) rests at the span. */
export type GridInput = {
  readonly width: number;
  readonly top: number;
  readonly connectivity: number;
  readonly output: number;
  readonly battery: number;
  readonly display: number;
  readonly sound: number;
  /**
   * the displays card (4×1), only while ≥2 outputs are connected: a row
   * after everything else, so showing it never moves a tile above it.
   * absent or false: no row.
   */
  readonly displays?: boolean;
};

export type GridLayout = {
  readonly columns: 4 | 2;
  readonly connectivity: Rect;
  readonly output: Rect;
  readonly battery: Rect;
  readonly display: Rect;
  readonly sound: Rect;
  /** the displays card's rect, or null while it's hidden. */
  readonly displays: Rect | null;
  /** bottom edge of the last tile plus the bottom padding. */
  readonly height: number;
};

/** the panel's width on a screen: 420, or all of a narrower one. */
export function panelWidth(screenWidth: number): number {
  return Math.max(0, Math.min(screenWidth, fullWidth));
}

/** four columns when the full grid fits, otherwise two. */
export function columnsFor(width: number): 4 | 2 {
  return width >= fullWidth ? 4 : 2;
}

/** a tile spanning `rows` rows: rows × row + the gaps between them. */
export function spanHeight(rows: number): number {
  return rows * row + Math.max(0, rows - 1) * gap;
}

export function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

export function layoutGrid(input: GridInput): GridLayout {
  const columns = columnsFor(input.width);
  const inner = Math.max(0, input.width - padding * 2);
  const conn = Math.max(spanHeight(2), input.connectivity);
  const out = Math.max(spanHeight(1), input.output);
  const batt = Math.max(spanHeight(1), input.battery);
  const disp = Math.max(spanHeight(1), input.display);
  const sound = Math.max(spanHeight(1), input.sound);

  if (columns === 4) {
    const half = column * 2 + gap;
    const right = padding + half + gap;
    const connectivity = rect(padding, input.top, half, conn);
    const output = rect(right, input.top, half, out);
    const battery = rect(right, output.y + out + gap, half, batt);
    const below = Math.max(connectivity.y + conn, battery.y + batt) + gap;
    const display = rect(padding, below, inner, disp);
    const soundRect = rect(padding, below + disp + gap, inner, sound);
    const displays = input.displays ? rect(padding, soundRect.y + sound + gap, inner, spanHeight(1)) : null;
    const last = displays ?? soundRect;
    return { columns, connectivity, output, battery, display, sound: soundRect, displays, height: last.y + last.height + padding };
  }

  // two columns: every tile is at least two wide, so each takes a full row.
  let y = input.top;
  const stack = (height: number): Rect => {
    const r = rect(padding, y, inner, height);
    y += height + gap;
    return r;
  };
  const connectivity = stack(conn);
  const output = stack(out);
  const battery = stack(batt);
  const display = stack(disp);
  const soundRect = stack(sound);
  const displays = input.displays ? stack(spanHeight(1)) : null;
  const last = displays ?? soundRect;
  return { columns, connectivity, output, battery, display, sound: soundRect, displays, height: last.y + last.height + padding };
}

// --- slots: the layout.json packer (../docs/CONTROLS.md, "place it").
// layoutGrid above keeps drawing the current ControlCenter.qml until cutover.

/** below this a two-column grid's columns would fall under 88: one column. */
export const singleColumnWidth = column * 2 + gap + padding * 2;

export type PackSlot = {
  readonly key: string;
  readonly size: SlotSize;
  /** measured content height; 0 (or under the span) rests at the span. */
  readonly height?: number;
};

export type Placement = {
  readonly key: string;
  readonly size: SlotSize;
  /** the slot's cell origin and span after capping. */
  readonly col: number;
  readonly row: number;
  readonly cols: number;
  readonly rows: number;
  /** the footprint: every cell it reserves. */
  readonly rect: Rect;
  /** the glass outline: the footprint, or a ≤88 disc centered in it. */
  readonly shape: Rect;
};

export type SlotGrid = {
  readonly columns: 4 | 2 | 1;
  readonly columnWidth: number;
  readonly placements: readonly Placement[];
  readonly byKey: { readonly [key: string]: Placement };
  /** bottom edge of the lowest slot plus the bottom padding. */
  readonly height: number;
};

export type PackInput = {
  readonly width: number;
  readonly top: number;
  readonly slots: readonly PackSlot[];
};

/** 4 columns at 420, two flexible ones below, one below 220. */
export function slotColumnsFor(width: number): 4 | 2 | 1 {
  return width >= fullWidth ? 4 : width >= singleColumnWidth ? 2 : 1;
}

/** whole 88px rows a tile of this content height needs, at least `min`. */
export function rowsFor(height: number, min: number): number {
  let rows = Math.max(1, min);
  while (spanHeight(rows) < height) rows++;
  return rows;
}

/**
 * ordered packing: each slot takes the first free footprint in row-major
 * order, starting at the cell after the previous slot's origin, so a later
 * slot never backfills ahead of an earlier one.
 */
export function packSlots(input: PackInput): SlotGrid {
  const columns = slotColumnsFor(input.width);
  const inner = Math.max(0, input.width - padding * 2);
  const columnWidth = columns === 4 ? column : Math.max(0, (inner - gap * (columns - 1)) / columns);
  const taken: boolean[][] = [];
  const free = (r: number, c: number, w: number, h: number): boolean => {
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (taken[y]?.[x]) return false;
    return true;
  };
  const placements: Placement[] = [];
  // no prototype: a slot keyed "__proto__" is just a key.
  const byKey: { [key: string]: Placement } = Object.create(null);
  let cursor = 0;
  let bottom = input.top;
  for (const slot of input.slots) {
    const span = spanOf[slot.size];
    const cols = Math.min(span.w, columns);
    const rows = rowsFor(slot.height ?? 0, span.h);
    let at = cursor;
    while (!(at % columns + cols <= columns && free(Math.floor(at / columns), at % columns, cols, rows))) at++;
    const r = Math.floor(at / columns);
    const c = at % columns;
    for (let y = r; y < r + rows; y++) {
      const line = taken[y] ?? (taken[y] = []);
      for (let x = c; x < c + cols; x++) line[x] = true;
    }
    cursor = at + 1;
    const x = padding + c * (columnWidth + gap);
    const y = input.top + r * (row + gap);
    const footprint = rect(x, y, cols * columnWidth + (cols - 1) * gap, spanHeight(rows));
    const disc = slot.size === "1x1" ? Math.min(column, footprint.width, footprint.height) : 0;
    const shape = disc > 0 ? rect(x + (footprint.width - disc) / 2, y + (row - disc) / 2, disc, disc) : footprint;
    const placement: Placement = { key: slot.key, size: slot.size, col: c, row: r, cols, rows, rect: footprint, shape };
    placements.push(placement);
    byKey[slot.key] = placement;
    bottom = Math.max(bottom, footprint.y + footprint.height);
  }
  return { columns, columnWidth, placements, byKey, height: bottom + padding };
}

/**
 * row bands: horizontal cuts where no slot crosses, top to bottom. a band
 * scrolls and recedes as a whole.
 */
export function slotBands(grid: SlotGrid): readonly (readonly string[])[] {
  const order = [...grid.placements].sort((a, b) => a.row - b.row || a.col - b.col);
  const bands: string[][] = [];
  let end = -1;
  for (const p of order) {
    if (p.row >= end || bands.length === 0) bands.push([]);
    bands[bands.length - 1]!.push(p.key);
    end = Math.max(end, p.row + p.rows);
  }
  return bands;
}

/** the glass shader takes at most five disjoint shapes per draw. */
export const shapesPerDraw = 5;

/**
 * splits the glass shapes into draws of at most five, filling each with whole
 * bands where they fit so a band never straddles two draws unless it alone
 * holds more than five.
 */
export function batchShapes(grid: SlotGrid, limit: number = shapesPerDraw): readonly (readonly string[])[] {
  const draws: string[][] = [];
  let current: string[] = [];
  for (const band of slotBands(grid)) {
    if (current.length > 0 && current.length + band.length > limit) {
      draws.push(current);
      current = [];
    }
    for (const key of band) {
      if (current.length === limit) {
        draws.push(current);
        current = [];
      }
      current.push(key);
    }
  }
  if (current.length > 0) draws.push(current);
  return draws;
}

export type Size = { readonly width: number; readonly height: number };

/**
 * where an expanded slot's card settles. expansion never reflows the grid:
 * the source keeps its rect (and its hole) while the card grows from it on a
 * layer above, over its neighbours. the card is at least the source, at most
 * the panel. like a menu (docs/refs/16: a right-hand tile's card keeps the
 * tile's top-right corner and opens left and down): horizontally it keeps the
 * source's outer edge and grows toward the panel's center; vertically it keeps
 * the source's top and opens down. then it slides only as far as needed to stay
 * inside `panel`. pass the panel's usable rect.
 */
export function expandRect(source: Rect, preferred: Size, panel: Rect): Rect {
  const width = Math.min(panel.width, Math.max(source.width, preferred.width));
  const height = Math.min(panel.height, Math.max(source.height, preferred.height));
  const towardRight = source.x + source.width / 2 <= panel.x + panel.width / 2;
  const x = towardRight ? source.x : source.x + source.width - width;
  const y = source.y;
  const clamp = (v: number, lo: number, size: number): number => Math.max(lo, Math.min(v, lo + size));
  return rect(clamp(x, panel.x, panel.width - width), clamp(y, panel.y, panel.height - height), width, height);
}

/** a + (b − a)·m. */
export function mix(a: number, b: number, m: number): number {
  return a + (b - a) * m;
}

/**
 * the expansion's outline at spring position `m`: x/y/w/h interpolated from
 * the source slot (0) to its expandRect (1), m clamped to [0, 1] so a spring
 * retargeted with velocity never pulls the card outside either endpoint
 * (../docs/MATERIAL.md, "materialize vs morph"). radii interpolate the same
 * way through Frame, which caps them at half the short side.
 */
export function morphRect(from: Rect, to: Rect, m: number): Rect {
  const t = Math.min(Math.max(m, 0), 1);
  return rect(mix(from.x, to.x, t), mix(from.y, to.y, t), mix(from.width, to.width, t), mix(from.height, to.height, t));
}

/** a layer of ink in the morph: opacity, scale about its anchor, y offset px. */
export type Ink = { readonly opacity: number; readonly scale: number; readonly y: number };

/**
 * the content crossfade over the morph: a = S((m − .25) / .5). the source's
 * ink leaves (opacity 1 − a, scale 1 − .04a, y −4a); the card's arrives
 * (a, .96 + .04a, 4(1 − a)). both stay laid out at their own size, about
 * fixed anchors: no text reflow (../docs/MATERIAL.md, "materialize vs morph").
 */
export function crossfade(m: number): { readonly from: Ink; readonly to: Ink } {
  const u = Math.min(Math.max((m - 0.25) / 0.5, 0), 1);
  const a = u * u * (3 - 2 * u);
  return {
    from: { opacity: 1 - a, scale: 1 - 0.04 * a, y: -4 * a },
    to: { opacity: a, scale: 0.96 + 0.04 * a, y: 4 * (1 - a) },
  };
}
