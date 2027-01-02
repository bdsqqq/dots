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
 * quadrant uses its own corner, capped at half the shorter side. a negative
 * radius is a concave cut instead: a disk of that radius (capped at the
 * shorter side) centred on that corner is removed from the whole rect, the
 * reverse arc a fillet needs (`hangingStack`). exact inside, a bound outside.
 * the shader's `sdRR`.
 */
export function roundedBoxDistance(px: number, py: number, rect: Quad, radii: Quad): number {
  const hx = rect[2] / 2;
  const hy = rect[3] / 2;
  const qx = px - rect[0] - hx;
  const qy = py - rect[1] - hy;
  const corner = qx < 0 ? (qy < 0 ? radii[0] : radii[3]) : qy < 0 ? radii[1] : radii[2];
  const r = Math.min(Math.max(corner, 0), Math.min(hx, hy));
  const dx = Math.abs(qx) - hx + r;
  const dy = Math.abs(qy) - hy + r;
  let d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  // corners in radii order: top-left, top-right, bottom-right, bottom-left.
  const cx = [-hx, hx, hx, -hx];
  const cy = [-hy, -hy, hy, hy];
  for (let i = 0; i < 4; i++) {
    const c = radii[i]!;
    if (c < 0) d = Math.max(d, Math.min(-c, 2 * Math.min(hx, hy)) - Math.hypot(qx - cx[i]!, qy - cy[i]!));
  }
  return d;
}

/**
 * a notification stack hanging from the top-right (../docs/MATERIAL.md, bezel
 * bleed): a `width` × `height` body flush right with a rounded bottom-left,
 * a reverse arc into the top edge left of it, and one under its bottom-right
 * into the right edge, each a `radius` square minus a disk at its
 * bottom-left corner. the attached top and right grow by `overscan` past the
 * window so they carry no bevel or rim. coordinates: the group's top-left is
 * (0, 0); the window's top-left is (0, overscan). each fillet reaches `lap`
 * px into the body, past its bevel: a plain-minimum union only reads a seam
 * where both distances are shallow, and there the body's own edge is the
 * outline. empty below 1px of height.
 */
export function hangingStack(width: number, height: number, radius: number, overscan: number, lap = 16): GlassShape[] {
  const corners = (bl: number): FrameMetrics => ({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: bl, padding: 0, border: 0 });
  if (!(height >= 1)) return [];
  return [
    { x: radius, y: 0, width: width + overscan, height: height + overscan, metrics: corners(Math.min(radius, height)) },
    { x: 0, y: 0, width: radius + lap, height: radius + overscan, metrics: corners(-radius) },
    { x: width, y: overscan + height - lap, width: radius + overscan, height: radius + lap, metrics: corners(-radius) },
  ];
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
 *
 * `bridge` is a panel hanging from this glass (notifications under the bar):
 * from/to are px along x from the contact rect's left, the panel's contact
 * span including its reverse arcs. the glass is black through the span at
 * every depth and tapers back to the edge fade over `taper` px either side.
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
      readonly bridge?: Bridge | null;
      readonly startVeil?: number;
      readonly endVeil?: number;
    };

/** what one glass is drawn with, in the names of shaders/liquidglass.frag; lengths in its own px. */
export type Lens = {
  readonly width: number;
  readonly height: number;
  readonly packed: PackedShapes;
  readonly merge: number;
  readonly progress: number;
  readonly tint: ResolvedTint;
  /** pourDrop, pourNeck and pourFrom, or null. */
  readonly pour: readonly [Quad, Quad, readonly [number, number, number]] | null;
  readonly spec: BevelSpec & { readonly [name in "refraction" | "rimLit" | "rimBottom" | "rimQuiet" | "rimDamp" | "edgeLight" | "edgeFrom" | "edgeFull" | "edgeGlow" | "ior" | "fresnel" | "contact" | "glare" | "glareRadius" | "shadow" | "shadowRadius" | "shadowOffsetY"]: number };
  readonly light: readonly [number, number];
};

/**
 * the same glass as niri takes it: 28 vectors in the order of
 * ../../niri/niri-shell-glass.patch's niri-shell-glass-v1.xml. quickshell fills
 * in where it is, its opacity and its clip (0 and 2) as the frame is made.
 */
