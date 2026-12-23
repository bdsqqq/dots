/**
 * the control center's grid: layout.json's slots packed into rects
 * (../docs/CONTROLS.md, "place it"; ../docs/MATERIAL.md, "control center ·
 * 1280×800 landscape").
 *
 * four 88px columns, 12px gaps, 16px outer padding: 420 wide, right-aligned
 * by the window. a narrower screen gets two flexible columns, then one. the
 * gaps stay open: no slab joins the tiles. nothing here depends on what's
 * open: an expansion lifts over the grid (expandRect), it never reflows it.
 */

export const column = 88;
export const row = 88;
export const gap = 12;
export const padding = 16;
/** four columns and their gaps, plus the padding on both sides: 420. */
export const fullWidth = column * 4 + gap * 3 + padding * 2;

import { familyOf, radioGroupKey, radioIds, spanOf, visibleSlots, type Family, type Slot, type SlotSize } from "./layout.ts";

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** the panel's width on a screen: 420, or all of a narrower one. */
export function panelWidth(screenWidth: number): number {
  return Math.max(0, Math.min(screenWidth, fullWidth));
}

/** a tile spanning `rows` rows: rows × row + the gaps between them. */
export function spanHeight(rows: number): number {
  return rows * row + Math.max(0, rows - 1) * gap;
}

export function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

// --- slots: the layout.json packer.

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

// --- the panel: what ControlCenter.qml draws.

/** the tiles with their own qml; every other slot draws through Slot.qml. */
export type OwnTile = "connectivity" | "output" | "battery" | "display" | "sound";

export type PanelTile = {
  /** an OwnTile's name, or "slot:<key>": no layout key can collide with one. */
  readonly key: string;
  /** the vertical, "" for a group. */
  readonly id: string;
  /** every vertical whose detail opens from here, the group's members in order; `with` last. */
  readonly ids: readonly string[];
  /** the ones its card hosts under its own rows (layout.ts `with`). */
  readonly with: readonly string[];
  /** the view its card starts with: the vertical, "displays" for the brightness tile, "group". */
  readonly card: string;
  readonly family: Family;
  /** the glass outline (a disc's circle, not its cell) and its radius. */
  readonly rect: Rect;
  readonly radius: number;
};

/** one LiquidGlass pass: at most five tiles and the strip they span. */
export type PanelDraw = { readonly y: number; readonly height: number; readonly keys: readonly string[] };

export type PanelGrid = {
  readonly own: { readonly [T in OwnTile]: PanelTile | null };
  /** slots for Slot.qml, in layout order. */
  readonly slots: readonly PanelTile[];
  /** own and slots, in layout order. */
  readonly tiles: readonly PanelTile[];
  readonly draws: readonly PanelDraw[];
  /** bottom edge of the lowest tile plus the bottom padding. */
  readonly height: number;
};

export type PanelInput = {
  readonly width: number;
  readonly top: number;
  readonly slots: readonly Slot[];
  /** the registry's vertical ids. */
  readonly built: readonly string[];
};

/** the outline's radius at rest: discs and pills are round, cards 28, the group 32. */
export const familyRadius: { readonly [F in Family]: number } = { disc: 44, pill: 44, card: 28, member: 32 };

/**
 * the slot's own tile, by placement, size and target together: "output" made
 * a disc, or pointed at another vertical, is an ordinary slot. the group
 * tile switches wi-fi and bluetooth, so it stands only for a group with both.
 */
export function ownTileOf(slot: Slot): OwnTile | null {
  if (slot.size === "2x2") return slot.key === radioGroupKey && radioIds.every((id) => slot.ids.includes(id)) ? "connectivity" : null;
  const target = slot.key + " " + slot.size + " " + slot.id;
  if (target === "output 2x1 sound") return "output";
  if (target === "power 2x1 battery") return "battery";
  if (target === "screen 4x1 display") return "display";
  if (target === "volume 4x1 sound") return "sound";
  return null;
}

/**
 * every tile the panel shows. slots without a built vertical are dropped
 * before packing. so is a 2x2 other than "links": only that one has a drawing.
 */
