/**
 * shape packing and the merge field for LiquidGlass.qml (see ../docs/DESIGN.md,
 * "one outline, one rim"). one LiquidGlass draws up to `maxShapes` rounded
 * rects as one body: their signed distances fold through `smoothMin`, so
 * shapes closer than k/2 grow a neck and share one bevel and rim.
 *
 * shaders/liquidglass.frag mirrors `smoothMin` and `roundedBoxDistance`
 * (smin, sdRR); change them together. `fillCrop` places the bar's wallpaper
 * (GlassBackdrop.qml). `packShapes` and `fillCrop` run in qml: build.ts
 * bundles this file into FrameLogic.js, so keep to syntax qml's engine runs.
 */
import type { FrameMetrics } from "./frame.ts";

/** the shader has five named rect/radii slots, enough for the control center's cards. */
export const maxShapes = 5;

/** a shape in the group's own coordinates (logical px) with its frame's resolved radii. */
export type GlassShape = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly metrics: FrameMetrics;
};

/** [x, y, width, height] and [topLeft, topRight, bottomRight, bottomLeft]. */
export type Quad = readonly [number, number, number, number];

/** what LiquidGlass binds: `count` live slots, the rest zero. */
export type PackedShapes = {
  readonly count: number;
  readonly rects: readonly Quad[];
  readonly radii: readonly Quad[];
};

/**
 * the shader's slots, offset by `offset` (the item's spill around the group).
 * skips empty shapes; throws past `maxShapes`, since dropping one would lose
 * a card. callers with more paint them individually.
 */
export function packShapes(shapes: readonly GlassShape[], offset: number): PackedShapes {
  const rects: Quad[] = [];
  const radii: Quad[] = [];
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i]!;
    if (!(s.width > 0 && s.height > 0)) continue;
    if (rects.length === maxShapes) throw new Error(`glass: more than ${maxShapes} shapes; paint them individually`);
    rects.push([s.x + offset, s.y + offset, s.width, s.height]);
    radii.push([s.metrics.topLeft, s.metrics.topRight, s.metrics.bottomRight, s.metrics.bottomLeft]);
  }
  const count = rects.length;
  while (rects.length < maxShapes) {
    rects.push([0, 0, 0, 0]);
    radii.push([0, 0, 0, 0]);
  }
  return { count: count, rects: rects, radii: radii };
}

/** the bevel tokens (design/Tokens.qml liquidGlass), bound as the shader's `bevel`. */
export type BevelSpec = { readonly bevelMax: number; readonly bevelShare: number; readonly bevelDepth: number };

/**
 * a shape's bevel width (../docs/MATERIAL.md): `bevelMax` logical px or
 * `bevelShare` of its shortest side, whichever is less, so a small pill gets
 * a proportionally deep bevel and a big card stops at the cap. the glass is
 * `bevelDepth` × this thick. the shader's `bevelOf`.
 */
export function bevelWidth(rect: Quad, spec: BevelSpec): number {
  return Math.min(spec.bevelMax, spec.bevelShare * Math.min(rect[2], rect[3]));
}

/**
 * the bevel width at (px, py) in a stack: each shape's width, weighted by
 * exp(−(d − nearest) / 4) on its signed distance, so it stays continuous
 * where merged shapes meet. at least 1. the shader's `bevelAt`.
 */
export function blendBevel(px: number, py: number, packed: PackedShapes, spec: BevelSpec): number {
  let lo = Infinity;
  const d: number[] = [];
  for (let i = 0; i < packed.count; i++) {
    d.push(roundedBoxDistance(px, py, packed.rects[i]!, packed.radii[i]!));
    lo = Math.min(lo, d[i]!);
  }
  let sw = 0;
  let sb = 0;
  for (let i = 0; i < packed.count; i++) {
    const wt = Math.exp(-(d[i]! - lo) / 4);
    sw += wt;
    sb += wt * bevelWidth(packed.rects[i]!, spec);
  }
  return Math.max(sw > 0 ? sb / sw : 1, 1);
}

/**
 * polynomial smooth minimum of two signed distances: the plain minimum,
 * pulled in by up to k/4 where they're within k of each other. k = 0 (the
 * default `merge`) is the plain minimum, before any division by k. the
 * shader's `smin`.
 */