export function niriLens(g: Lens): number[] {
  const { packed, tint, spec: s } = g;
  const none: Quad = [0, 0, 0, 0];
  const [drop, neck, from] = g.pour ?? [none, none, [0, 0, 0] as const];
  const vectors: (readonly number[])[] = [
    none,
    [g.width, g.height, packed.count, g.merge],
    none,
    [0, 0, g.progress, 0],
    ...packed.rects,
    ...packed.radii,
    drop, neck, [...from, 0],
    tint.ramp, tint.veil, tint.edges, tint.contact, tint.bridge,
    [s.bevelMax, s.bevelShare, s.bevelDepth, s.refraction],
    [s.rimLit, s.rimBottom, s.rimQuiet, s.rimDamp],
    [s.edgeLight, s.edgeFrom, s.edgeFull, s.edgeGlow],
    [s.ior, s.fresnel, s.contact, s.glare],
    [s.glareRadius, s.shadow, s.shadowRadius, 0],
    [...g.light, 0, s.shadowOffsetY],
  ];
  const all: number[] = [];
  for (const vector of vectors) for (const value of vector) all.push(value);
  return all;
}

/** a contact span along x and its shoulder taper, px. */
export type Bridge = { readonly from: number; readonly to: number; readonly taper: number };

/** the tokens a tint resolves against (design/Tokens.qml liquidGlass). */
export type TintSpec = {
  readonly stainedVeil: number;
  readonly clearVeil: number;
  readonly clearLift: number;
  readonly insetLift: number;
};

/**
 * the shader's `tintRamp`, `tintVeil`, `tintEdges`, `tintContact` and
 * `tintBridge`: ramp endpoints in painter px; start veil, end veil, base lift,
 * inset lift; fade lengths left, top, right, bottom (0 = not attached; all 0 =
 * the ramp); the contact rect [x0, y0, x1, y1] the edges measure from; the
 * bridge [x0, x1, taper, on] in painter px (on = 0: none). `bounds` is the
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
    if (edges.every((l) => l === 0)) return { ramp: [0, 0, 0, 0], veil: [end, end, spec.clearLift, spec.insetLift], edges: free, contact: free, bridge: free };
    const b = tint.bridge;
    const bridge: Quad = b && b.to > b.from ? [contact[0] + b.from, contact[0] + b.to, Math.max(b.taper, 1e-6), 1] : free;
    return { ramp: [0, 0, 0, 0], veil: [start, end, spec.clearLift, spec.insetLift], edges, contact, bridge };
  }
  if (tint !== null && typeof tint === "object") {
    const a = at(tint.from);
    const b = at(tint.to);
    return {
      ramp: [a[0], a[1], b[0], b[1]],
      veil: [tint.startVeil ?? 0.99, tint.endVeil ?? 0, spec.clearLift, spec.insetLift],
      edges: free,
      contact: free,
      bridge: free,
    };
  }
  const v = tint === "clear" ? spec.clearVeil : spec.stainedVeil;
  return { ramp: [0, 0, 0, 0], veil: [v, v, spec.clearLift, spec.insetLift], edges: free, contact: free, bridge: free };
}

export type ResolvedTint = { readonly ramp: Quad; readonly veil: Quad; readonly edges: Quad; readonly contact: Quad; readonly bridge: Quad };

/**
 * the veil at a pixel for any resolved tint: attached edges when any is set,
 * else the ramp. the shader's `veilAt`.
 */
export function tintVeilAt(px: number, py: number, t: ResolvedTint): number {
  if (t.edges.some((l) => l > 0)) return edgeVeilAt(px, py, t.contact, t.edges, t.veil[0], t.veil[1], t.bridge);
  return veilAt(px, py, t.ramp, t.veil[0], t.veil[1]);
}

/**
 * bezel bleed: t = the smallest clamped distance / length from each attached
 * side of `contact` (lengths left, top, right, bottom; 0 = free), mixed by
 * t^2.5 from `startVeil` to `endVeil`. outside the contact rect, 0 distance.
 * a `bridge` [x0, x1, taper, on] adds t = (px outside [x0, x1]) / taper:
 * black through the span, back to the edge fade at the shoulders.
 */
