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
  /** half the shortest side among the shapes: the bevel never grows past it. */
  readonly inner: number;
};

/**
 * the shader's slots, offset by `offset` (the item's spill around the group).
 * skips empty shapes; throws past `maxShapes`, since dropping one would lose
 * a card. callers with more paint them individually.
 */
export function packShapes(shapes: readonly GlassShape[], offset: number): PackedShapes {
  const rects: Quad[] = [];
  const radii: Quad[] = [];
  let inner = 0;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i]!;
    if (!(s.width > 0 && s.height > 0)) continue;
    if (rects.length === maxShapes) throw new Error(`glass: more than ${maxShapes} shapes; paint them individually`);
    rects.push([s.x + offset, s.y + offset, s.width, s.height]);
    radii.push([s.metrics.topLeft, s.metrics.topRight, s.metrics.bottomRight, s.metrics.bottomLeft]);
    const half = Math.min(s.width, s.height) / 2;
    inner = rects.length === 1 ? half : Math.min(inner, half);
  }
  const count = rects.length;
  while (rects.length < maxShapes) {
    rects.push([0, 0, 0, 0]);
    radii.push([0, 0, 0, 0]);
  }
  return { count: count, rects: rects, radii: radii, inner: inner };
}

/**
 * polynomial smooth minimum of two signed distances: the plain minimum,
 * pulled in by up to k/4 where they're within k of each other. the shader's
 * `smin`.
 */
export function smoothMin(a: number, b: number, k: number): number {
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