export function smoothMin(a: number, b: number, k: number): number {
  if (!(k > 0)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.min(a, b) - (h * h) / (4 * k);
}

/**
 * signed distance from (px, py) to a rounded rect, negative inside; each
 * quadrant uses its own corner, capped at half the shorter side. the shader's
 * `sdRR`.
 */
export function roundedBoxDistance(px: number, py: number, rect: Quad, radii: Quad): number {
  const hx = rect[2] / 2;
  const hy = rect[3] / 2;
  const qx = px - rect[0] - hx;
  const qy = py - rect[1] - hy;
  const corner = qx < 0 ? (qy < 0 ? radii[0] : radii[3]) : qy < 0 ? radii[1] : radii[2];
  const r = Math.min(corner, Math.min(hx, hy));
  const dx = Math.abs(qx) - hx + r;
  const dy = Math.abs(qy) - hy + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

/**
 * a glass's tint (../docs/MATERIAL.md, "material contract"): `stained` (the
 * default, black veil), `clear` (none), or a fade between two points given as
 * fractions of the glass's visible bounds, from `startVeil` (default .99) to
 * `endVeil` (default 0). one per painter: joined shapes share one ramp.
 * clear glass still carries a faint veil (`clearVeil`), so it dims what's
 * behind it and the ink below has a narrower range to beat.
 *
 * or bezel bleed (../docs/MATERIAL.md): `attached` names the physical sides the
 * glass touches, each with its fade length in px. black (`startVeil`, default
 * 1) at a contact, opening to `endVeil` (default `clearVeil`) by t^2.5, where
 * t is the smallest distance / length over the attached sides, so a corner
 * stays black on either edge. `overscan` px past each attached side (glass
 * grown off screen) stays black and doesn't count toward the distance.
 */
export type Tint =
  | "stained"
  | "clear"
  | {
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
      readonly startVeil?: number;
      readonly endVeil?: number;
    }
  | {
      readonly attached: { readonly left?: number; readonly top?: number; readonly right?: number; readonly bottom?: number };
      readonly overscan?: number;
      readonly startVeil?: number;
      readonly endVeil?: number;
    };

/** the tokens a tint resolves against (design/Tokens.qml liquidGlass). */
export type TintSpec = {
  readonly stainedVeil: number;
  readonly clearVeil: number;
  readonly clearLift: number;
  readonly insetLift: number;
};

/**
 * the shader's `tintRamp`, `tintVeil`, `tintEdges` and `tintContact`: ramp
 * endpoints in painter px; start veil, end veil, base lift, inset lift; fade
 * lengths left, top, right, bottom (0 = not attached; all 0 = the ramp); the
 * contact rect [x0, y0, x1, y1] the edges measure from. `bounds` is the
 * visible glass [x, y, width, height] in painter px. an unknown tint is stained.
 */
export function resolveTint(tint: Tint | null | undefined, bounds: Quad, spec: TintSpec): ResolvedTint {
  const at = (f: readonly [number, number]): [number, number] => [bounds[0] + f[0] * bounds[2], bounds[1] + f[1] * bounds[3]];
  // no spread: qml's js engine rejects object spread in FrameLogic.js.
  const free: Quad = [0, 0, 0, 0];
  if (tint !== null && typeof tint === "object" && "attached" in tint) {
    const s = tint.attached;
    const len = (l: number | undefined) => Math.max(l ?? 0, 0);
    const edges: Quad = [len(s.left), len(s.top), len(s.right), len(s.bottom)];
    const o = Math.max(tint.overscan ?? 0, 0);
    const contact: Quad = [
      bounds[0] + (edges[0] > 0 ? o : 0),
      bounds[1] + (edges[1] > 0 ? o : 0),
      bounds[0] + bounds[2] - (edges[2] > 0 ? o : 0),
      bounds[1] + bounds[3] - (edges[3] > 0 ? o : 0),
    ];
    const start = tint.startVeil ?? 1;
    const end = tint.endVeil ?? spec.clearVeil;
    // nothing attached: no black source (../docs/MATERIAL.md), the clear end.
    if (edges.every((l) => l === 0)) return { ramp: [0, 0, 0, 0], veil: [end, end, spec.clearLift, spec.insetLift], edges: free, contact: free };
    return { ramp: [0, 0, 0, 0], veil: [start, end, spec.clearLift, spec.insetLift], edges, contact };
  }
  if (tint !== null && typeof tint === "object") {
    const a = at(tint.from);
    const b = at(tint.to);
    return {
      ramp: [a[0], a[1], b[0], b[1]],
      veil: [tint.startVeil ?? 0.99, tint.endVeil ?? 0, spec.clearLift, spec.insetLift],
      edges: free,
      contact: free,
    };
  }
  const v = tint === "clear" ? spec.clearVeil : spec.stainedVeil;
  return { ramp: [0, 0, 0, 0], veil: [v, v, spec.clearLift, spec.insetLift], edges: free, contact: free };
}

export type ResolvedTint = { readonly ramp: Quad; readonly veil: Quad; readonly edges: Quad; readonly contact: Quad };

/**
 * the veil at a pixel for any resolved tint: attached edges when any is set,
 * else the ramp. the shader's `veilAt`.
 */
export function tintVeilAt(px: number, py: number, t: ResolvedTint): number {
  if (t.edges.some((l) => l > 0)) return edgeVeilAt(px, py, t.contact, t.edges, t.veil[0], t.veil[1]);
  return veilAt(px, py, t.ramp, t.veil[0], t.veil[1]);
}

/**
 * bezel bleed: t = the smallest clamped distance / length from each attached
 * side of `contact` (lengths left, top, right, bottom; 0 = free), mixed by
 * t^2.5 from `startVeil` to `endVeil`. outside the contact rect, 0 distance.
 */
export function edgeVeilAt(px: number, py: number, contact: Quad, edges: Quad, startVeil: number, endVeil: number): number {
  const dist = [px - contact[0], py - contact[1], contact[2] - px, contact[3] - py];
  let t = 1;
  for (let i = 0; i < 4; i++) {
    const l = edges[i] ?? 0;
    if (l > 0) t = Math.min(t, Math.min(Math.max((dist[i] ?? 0) / l, 0), 1));
  }
  return Math.min(Math.max(startVeil + (endVeil - startVeil) * Math.pow(t, 2.5), 0), 1);
}

/**
 * the veil at a pixel: its undisplaced position projected onto the ramp, t
 * clamped to 0–1, mixed by t^2.5 so the glass opens late. coincident endpoints
 * keep the start value. the shader's `veilAt`.
 */
export function veilAt(px: number, py: number, ramp: Quad, startVeil: number, endVeil: number): number {
  const abx = ramp[2] - ramp[0];
  const aby = ramp[3] - ramp[1];
  const len2 = abx * abx + aby * aby;
  const t = len2 > 1e-6 ? Math.min(Math.max(((px - ramp[0]) * abx + (py - ramp[1]) * aby) / len2, 0), 1) : 0;
  return Math.min(Math.max(startVeil + (endVeil - startVeil) * Math.pow(t, 2.5), 0), 1);
}

/**
 * one channel after refraction, Fresnel, contact and glare: clamped, lifted
 * toward white by `lift` scaled by how clear the glass is (not over a null
 * source), then multiplied by 1 − veil. the shader's finish in `shade`.
 */
export function finishGlass(channel: number, veil: number, lift: number, hasBackdrop: boolean): number {
  const l = hasBackdrop ? lift * (1 - veil) : 0;
  const c = Math.min(Math.max(channel, 0), 1);
  return (c + (1 - c) * l) * (1 - veil);
}

/**
 * the white inner rim's alpha at depth `dIn` (logical px inside the outline)
 * with outward normal (nx, ny), y down: `lit` toward the top-left light,
 * `bottom` along the bottom, `quiet` elsewhere, damped by `damp` × veil.
 * 1px wide. the shader's rim in `shade`.
 */
export function rimAlpha(nx: number, ny: number, dIn: number, veil: number, rim: Quad): number {
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
    return t * t * (3 - 2 * t);
  };
  const m = 1 - smooth(0.5, 1, Math.max(dIn, 0));
  const nl = (nx * -Math.SQRT1_2) + (ny * -Math.SQRT1_2);
  // nl^4: the straight top and left sides (nl = .71) get lit × .25, the quiet value.
  const a = Math.max(rim[2], Math.max(rim[0] * Math.pow(Math.max(nl, 0), 4), rim[1] * Math.pow(Math.max(ny, 0), 2)));
  return Math.min(Math.max(m * a * (1 - rim[3] * veil), 0), 1);
}

/**
 * vibrant ink: which glyph set reads on a glass face, from the backdrop under
 * it. Apple's clear glass flips its labels and symbols light ↔ dark with what's
 * behind (WWDC25 219, 323); no keyline. "light" is glassInk, "dark" glassInkDark.
 */
export type InkTone = "light" | "dark";

/**
 * the WCAG relative luminance where white and black text tie (both ≈4.58:1):
 * (1.05 / (Y + .05)) = ((Y + .05) / .05) → Y = √(1.05 × .05) − .05.
 */
export const inkFlip = Math.sqrt(1.05 * 0.05) - 0.05;

/** an sRGB channel (0–1) to linear light. */
export function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * the face's mean relative luminance from RGBA bytes of the backdrop under it
 * (a small, downscaled grab): each channel finished as the shader does
 * (`finishGlass`, without refraction or rim), then averaged as linear Y.
 * empty input reads as black.
 */
export function faceLuminance(rgba: ArrayLike<number>, veil: number, lift: number): number {
  const cells = cellLuminance(rgba, veil, lift);
  if (cells.length === 0) return 0;
  return cells.reduce((sum, y) => sum + y, 0) / cells.length;
}

/**
 * per-pixel relative luminance of the same grab, finished like
 * `faceLuminance`: row-major, one value per RGBA quad. kept so a face's
 * children can read the part of the grab under them (`regionLuminance`).
 */
export function cellLuminance(rgba: ArrayLike<number>, veil: number, lift: number): number[] {
  const n = Math.floor(rgba.length / 4);
  const cells: number[] = [];
  for (let i = 0; i < n; i++) {
    const ch = (k: number) => toLinear(finishGlass((rgba[i * 4 + k] ?? 0) / 255, veil, lift, true));
    cells.push(0.2126 * ch(0) + 0.7152 * ch(1) + 0.0722 * ch(2));
  }
  return cells;
}

/**
 * the mean luminance of the part of a `grid`×`grid` cell map under a box,
 * given as fractions of the face (0–1, clamped): each cell weighted by how
 * much of it the box covers. a box with no area reads the cell under its
 * corner. per-region vibrant ink: a label over the bright half of a split face
 * reads that half, not the whole face's average.
 */
export function regionLuminance(cells: ArrayLike<number>, grid: number, x0: number, y0: number, x1: number, y1: number): number {
  if (cells.length < grid * grid || grid < 1) return 0;
  const clamp = (v: number) => Math.min(Math.max(v * grid, 0), grid);
  const ax = clamp(Math.min(x0, x1)), bx = clamp(Math.max(x0, x1));
  const ay = clamp(Math.min(y0, y1)), by = clamp(Math.max(y0, y1));
  if (bx - ax <= 0 || by - ay <= 0) {
    const cx = Math.min(Math.floor(ax), grid - 1), cy = Math.min(Math.floor(ay), grid - 1);
    return cells[cy * grid + cx] ?? 0;
  }
  let sum = 0, area = 0;
  for (let cy = Math.floor(ay); cy < Math.ceil(by); cy++) {
    const h = Math.min(by, cy + 1) - Math.max(ay, cy);
    for (let cx = Math.floor(ax); cx < Math.ceil(bx); cx++) {
      const w = Math.min(bx, cx + 1) - Math.max(ax, cx);
      sum += (cells[cy * grid + cx] ?? 0) * w * h;
      area += w * h;
    }
  }
  return area > 0 ? sum / area : 0;
}

/** the ink for a face of luminance `y`: dark past `inkFlip`, light otherwise. */
export function pickInkTone(y: number): InkTone {
  return y > inkFlip ? "dark" : "light";
}

/** the geometry a qml Item exposes; `parent` is null at the window's root. */
export type Placed = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly parent: Placed | null;
};