export function edgeVeilAt(px: number, py: number, contact: Quad, edges: Quad, startVeil: number, endVeil: number, bridge: Quad = [0, 0, 0, 0]): number {
  const dist = [px - contact[0], py - contact[1], contact[2] - px, contact[3] - py];
  let t = 1;
  for (let i = 0; i < 4; i++) {
    const l = edges[i] ?? 0;
    if (l > 0) t = Math.min(t, Math.min(Math.max((dist[i] ?? 0) / l, 0), 1));
  }
  if (bridge[3] > 0.5) t = Math.min(t, Math.min(Math.max(bridge[0] - px, px - bridge[1], 0) / bridge[2], 1));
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
 * the edge light: how much white is added at a pixel `dU` px from the outline
 * (negative inside) whose normal points `ny` down, before the outline's own
 * coverage. `light` is [strength, from, full, glow]. measured on siri's droplet:
 * straight down it is a line 1px wide, gone where the outline is 45 degrees
 * round. the veil dims it less than the content; none on black. the shader's `edgeLight`.
 */
export function edgeLightAlpha(dU: number, ny: number, veil: number, light: Quad): number {
  const t = Math.min(Math.max((ny - light[1]) / (light[2] - light[1]), 0), 1);
  const line = Math.max(Math.min(Math.max(dU + 1.5, 0), 1), light[3] * Math.exp(-Math.max(-dU, 0) / 1.5));
  return light[0] * t * t * (3 - 2 * t) * line * (1 - veil * veil);
}

/**
 * how much of the rim survives at x: 0 inside a bridge's span, where a panel
 * hangs from this glass and the outline continues into it, 1 elsewhere, over
 * 1px. the shader's rim mask in `shade`.
 */
export function bridgeRim(px: number, bridge: Quad): number {
  if (bridge[3] < 0.5) return 1;
  const s = (e0: number, e1: number, x: number) => {
    const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
    return t * t * (3 - 2 * t);
  };
  return 1 - s(bridge[0] - 0.5, bridge[0] + 0.5, px) * (1 - s(bridge[1] - 0.5, bridge[1] + 0.5, px));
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
 * re-anchored by a margin, say). LiquidGlass.origin uses it.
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

export type Size = { readonly width: number; readonly height: number };
export type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

// Fractional offsets change bilinear rounding. Only use grids checked
// against the full image, with both output edges on physical pixels.
export function glassAligned(width: number, height: number, scale: number): boolean {
  return (scale === 1.25 || scale === 1.5) && width > 0 && height > 0
    && Number.isInteger(width * scale) && Number.isInteger(height * scale);
}

/**
 * The logical width to capture for at least `columns`. Without dmabufs Qt pads a
 * row to 256 bytes, 64 physical px, and a niri without
 * niri-screencopy-stride.patch disconnects a client whose region has any other
 * stride than it said. so only widths that need no padding.
 */
export function captureSpan(columns: number, scale: number): number {
  const step = scale === 1.5 ? 128 : 256;
  return Math.ceil(columns / step) * step;
}

/**
 * Provider texels covering the glass, in physical output pixels. Anchor to
 * the nearest edge where possible so moving within a corner doesn't move
 * the copy. A power-of-two divisor preserves the sampler's original rounding
 * (liquidglass.frag); never pad *past* the screen, where a rim clamps.
 */
export function glassTile(out: Size, area: Box, scale: number): Box {
  const axis = (length: number, start: number, end: number) => {
    const limit = length * scale;
    const lo = Math.max(0, Math.floor(start * scale));
    const hi = Math.min(limit, Math.ceil(end * scale));
    let span = 256;
    while (span < hi - lo) span *= 2;
    span = Math.min(span, limit);
    return { start: hi <= span ? 0 : Math.min(lo, limit - span), span };
  };
  const x = axis(out.width, area.x, area.x + area.width);
  const y = axis(out.height, area.y, area.y + area.height);
  return { x: x.start, y: y.start, width: x.span, height: y.span };
}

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