export function layoutPanel(input: PanelInput): PanelGrid {
  const slots = visibleSlots(input.slots, input.built).filter((s) => s.size !== "2x2" || ownTileOf(s) !== null);
  const packed = packSlots({ width: input.width, top: input.top, slots: slots.map((s) => ({ key: s.key, size: s.size })) });
  const own: { [T in OwnTile]: PanelTile | null } = { connectivity: null, output: null, battery: null, display: null, sound: null };
  const generic: PanelTile[] = [];
  const tiles: PanelTile[] = [];
  const keyOf: { [key: string]: string } = Object.create(null);
  slots.forEach((slot, i) => {
    const name = ownTileOf(slot);
    const family = familyOf[slot.size];
    const guests: readonly string[] = (slot.size === "2x2" ? undefined : slot.with) ?? [];
    const ids: readonly string[] = slot.size === "2x2" ? slot.ids : (name === "display" ? ["display", "displays"] : [slot.id]).concat(guests);
    const tile: PanelTile = {
      key: name ?? "slot:" + slot.key,
      id: slot.size === "2x2" ? "" : slot.id,
      ids,
      with: guests,
      card: slot.size === "2x2" ? "group" : name === "display" ? "displays" : slot.id,
      family,
      rect: packed.placements[i]!.shape,
      radius: familyRadius[family],
    };
    if (name) own[name] = tile;
    else generic.push(tile);
    tiles.push(tile);
    keyOf[slot.key] = tile.key;
  });
  const draws = batchShapes(packed).map((keys): PanelDraw => {
    const rects = keys.map((key) => packed.byKey[key]!.rect);
    const y = Math.min(...rects.map((r) => r.y));
    return { y, height: Math.max(...rects.map((r) => r.y + r.height)) - y, keys: keys.map((key) => keyOf[key]!) };
  });
  return { own, slots: generic, tiles, draws, height: packed.height };
}

export function tileOfKey(grid: PanelGrid, key: string): PanelTile | null {
  return grid.tiles.find((t) => t.key === key) ?? null;
}

/**
 * which tile lifts for a vertical's detail: its own before a card that hosts
 * it; of several the one already out, else the first placed; "" when nothing
 * placed does.
 */
export function detailTile(grid: PanelGrid, id: string, expanded: string): string {
  const all = grid.tiles.filter((t) => t.ids.includes(id));
  const own = all.filter((t) => !t.with.includes(id));
  const from = own.length > 0 ? own : all;
  const out = from.find((t) => t.key === expanded) ?? from[0];
  return out ? out.key : "";
}

/** what the card out of tile `key` shows for a vertical: the host's own card for one it hosts, else its detail. */
export function detailView(grid: PanelGrid, key: string, id: string): string {
  const tile = tileOfKey(grid, key);
  return tile && tile.with.includes(id) ? tile.card : id;
}

/** the verticals drawn under `view` in the card out of tile `key`: the hosted ones, under the tile's own rows only. */
export function guestsOf(grid: PanelGrid, key: string, view: string): readonly string[] {
  const tile = tileOfKey(grid, key);
  return tile && tile.id !== "" && (view === tile.card || view === tile.id) ? tile.with : [];
}

/** the tile under a point of the grid, or null for a gap. */
export function tileAt(grid: PanelGrid, x: number, y: number): PanelTile | null {
  return grid.tiles.find((t) => x >= t.rect.x && x < t.rect.x + t.rect.width && y >= t.rect.y && y < t.rect.y + t.rect.height) ?? null;
}

/** the expansion key of a detail no tile shows: ipc and the launcher open those too. */
export const unplacedKey = "unplaced";
/**
 * where such a card grows from: a drop at the panel's top right, in past the
 * open card's corner (32), or it would show outside the curve.
 */
export function unplacedRect(width: number, top: number): Rect {
  const drop = 12;
  return rect(width - padding - 32 - drop, top, drop, drop);
}

/**
 * the verticals on screen, each once: every tile's own, and a group's
 * members only while its card (`view` "group") lists them. each one's
 * provider is held for as long as it's in here (ControlCenter.qml).
 */
export function shownVerticals(grid: PanelGrid, open: boolean, view: string): string[] {
  const out: string[] = [];
  if (open)
    for (const t of grid.tiles)
      if (t.id !== "" || view === "group") for (const id of t.ids) if (!out.includes(id)) out.push(id);
  return out;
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