/**
 * a key for where `item` sits relative to `to`: its size and the position of
 * every ancestor of both, up to their roots. qml doesn't track mapToItem, but
 * it does track every property read during a binding, so a binding that calls
 * this re-evaluates whenever any ancestor moves or is reparented (a loader
 * re-anchored by a margin, say). LiquidGlass.origin and VibrantInk.footprint
 * share it; VibrantInk also uses the key to drop superseded grabs.
 */
export function placementKey(item: Placed | null, to: Placed | null): string {
  if (!item || !to) return "";
  const chain = (start: Placed): string => {
    const parts: string[] = [];
    for (let p: Placed | null = start; p; p = p.parent) parts.push(p.x + "," + p.y);
    return parts.join(";");
  };
  return item.width + "x" + item.height + "|" + chain(item) + "|" + chain(to);
}

/**
 * where `item` sits inside `ancestor`: its size and every position from it up
 * to (not including) `ancestor`. like `placementKey`, for bindings, but blind to
 * moves of `ancestor` itself, so scrolling a whole card doesn't re-read its
 * children's regions.
 */
export function relativeKey(item: Placed | null, ancestor: Placed | null): string {
  if (!item || !ancestor) return "";
  const parts: string[] = [item.width + "x" + item.height];
  for (let p: Placed | null = item; p && p !== ancestor; p = p.parent) parts.push(p.x + "," + p.y);
  return parts.join(";");
}

export type Size = { readonly width: number; readonly height: number };
export type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/**
 * the part of a wallpaper, in image px, that swaybg's `-m fill` shows on an
 * output: scaled to cover it and centred, the overflow cropped. swaybg's
 * background-image.c does this per buffer; the aspect ratio, and so the crop,
 * is the same in logical and physical px.
 */
export function fillCrop(output: Size, image: Size): Box {
  const scale = Math.max(output.width / image.width, output.height / image.height);
  const width = output.width / scale;
  const height = output.height / scale;
  return { x: (image.width - width) / 2, y: (image.height - height) / 2, width: width, height: height };
}
