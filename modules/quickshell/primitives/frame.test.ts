/**
 * frame.ts's radius resolution, and the FrameLogic.js bundle qml loads.
 *
 * and glass.ts's shape packing and merge field, which shaders/liquidglass.frag mirrors,
 * and the swaybg fill crop the bar's wallpaper uses.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/frame.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { allCorners, cornerBits, resolveFrame, type FrameInput, type FrameMetrics } from "./frame.ts";
import { renderLogic } from "./build.ts";
import { springSettled, springStep, type Spring } from "./knob.ts";
import { bevelWidth, blendBevel, bridgeRim, captureSpan, edgeLightAlpha, fillCrop, hangingStack, finishGlass, maxShapes, placementKey, packShapes, resolveTint, rimAlpha, roundedBoxDistance, smoothMin, tintVeilAt, veilAt, type PackedShapes, type Quad, type Size } from "./glass.ts";

/** a 20 / 16 card, the OSD's role, as a root. */
const card = resolveFrame({ radius: 20, padding: 16, border: 0, margin: 0, mask: allCorners, fit: "nested", outer: null, width: 200, height: 100 });

function frame(overrides: Partial<FrameInput>): FrameMetrics {
  return resolveFrame({ radius: 8, padding: 0, border: 0, margin: 0, mask: allCorners, fit: "nested", outer: card, width: 100, height: 100, ...overrides });
}

function radii(metrics: FrameMetrics): readonly number[] {
  return [metrics.topLeft, metrics.topRight, metrics.bottomRight, metrics.bottomLeft];
}

function outer(radius: number, padding: number, border = 0): FrameMetrics {
  return { topLeft: radius, topRight: radius, bottomRight: radius, bottomLeft: radius, padding, border };
}

test("a root uses its declared radius and publishes its own inset", () => {
  assert.deepEqual(card, { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20, padding: 16, border: 0 });
  assert.deepEqual(radii(frame({ outer: null, radius: -3 })), [0, 0, 0, 0], "negative declared radius counts as 0");
});

test("force ignores the outer frame, including a square stage at 0", () => {
  assert.deepEqual(radii(frame({ fit: "force", outer: outer(20, 2), radius: 0 })), [0, 0, 0, 0]);
  assert.deepEqual(radii(frame({ fit: "force", outer: outer(20, 2), radius: 6 })), [6, 6, 6, 6]);
});

test("nested below the switch derives from the outer radius minus the whole inset", () => {
  // launcher panel 24 / 7 with a 1px border: 8 net, so a field at 8 gets 16.
  assert.deepEqual(radii(frame({ outer: outer(24, 7, 1) })), [16, 16, 16, 16]);
  // inset 15 is still below the switch.
  assert.deepEqual(radii(frame({ outer: outer(20, 15) })), [5, 5, 5, 5]);
  // the margin is signed: the design's row highlight, 16 − 8 = 8 inset, radius 12.
  assert.deepEqual(radii(frame({ outer: card, margin: -8 })), [12, 12, 12, 12]);
  // per corner: each derives from its own outer corner.
  const mixed: FrameMetrics = { topLeft: 20, topRight: 0, bottomRight: 10, bottomLeft: 4, padding: 4, border: 0 };
  assert.deepEqual(radii(frame({ outer: mixed })), [16, 2, 6, 2]);
});

test("the launcher panel, 24 / 8 with no border, nests its fields and rows at 16", () => {
  const panel = resolveFrame({ radius: 24, padding: 8, border: 0, margin: 0, mask: allCorners, fit: "nested", outer: null, width: 460, height: 300 });
  assert.deepEqual(radii(panel), [24, 24, 24, 24]);
  // field (40 high) and result row (44 high): 24 − 8 = 16, under the 20 / 22 cap.
  assert.deepEqual(radii(frame({ outer: panel, width: 400, height: 40 })), [16, 16, 16, 16]);
  assert.deepEqual(radii(frame({ outer: panel, width: 444, height: 44 })), [16, 16, 16, 16]);
  // the 40px back button keeps 16 too; the cap only bites below 32.
  assert.deepEqual(radii(frame({ outer: panel, width: 40, height: 40 })), [16, 16, 16, 16]);
});

test("nested at or above the switch uses the declared radius", () => {
  assert.deepEqual(radii(frame({ outer: outer(20, 16) })), [8, 8, 8, 8]);
  assert.deepEqual(radii(frame({ outer: outer(20, 15, 1) })), [8, 8, 8, 8], "border counts toward the inset");
  assert.deepEqual(radii(frame({ outer: outer(40, 12), margin: 4 })), [8, 8, 8, 8], "margin counts toward the inset");
});

test("nested never derives below 2, unless the declared radius is smaller", () => {
  assert.deepEqual(radii(frame({ outer: outer(8, 12) })), [2, 2, 2, 2]);
  assert.deepEqual(radii(frame({ outer: outer(8, 12), radius: 1 })), [1, 1, 1, 1]);
  assert.deepEqual(radii(frame({ outer: outer(8, 12), radius: 0 })), [0, 0, 0, 0]);
});

test("covers sit on the outer outline minus its border, with no floor; masks square the rest", () => {
  const bordered = outer(24, 7, 1);
  assert.deepEqual(radii(frame({ fit: "cover", outer: bordered })), [23, 23, 23, 23]);
  assert.deepEqual(radii(frame({ fit: "start", outer: bordered })), [23, 23, 0, 0]);
  assert.deepEqual(radii(frame({ fit: "end", outer: bordered })), [0, 0, 23, 23]);
  assert.deepEqual(radii(frame({ fit: "cover", outer: outer(1, 4, 1) })), [0, 0, 0, 0], "no 2px floor");
  assert.deepEqual(radii(frame({ fit: "cover", outer: bordered, radius: 0 })), [23, 23, 23, 23], "declared radius doesn't apply");
});

test("covers need outer metrics, and unknown fits are rejected", () => {
  for (const fit of ["cover", "start", "end"] as const) {
    assert.throws(() => frame({ fit, outer: null }), /needs outer metrics/);
  }
  assert.throws(() => frame({ fit: "stretch" as FrameInput["fit"] }), /unknown fit/);
});

test("the explicit mask applies last and squares its cleared corners", () => {
  const top = cornerBits.topLeft | cornerBits.topRight;
  assert.deepEqual(radii(frame({ outer: null, mask: top })), [8, 8, 0, 0]);
  assert.deepEqual(radii(frame({ fit: "cover", outer: card, mask: cornerBits.bottomLeft })), [0, 0, 0, 20]);
  assert.deepEqual(radii(frame({ outer: null, mask: 0 })), [0, 0, 0, 0]);
});

test("each radius is capped at half the shorter side", () => {
  assert.deepEqual(radii(frame({ outer: null, radius: 20, width: 200, height: 18 })), [9, 9, 9, 9]);
  assert.deepEqual(radii(frame({ outer: null, radius: 20, width: 0, height: 40 })), [0, 0, 0, 0]);
  assert.deepEqual(radii(frame({ fit: "cover", outer: outer(30, 4), width: 30, height: 100 })), [15, 15, 15, 15]);
});

const k = 24;
const r24: Quad = [24, 24, 24, 24];
/** two full-width rounded lobes stacked with a vertical gap, sampled midway across it. */
function gapField(gap: number, x = 230): number {
  const top: Quad = [0, 0, 460, 52];
  const bottom: Quad = [0, 52 + gap, 460, 200];
  const y = 52 + gap / 2;
  return smoothMin(roundedBoxDistance(x, y, top, r24), roundedBoxDistance(x, y, bottom, r24), k);
}

test("smooth min is the plain min apart, and pulls in by k/4 where the fields meet", () => {
  assert.equal(smoothMin(-3, 30, k), -3, "at least k apart: untouched");
  assert.equal(smoothMin(5, 5, k), 5 - k / 4, "equal: the deepest pull");
  assert.equal(smoothMin(2, 10, k), 2 - (16 * 16) / (4 * k));
  assert.equal(smoothMin(7, -1, k), smoothMin(-1, 7, k), "symmetric");
});

test("at k = 24 an 8px gap joins and a 16px gap stays clear (the design's numbers)", () => {
  // midway across 8px: 4 − 6 = −2, inside; across 16px: 8 − 6 = 2, outside.
  assert.ok(Math.abs(gapField(8) - -2) < 1e-9);
  assert.ok(Math.abs(gapField(16) - 2) < 1e-9);
  // the join closes at k / 2: exactly on the outline at a 12px gap.
  assert.ok(Math.abs(gapField(12)) < 1e-9);
});

test("the launcher's lobes meet on a seam and pinch to a waist, not a straight wall", () => {
  // lobes that touch (gap 0) merge 6px deep along the seam's middle...
  assert.equal(gapField(0), -k / 4);
  // ...but the outer corners round in toward the seam, so the side edge
  // pulls in: at the seam the body starts 6px in from x = 0, not at it.
  assert.ok(gapField(0, 0) > 0, "corner region at the side is outside: a waist");
  assert.ok(gapField(0, 6.01) < 0 && gapField(0, 5.99) > 0);
});

/**
 * shade()'s bevel in shaders/liquidglass.frag: the refracted sample offset,
 * normal and depth at p, with the launcher's spec (design/Tokens.qml liquidGlass).
 * mirrors the shader line for line; change them together.
 */
const bevelSpec = { bevelMax: 14, bevelShare: 0.16, bevelDepth: 3 };

function bevelSample(map: (x: number, y: number) => number, px: number, py: number, packed: PackedShapes, progress = 1) {
  const refraction = 2, ior = 1.5, glareRadius = 3;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const prof = (x: number) => Math.pow(Math.max(1 - Math.pow(1 - clamp(x, 0, 1), 4), 0), 0.25);
  let dIn = Math.max(-map(px, py), 0);
  const w = blendBevel(px, py, packed, bevelSpec);
  const thickness = bevelSpec.bevelDepth * w;
  let nx = 0, ny = 0;
  if (dIn < Math.max(w, glareRadius * 3) + 2) {
    const e = 0.75;
    const gx = map(px + e, py) - map(px - e, py);
    const gy = map(px, py + e) - map(px, py - e);
    const gl = Math.hypot(gx, gy);
    if (gl > 1e-6) { nx = gx / gl; ny = gy / gl; }
    dIn /= Math.max(gl / 1.5, 0.05);
  }
  const x = dIn / w;
  let hgt = 1, slope = 0;
  if (x < 1) {
    const xc = Math.max(x, 0.002);
    hgt = prof(xc);
    const xa = Math.max(xc - 0.002, 0), xb = Math.min(xc + 0.002, 1);
    slope = (prof(xb) - prof(xa)) / (xb - xa) * thickness / w;
  }
  const nl = Math.hypot(nx * slope, ny * slope, 1);
  const N = [nx * slope / nl, ny * slope / nl, 1 / nl] as const;
  // glsl refract(I = (0, 0, -1), N, eta)
  const eta = 1 / ior;
  const cosI = -N[2];
  const kk = 1 - eta * eta * (1 - cosI * cosI);
  const s = kk < 0 ? 0 : -(eta * cosI + Math.sqrt(kk));
  const R = [s * N[0], s * N[1], -eta + s * N[2]] as const;
  const scale = hgt * thickness * refraction / Math.max(-R[2], 0.06) * progress;
  return { dx: R[0] * scale, dy: R[1] * scale, nx, ny, dIn };
}

/** two rects with the launcher's 24px corners, packed with no offset. */
function packed2(a: Quad, b: Quad): PackedShapes {
  const m = { topLeft: 24, topRight: 24, bottomRight: 24, bottomLeft: 24, padding: 0, border: 0 };
  return packShapes([a, b].map(r => ({ x: r[0], y: r[1], width: r[2], height: r[3], metrics: m })), 0);
}

/** one rect with every corner at `radius`, packed with no offset. */
function packed1(r: Quad, radius: number): PackedShapes {
  const m = { topLeft: radius, topRight: radius, bottomRight: radius, bottomLeft: radius, padding: 0, border: 0 };
  return packShapes([{ x: r[0], y: r[1], width: r[2], height: r[3], metrics: m }], 0);
}

test("the bevel is min(14, 16% of the shortest side), 3× as thick, per shape", () => {
  assert.equal(bevelWidth([0, 0, 200, 60], bevelSpec), 0.16 * 60);
  assert.equal(bevelWidth([0, 0, 288, 200], bevelSpec), 14, "capped");
  // in a stack each shape keeps its own: the pill's 9.6 at its outer edge, the card's 14 at its own.
  const packed = packed2([0, 0, 460, 60], [0, 60, 460, 240]);
  assert.ok(Math.abs(blendBevel(230, 0, packed, bevelSpec) - 9.6) < 0.01);
  assert.ok(Math.abs(blendBevel(230, 300, packed, bevelSpec) - 14) < 0.01);
});

test("a 60px pill's bevel travels ~.58 of its height, mirrors the far rim, and leaves the centre flat", () => {
  const rect: Quad = [0, 0, 200, 60];
  const packed = packed1(rect, 30);
  const map = (x: number, y: number) => roundedBoxDistance(x, y, rect, [30, 30, 30, 30]);
  let peak = 0;
  for (let y = 0.05; y < 30; y += 0.05) peak = Math.max(peak, Math.abs(bevelSample(map, 100, y, packed).dy));
  assert.ok(Math.abs(peak / 60 - 0.58) < 0.03, `peak travel ${peak.toFixed(2)}px = ${(peak / 60).toFixed(3)} of 60`);
  // reversal: walking down from the top edge, the sampled row runs back up
  // (the far side's features arrive in mirrored order) and starts past the middle.
  const src = (y: number) => y + bevelSample(map, 100, y, packed).dy;
  assert.ok(src(0.5) > 30, "the outermost rim samples past the middle");
  assert.ok(src(1) > src(3) && src(3) > src(5), "mirrored: source rows decrease as the pixel moves inward");
  // flat centre: past the bevel, no displacement at all.
  for (const [x, y] of [[100, 30], [100, 12], [40, 30], [160, 20]] as const) {
    const s = bevelSample(map, x, y, packed);
    assert.equal(Math.hypot(s.dx, s.dy), 0, `centre at ${x},${y}`);
  }
});

test("the bevel stays flat across a merged join and still refracts at the outer edge and waist", () => {
  // the launcher: two 460-wide lobes touching at y = 60, bevels 9.6 and 14.
  const seam = 60;
  const top: Quad = [0, 0, 460, seam];
  const bottom: Quad = [0, seam, 460, 240];
  const packed = packed2(top, bottom);
  const map = (x: number, y: number) => smoothMin(roundedBoxDistance(x, y, top, r24), roundedBoxDistance(x, y, bottom, r24), k);
  const step = 1 / 1.5; // one physical px at 1.5x
  for (const x of [20, 40, 230]) {
    let prev = bevelSample(map, x, seam - 20, packed);
    for (let y = seam - 20 + step; y <= seam + 20; y += step) {
      const s = bevelSample(map, x, y, packed);
      // was ~4.06px and ~0.59 veil at the seam before slope-scaling the depth.
      // the card lobe's 14px bevel lets the hidden seam edge's flat tail
      // through 10–13px below it: under .4px, in steps under .2.
      assert.ok(Math.hypot(s.dx - prev.dx, s.dy - prev.dy) < 0.2, `displacement jumps at x=${x}, y=${y.toFixed(2)}`);
      assert.ok(Math.hypot(s.dx, s.dy) < 0.5 || y < seam - 15, `seam refracts at x=${x}, y=${y.toFixed(2)}`);
      prev = s;
    }
  }
  assert.ok(bevelSample(map, 230, 2, packed).dy > 15, "the top edge still refracts");
  assert.ok(bevelSample(map, 8, seam, packed).dx > 15, "the side waist still refracts");
});

test("rounded box distance uses each quadrant's own corner", () => {
  const rect: Quad = [0, 0, 100, 60];
  assert.equal(roundedBoxDistance(50, 30, rect, r24), -30, "centre: half the shorter side");
  assert.equal(roundedBoxDistance(50, -5, rect, r24), 5, "above the top edge");
  // the top-left corner at 24 vs square: the corner point is outside a rounded corner only.
  assert.ok(roundedBoxDistance(1, 1, rect, [24, 0, 0, 0]) > 0);
  assert.ok(roundedBoxDistance(99, 1, rect, [24, 0, 0, 0]) < 0);
});

test("packShapes offsets by the spill, skips empty shapes, pads to five and rejects a sixth", () => {
  const m = { topLeft: 24, topRight: 24, bottomRight: 16, bottomLeft: 16, padding: 8, border: 0 };
  const packed = packShapes([
    { x: 0, y: 0, width: 460, height: 52, metrics: m },
    { x: 0, y: 60, width: 0, height: 10, metrics: m },
    { x: 0, y: 52, width: 460, height: 40, metrics: m },
  ], 18);
  assert.equal(packed.count, 2);
  assert.deepEqual(packed.rects[0], [18, 18, 460, 52]);
  assert.deepEqual(packed.rects[1], [18, 70, 460, 40]);
  assert.deepEqual(packed.radii[1], [24, 24, 16, 16]);
  assert.equal(packed.rects.length, maxShapes);
  assert.deepEqual(packed.rects[4], [0, 0, 0, 0]);
  assert.equal(packShapes([], 18).count, 0);
  const six = Array.from({ length: 6 }, (_, i) => ({ x: 0, y: i * 50, width: 10, height: 10, metrics: m }));
  assert.throws(() => packShapes(six, 0), /more than 5 shapes/);
});

test("the committed FrameLogic.js is the current build and qml's copy agrees", () => {
  const bundle = readFileSync(new URL("./FrameLogic.js", import.meta.url), "utf8");
  assert.equal(bundle, renderLogic(), "FrameLogic.js is stale: run build.ts");
  const context: { resolveFrame?: typeof resolveFrame; packShapes?: typeof packShapes; fillCrop?: typeof fillCrop } = {};
  vm.runInNewContext(`${bundle.replace(".pragma library", "")}\nthis.resolveFrame = resolveFrame;\nthis.packShapes = packShapes;\nthis.fillCrop = fillCrop;`, context);
  const input: FrameInput = { radius: 8, padding: 0, border: 0, margin: -8, mask: 7, fit: "nested", outer: card, width: 100, height: 20 };
  assert.equal(JSON.stringify(context.resolveFrame!(input)), JSON.stringify(resolveFrame(input)));
  const shapes = [{ x: 0, y: 0, width: 460, height: 52, metrics: card }, { x: 0, y: 52, width: 460, height: 90, metrics: card }];
  assert.equal(JSON.stringify(context.packShapes!(shapes, 18)), JSON.stringify(packShapes(shapes, 18)));
  assert.equal(JSON.stringify(context.fillCrop!({ width: 1920, height: 1200 }, wallpaper)), JSON.stringify(fillCrop({ width: 1920, height: 1200 }, wallpaper)));
});

test("control center rows nest at 12 in a 20 / 16 card, through any clip box", () => {
  // the card as ControlCenter lays it out: 288 wide, a header and an open accordion.
  const cc = resolveFrame({ radius: 20, padding: 16, border: 0, margin: 0, mask: allCorners, fit: "nested", outer: null, width: 288, height: 180 });
  // a 32px row (MenuItem, accordion trigger) bleeds 8 past the text: 16 − 8 = 8 inset, radius 12, under the 16 cap.
  assert.deepEqual(radii(frame({ outer: cc, margin: -8, width: 272, height: 32 })), [12, 12, 12, 12]);
  // without the bleed it would sit at the switch and fall back to the declared 8.
  assert.deepEqual(radii(frame({ outer: cc, margin: 0, width: 256, height: 32 })), [8, 8, 8, 8]);
});

/** five cards stacked like ControlCenter's column: 8px apart, scrolled up by `scroll`. */
function ccStack(heights: readonly number[], scroll = 0) {
  let y = 8 - scroll;
  return heights.map(height => {
    const metrics = resolveFrame({ radius: 20, padding: 16, border: 0, margin: 0, mask: allCorners, fit: "nested", outer: null, width: 288, height });
    const shape = { x: 0, y, width: 288, height, metrics };
    y += height + 8;
    return shape;
  });
}

test("the control center packs its five cards into the five slots and leaves each 8px gap open", () => {
  const shapes = ccStack([88, 88, 132, 92, 88]);
  const packed = packShapes(shapes, 18);
  assert.equal(packed.count, maxShapes);
  assert.deepEqual(packed.rects[0], [18, 26, 288, 88]);
  assert.deepEqual(packed.rects[4], [18, 18 + 8 + 88 + 8 + 88 + 8 + 132 + 8 + 92 + 8, 288, 88]);
  assert.deepEqual(packed.radii[2], [20, 20, 20, 20]);
  // ControlCenter leaves merge at 0: midway across each gap the field is
  // outside by half the gap, +4, everywhere across the card's width, so the
  // shader draws shadow there but no face or rim (cov = 0.5 − d ≤ 0).
  const field = (x: number, y: number) =>
    packed.rects.slice(0, packed.count).reduce((d, r, i) => {
      const s = roundedBoxDistance(x, y, r, packed.radii[i]!);
      return i === 0 ? s : smoothMin(d, s, 0);
    }, 0);
  for (let i = 0; i < 4; i++) {
    const mid = packed.rects[i]![1] + packed.rects[i]![3] + 4;
    for (const x of [18 + 24, 18 + 144, 18 + 264]) {
      assert.equal(field(x, mid), 4, `gap ${i} open at x=${x}`);
    }
    assert.ok(field(18 + 1, mid) > 4, `gap ${i} wider still at the corners`);
    // the card edges either side are still drawn: on the outline 1px in.
    assert.ok(field(18 + 144, mid - 5) < 0 && field(18 + 144, mid + 5) < 0, `gap ${i} has both edges`);
  }
});

// scrolling moves the painter in production, not the packed rects, so it's
// checked on a device, not here.
test("expanding the control center grows a card without changing the slot count", () => {
  const rest = packShapes(ccStack([88, 88, 132, 92, 88]), 18);
  // the battery accordion opens by 3 rows + 4: only the last card grows.
  const open = packShapes(ccStack([88, 88, 132, 92, 88 + 100]), 18);
  assert.deepEqual(open.rects.slice(0, 4), rest.rects.slice(0, 4));
  assert.equal(open.rects[4]![3], 188);
  assert.equal(open.count, maxShapes);
});

// mirrors Tokens.qml liquidGlass; expectations derive from clearVeil, not a literal.
const tintSpec = { stainedVeil: 0.94, clearVeil: 0.38, clearLift: 0.03, insetLift: 0.1 };
const clear = tintSpec.clearVeil;
const rimSpec: Quad = [0.4, 0.42, 0.1, 0.88];

test("merge 0 is the plain minimum: an 8px card gap stays open, +4 midway, not −2", () => {
  assert.equal(smoothMin(4, 4, 0), 4);
  assert.equal(smoothMin(-3, 7, 0), -3);
  assert.equal(gapField(8), -2, "k = 24 still necks for the launcher");
  const open = (gap: number) => {
    const top: Quad = [0, 0, 460, 52];
    const bottom: Quad = [0, 52 + gap, 460, 200];
    const y = 52 + gap / 2;
    return smoothMin(roundedBoxDistance(230, y, top, r24), roundedBoxDistance(230, y, bottom, r24), 0);
  };
  assert.equal(open(8), 4);
  assert.ok(Number.isFinite(open(0)), "no division by k = 0");
});

test("a stained bevel stays black over white while it still refracts", () => {
  // the OSD's card, 200 × 100 at 20, sampled inside the 1px hairline over a white backdrop.
  const rect: Quad = [0, 0, 200, 100];
  const map = (x: number, y: number) => roundedBoxDistance(x, y, rect, [20, 20, 20, 20]);
  const { veil } = resolveTint("stained", rect, tintSpec);
  assert.equal(veil[0], 0.94);
  for (const [x, y] of [[100, 1.5], [100, 4], [1.5, 50], [6, 50], [100, 98.5], [198.5, 50], [8, 8]] as const) {
    const s = bevelSample(map, x, y, packed1(rect, 20));
    assert.ok(Math.hypot(s.dx, s.dy) > 0.5, `displaced at ${x},${y}`);
    // the brightest a channel gets before the veil: glare's raw × 1.2 + .08 on white, clamped.
    const before = 1 * 1.2 + 0.08;
    const face = finishGlass(before, veil[0], veil[2], true);
    const lit: number = face + (1 - face) * rimAlpha(s.nx, s.ny, s.dIn, veil[0], rimSpec);
    assert.ok(lit <= 0.06 + 1e-9, `channel ${lit.toFixed(4)} at ${x},${y}`);
  }
  // the null source: opaque black interior, no lift.
  assert.equal(finishGlass(0, 0, 0.03, false), 0);
});

// Tokens.qml's, the default of all glass.
const tokens = readFileSync(new URL("../design/Tokens.qml", import.meta.url), "utf8");
const edgeSpec = ["edgeLight", "edgeFrom", "edgeFull", "edgeGlow"].map((name) => Number(new RegExp(`^ +${name}: ([\\d.]+),`, "m").exec(tokens)?.[1])) as unknown as Quad;
test("the edge light is siri's: a line along the bottom, none at 45 degrees or on black", () => {
  const at = (deg: number, veil = 0.1) => edgeLightAlpha(-0.5, Math.cos((deg * Math.PI) / 180), veil, edgeSpec);
  // slanted, the line falls between pixels and a capture shows less of it: over
  // siri's backdrop ours peaks 137, 99, 76 and 19 above its sides at 0, 15, 30
  // and 45 degrees, siri's 138, 93, 66 and 18.
  assert.ok(Math.abs(at(0) - 0.73) < 0.01 && at(30) > 0.4 && at(30) < 0.6 && at(45) > 0 && at(45) < 0.08);
  for (const deg of [60, 90, 180]) assert.equal(at(deg), 0);
  assert.equal(at(0, 1), 0, "none on black");
  assert.equal(edgeLightAlpha(-0.5, 1, 0, [0, 0.68, 0.97, 0.16]), 0, "none when it is off");
  for (let d = 0; d < 90; d++) assert.ok(at(d + 1) <= at(d));
});

test("the edge light doesn't shimmer: as much light wherever the line falls between pixels", () => {
  const sums: number[] = [];
  for (let off = 0; off < 1; off += 0.05) {
    let sum = 0;
    for (let i = -20; i < 5; i++) {
      const dU = i + off;
      sum += Math.min(Math.max(0.5 - dU, 0), 1) * edgeLightAlpha(dU, 1, 0, edgeSpec);
    }
    sums.push(sum);
  }
  assert.ok(Math.max(...sums) / Math.min(...sums) < 1.25, `${Math.min(...sums)} to ${Math.max(...sums)}`);
});

test("liquidglass.frag has the same edge light", () => {
  const src = readFileSync(new URL("./shaders/glass-shade.glsl", import.meta.url), "utf8");
  for (const line of ["smoothstep(edgeLight.y, edgeLight.z, n2.y)", "max(clamp(dU + 1.5, 0.0, 1.0), edgeLight.w * exp(-max(-dU, 0.0) / 1.5))", "edgeLight.x * below * line * (1.0 - v * v) * m"]) assert.ok(src.includes(line), line);
  // an open card's has it as constants.
  const goo = readFileSync(new URL("./shaders/googlass.frag", import.meta.url), "utf8");
  assert.deepEqual(/vec4 edgeLight = vec4\(([^)]*)\)/.exec(goo)?.[1]?.split(", ").map(Number), edgeSpec);
  for (const line of ["smoothstep(edgeLight.y, edgeLight.z, n2.y)", "max(clamp(dU + 1.5, 0.0, 1.0), edgeLight.w * exp(-max(-dU, 0.0) / 1.5))", "edgeLight.x * below * line * (1.0 - v * v);"]) assert.ok(goo.includes(line), line);
});

test("clear glass lifts toward white and keeps a white rim, strongest top-left and bottom", () => {
  assert.ok(Math.abs(finishGlass(0, 0, 0.03, true) - 0.03) < 1e-12);
  assert.equal(finishGlass(1, 0, 0.03, true), 1);
  assert.equal(resolveTint("clear", [0, 0, 10, 10], tintSpec).veil[0], clear, "clear keeps a faint veil");
  const at = (nx: number, ny: number, v = 0) => rimAlpha(nx, ny, 0, v, rimSpec);
  assert.ok(Math.abs(at(-Math.SQRT1_2, -Math.SQRT1_2) - 0.4) < 1e-9, "top-left");
  assert.ok(Math.abs(at(0, 1) - 0.42) < 1e-9, "bottom");
  assert.ok(Math.abs(at(1, 0) - 0.1) < 1e-9, "quiet right side");
  assert.ok(Math.abs(at(-1, 0) - 0.1) < 1e-9, "quiet left side, as quiet as the right");
  assert.ok(Math.abs(at(0, -1) - 0.1) < 1e-9, "quiet top");
  assert.ok(Math.abs(at(0, 1, 0.94) - 0.42 * (1 - 0.88 * 0.94)) < 1e-9, "damped by the veil");
  assert.equal(rimAlpha(0, 1, 1.5, 0, rimSpec), 0, "1px wide");
});

test("a fade projects onto its segment, clamps, opens late and handles reversed and degenerate ramps", () => {
  const { ramp, veil } = resolveTint({ from: [0, 0], to: [0, 1] }, [10, 20, 100, 200], tintSpec);
  assert.deepEqual(ramp, [10, 20, 10, 220]);
  assert.deepEqual(veil, [0.99, 0, 0.03, 0.1]);
  const v = (x: number, y: number, r: Quad = ramp) => veilAt(x, y, r, veil[0], veil[1]);
  assert.equal(v(50, 0), 0.99, "before the start clamps");
  assert.equal(v(50, 500), 0, "past the end clamps");
  assert.ok(Math.abs(v(50, 120) - 0.99 * (1 - Math.pow(0.5, 2.5))) < 1e-12, "midpoint opens late");
  assert.ok(v(50, 120) > 0.8);
  assert.equal(v(0, 120), v(90, 120), "projection ignores the perpendicular");
  // reversed: same segment walked the other way.
  const back: Quad = [10, 220, 10, 20];
  assert.equal(v(50, 220, back), 0.99);
  assert.ok(Math.abs(v(50, 120, back) - v(50, 120)) < 1e-12);
  // diagonal: the midpoint of the diagonal.
  assert.ok(Math.abs(v(60, 120, [10, 20, 110, 220]) - v(50, 120)) < 1e-12);
  // degenerate: coincident endpoints keep the start value.
  assert.equal(v(500, 500, [5, 5, 5, 5]), 0.99);
  assert.equal(resolveTint({ from: [0, 0], to: [1, 1], startVeil: 0.5, endVeil: 0.2 }, [0, 0, 10, 10], tintSpec).veil[1], 0.2);
});

test("placementKey changes when any ancestor of either end moves, or the item resizes", () => {
  type Node = { x: number; y: number; width: number; height: number; parent: Node | null };
  const node = (parent: Node | null, x = 0, y = 0): Node => ({ x, y, width: 10, height: 10, parent });
  const root = node(null);
  const loader = node(root, 500, 40);
  const face = node(loader, 0, 0);
  const backdrop = node(root, 0, 0);
  const before = placementKey(face, backdrop);
  assert.equal(placementKey(face, backdrop), before, "stable when nothing moves");
  loader.y = 140; // the OSD loader drops by the bar's inset
  assert.notEqual(placementKey(face, backdrop), before, "an ancestor moved");
  const moved = placementKey(face, backdrop);
  backdrop.x = -20;
  assert.notEqual(placementKey(face, backdrop), moved, "the backdrop moved");
  const shifted = placementKey(face, backdrop);
  face.width = 12;
  assert.notEqual(placementKey(face, backdrop), shifted, "the item resized");
  face.parent = node(root, 0, 0);
  assert.notEqual(placementKey(face, backdrop), placementKey(node(loader), backdrop), "reparented");
  assert.equal(placementKey(null, backdrop), "");
  assert.equal(placementKey(face, null), "");
});

/** ../niri/wallpaper.jpg, swaybg's /etc/wallpaper.jpg. */
const wallpaper: Size = { width: 2807, height: 2251 };

/**
 * swaybg's fill (background-image.c), transcribed: the image's offset on the
 * output in image px, after scaling. the crop is its negation.
 */
function swaybgFillOffset(buffer: Size, image: Size): { x: number; y: number } {
  const windowRatio = buffer.width / buffer.height;
  const bgRatio = image.width / image.height;
  if (windowRatio > bgRatio) {
    const scale = buffer.width / image.width;
    return { x: 0, y: buffer.height / 2 / scale - image.height / 2 };
  }
  const scale = buffer.height / image.height;
  return { x: buffer.width / 2 / scale - image.width / 2, y: 0 };
}

function near(actual: number, expected: number, message: string) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`);
}

test("fillCrop matches swaybg's fill on a wide and a tall output", () => {
  // against the 2807×2251 (~5:4) wallpaper: 16:10 and 21:9 crop top and bottom, two portraits crop the sides.
  for (const output of [{ width: 1920, height: 1200 }, { width: 3440, height: 1440 }, { width: 1200, height: 1920 }, { width: 1080, height: 2400 }]) {
    const crop = fillCrop(output, wallpaper);
    const offset = swaybgFillOffset(output, wallpaper);
    near(crop.x, -offset.x, `${output.width}x${output.height} x`);
    near(crop.y, -offset.y, `${output.width}x${output.height} y`);
    near(crop.width / crop.height, output.width / output.height, `${output.width}x${output.height} keeps the output's aspect`);
    near(crop.x * 2 + crop.width, wallpaper.width, "centred horizontally");
    near(crop.y * 2 + crop.height, wallpaper.height, "centred vertically");
  }
  // wide: full width, top and bottom cropped.
  assert.deepEqual(fillCrop({ width: 1920, height: 1200 }, wallpaper), { x: 0, y: (2251 - 2807 / 1.6) / 2, width: 2807, height: 2807 / 1.6 });
  // portrait: full height, sides cropped.
  const tall = fillCrop({ width: 1200, height: 1920 }, wallpaper);
  assert.equal(tall.y, 0);
  assert.equal(tall.height, 2251);
});

test("fillCrop keeps the whole image on a matching output, at any scale", () => {
  assert.deepEqual(fillCrop({ width: 2807, height: 2251 }, wallpaper), { x: 0, y: 0, width: 2807, height: 2251 });
  assert.deepEqual(fillCrop({ width: 1000, height: 500 }, { width: 2000, height: 1000 }), { x: 0, y: 0, width: 2000, height: 1000 });
  // logical vs physical px: the same output at scale 1.5 crops the same.
  assert.deepEqual(fillCrop({ width: 1280, height: 800 }, wallpaper), fillCrop({ width: 1920, height: 1200 }, wallpaper));
});

/** Bar.qml's tint and LiquidGlass's bounds: a square shape grown by the spill past the top and both ends. */
function barTint(width = 1920, barHeight = 32, spill = 18) {
  const shapeHeight = barHeight + spill;
  const resolved = resolveTint({ attached: { left: barHeight, top: barHeight, right: barHeight }, overscan: spill }, [spill, spill, width + spill * 2, shapeHeight], tintSpec);
  // item px of the window's first column and row: x = 2 * spill, y = 2 * spill.
  const v = (col: number, row: number) => tintVeilAt(spill * 2 + col, spill * 2 + row, resolved);
  return { resolved, v, width, barHeight };
}

test("the bar's top is bezel black on white and opens to the clear veil over one bar height", () => {
  const { resolved, v, barHeight } = barTint();
  const { veil } = resolved;
  assert.equal(v(960, 0), 1, "opaque at the top edge");
  for (const c of [0, 0.5, 1]) assert.equal(finishGlass(c, v(960, 0), veil[2], true), 0, "#000 like ScreenCorners, even over white");
  assert.equal(rimAlpha(0, -1, 0, v(960, 0), rimSpec) <= 0.1 * 0.12 + 1e-12, true, "any top rim is damped to ≤.012, and sits in the overscan");
  assert.ok(Math.abs(v(960, barHeight / 2) - (1 - (1 - clear) * Math.pow(0.5, 2.5))) < 1e-12, "midway still dark: opens late");
  assert.ok(Math.abs(v(960, barHeight) - clear) < 1e-12, "the clear veil at the bottom edge, mid-bar");
  for (let row = 1; row <= barHeight; row++) assert.ok(v(960, row) <= v(960, row - 1), "monotonic");
});

test("bezel bleed: the bar's flush ends stay black on every row, the smaller t wins at the corners", () => {
  const { v, width, barHeight } = barTint();
  const last = barHeight - 1;
  for (let row = 0; row < barHeight; row++) {
    assert.equal(v(0, row), 1, `left end black at row ${row}`);
    assert.equal(v(width, row), 1, `right end black at row ${row}`);
  }
  // the bottom row: black at both ends, opening inward, clear-ish only past one bar height.
  assert.ok(v(barHeight / 2, last) > 0.8, "half a bar height in, still dark");
  assert.ok(Math.abs(v(width / 2, barHeight) - clear) < 1e-12, "middle of the bottom edge is the clear veil");
  assert.ok(v(width / 2, last) < clear + 0.08, "middle of the last row is clear-ish");
  for (let col = 1; col <= barHeight; col++) {
    assert.ok(v(col, last) <= v(col - 1, last), "monotonic from the left end");
    assert.equal(v(col, last), v(width - col, last), "symmetric ends");
  }
  // min, not product: at the corner each edge alone sets the veil.
  assert.equal(v(8, 24), Math.max(v(8, 200), v(960, 24)));
  assert.equal(v(24, 8), v(960, 8), "near the top, the top edge decides");
});

test("an attached tint with no sides is the clear end; a free side never darkens", () => {
  const none = resolveTint({ attached: {} }, [0, 0, 100, 100], tintSpec);
  assert.deepEqual(none.veil.slice(0, 2), [clear, clear]);
  assert.equal(tintVeilAt(0, 0, none), clear);
  const top = resolveTint({ attached: { top: 10 } }, [0, 0, 100, 100], tintSpec);
  assert.ok(Math.abs(tintVeilAt(0, 50, top) - clear) < 1e-12, "the free left side stays clear");
  assert.equal(tintVeilAt(50, 0, top), 1);
  assert.equal(resolveTint({ attached: { top: 10 }, endVeil: 0 }, [0, 0, 1, 1], tintSpec).veil[1], 0, "endVeil overrides");
  // ramps and fixed tints carry no edges.
  assert.deepEqual(resolveTint("clear", [0, 0, 1, 1], tintSpec).edges, [0, 0, 0, 0]);
});

/** NotificationPopups.qml's painter: a 320-wide stack, radius 8, overscan = spill = 18. window px → group px: (x - spill, y + overscan). */
function notifStack(height = 120, width = 320, r = 8, o = 18, spill = 18) {
  const packed = packShapes(hangingStack(width, height, r, o), spill);
  const field = (wx: number, wy: number) => {
    let d = Infinity;
    for (let i = 0; i < packed.count; i++) d = Math.min(d, roundedBoxDistance(wx, wy + o + spill, packed.rects[i]!, packed.radii[i]!));
    return d;
  };
  const bounds: Quad = [spill, spill, r + width + o, o + height + r];
  // NotificationPopups.qml: the top fade spans the whole stack + its bottom arc.
  const tint = resolveTint({ attached: { top: height + r, right: 32 }, overscan: o }, bounds, tintSpec);
  const v = (wx: number, wy: number) => tintVeilAt(wx, wy + o + spill, tint);
  return { packed, field, v, tint, winWidth: spill + r + width };
}

test("a negative radius cuts a reverse arc: a disk on that corner, exact inside", () => {
  const rect: Quad = [0, 0, 24, 26];
  const cut: Quad = [0, 0, 0, -8];
  // the disk sits on the bottom-left corner (0, 26).
  assert.ok(roundedBoxDistance(1, 25, rect, cut) > 0, "inside the disk is outside the shape");
  assert.ok(Math.abs(roundedBoxDistance(8, 26 - 0.001, rect, cut) - 0) < 0.01, "on the arc");
  assert.ok(roundedBoxDistance(12, 10, rect, cut) < 0);
  assert.equal(roundedBoxDistance(12, 13, rect, [0, 0, 0, 0]), roundedBoxDistance(12, 13, rect, [0, 0, 0, -0]), "-0 is square");
  // other corners stay square.
  assert.ok(roundedBoxDistance(23.9, 0.1, rect, cut) < 0);
});

test("the notification stack is one body: reverse arcs at the bar's seam and the right edge, a rounded bottom-left", () => {
  const { field, packed, winWidth } = notifStack(120);
  assert.equal(packed.count, 3);
  const r = 8, spill = 18, h = 120;
  const left = spill + r; // the body's left edge, window px
  // top arc: tangent to the seam at the window's spill, meeting the body r down.
  assert.ok(field(spill + 0.5, 0.2) < 0.5, "the arc reaches the seam at its left end");
  assert.ok(field(spill + 1, 4) > 0, "under the arc is outside");
  assert.ok(Math.abs(field(left, r + 0.5)) < 0.6, "the arc meets the body's left edge");
  // body: inside and its left edge.
  assert.ok(field(left + 40, 60) < -30);
  assert.ok(Math.abs(field(left, 60)) < 1e-9);
  // bottom-right arc into the right edge under the stack.
  assert.ok(field(winWidth - 0.5, h + r - 3) < 0, "flush right, the arc reaches down nearly r");
  assert.ok(field(winWidth - 0.2, h + r + 0.5) > 0, "and ends there, tangent to the edge");
  assert.ok(field(winWidth - r + 1, h + r - 1) > 0, "inside the disk is outside");
  assert.ok(field(winWidth - 4, h + 0.5) < 0, "under the body's bottom near the right edge, the arc fills");
  // rounded bottom-left: the corner pixel is out.
  assert.ok(field(left + 0.5, h - 0.5) > 0);
  // no seam: depth is continuous across where the fillets join the body.
  for (let y = 0; y < h; y += 0.5) assert.ok(Math.abs(field(left + 10, y + 0.5) - field(left + 10, y)) <= 0.5 + 1e-9, `top-left join at y=${y}`);
  for (let x = left; x < winWidth; x += 0.5) assert.ok(Math.abs(field(x + 0.5, h - 4) - field(x, h - 4)) <= 0.5 + 1e-9, `bottom-right join at x=${x}`);
  // empty stack: nothing drawn.
  assert.equal(packShapes(hangingStack(320, 0.5, 8, 18), 18).count, 0);
});

test("the stack is black at the bar's seam and the right edge, arcs included, opening down and left", () => {
  const { v, winWidth } = notifStack(240);
  const spill = 18;
  for (const x of [spill + 1, spill + 100, winWidth - 1]) assert.equal(v(x, 0), 1, `black along the seam at x=${x}`);
  assert.equal(v(winWidth, 150), 1, "black at the right edge");
  assert.equal(v(winWidth, 240 + 7), 1, "the bottom arc is in the same fade: black at the edge");
  assert.ok(v(spill + 4, 2) > 0.95, "the top arc is black");
  // the whole stack: still dark halfway, clear only at the bottom arc.
  assert.ok(v(spill + 100, 124) > 0.8, "halfway down still dark, like the island in refs/2");
  assert.ok(Math.abs(v(spill + 100, 240 + 8) - clear) < 1e-12, "clear at the bottom of the arc");
  for (let y = 1; y <= 248; y++) assert.ok(v(spill + 100, y) <= v(spill + 100, y - 1));
  // a short stack opens over its own height.
  const short = notifStack(60);
  assert.ok(Math.abs(short.v(spill + 100, 68) - clear) < 1e-12);
});

test("bar bridge: black through the hanging span at every depth, tapering back over the shoulder, rim off inside", () => {
  const width = 1280, barHeight = 32, spill = 18, span = 328;
  const tint = resolveTint(
    { attached: { left: barHeight, top: barHeight, right: barHeight }, overscan: spill, bridge: { from: width - span, to: width + spill, taper: barHeight } },
    [spill, spill, width + spill * 2, barHeight + spill],
    tintSpec,
  );
  const v = (col: number, row: number) => tintVeilAt(spill * 2 + col, spill * 2 + row, tint);
  const plain = resolveTint({ attached: { left: barHeight, top: barHeight, right: barHeight }, overscan: spill }, [spill, spill, width + spill * 2, barHeight + spill], tintSpec);
  const p = (col: number, row: number) => tintVeilAt(spill * 2 + col, spill * 2 + row, plain);
  for (let row = 0; row <= barHeight; row++) {
    assert.equal(v(width - span, row), 1, `black at the span's left end, row ${row}`);
    assert.equal(v(width - 100, row), 1, `black mid-span, row ${row}`);
  }
  // the shoulder: monotonic back to the normal fade one bar height out.
  for (let col = width - span; col > width - span - barHeight; col--) assert.ok(v(col - 1, barHeight - 1) <= v(col, barHeight - 1));
  assert.equal(v(width - span - barHeight, barHeight), p(width - span - barHeight, barHeight), "back to the bar's fade");
  assert.equal(v(400, 20), p(400, 20), "far away: untouched");
  // the bottom rim: off inside the span, on outside it, in item px.
  const b = tint.bridge;
  assert.equal(bridgeRim(spill * 2 + width - 100, b), 0);
  assert.equal(bridgeRim(spill * 2 + 400, b), 1);
  assert.equal(bridgeRim(spill * 2 + 400, plain.bridge), 1, "no bridge: rim everywhere");
  // no span, no bridge.
  assert.deepEqual(resolveTint({ attached: { top: 1 }, bridge: { from: 5, to: 5, taper: 1 } }, [0, 0, 10, 10], tintSpec).bridge, [0, 0, 0, 0]);
});

/**
 * materialize (docs/MATERIAL.md, "materialize vs morph"): the shader's
 * opticalProgress and materialVeil. a null source ignores progress (the black
 * fallback, directly); attached seams keep their veil; free glass scales it.
 */
const opticalProgress = (progress: number, hasBackdrop: boolean) => hasBackdrop ? Math.min(Math.max(progress, 0), 1) : 1;
const materialVeil = (veil: number, attached: boolean, m: number) => attached ? veil : veil * m;
/** GlassMotion.qml's spring. */
const materialize = { omega: 22, zeta: 1 } as const;

test("materialize: zero, half and full displacement scale the lens, and zero is a flat pass-through", () => {
  const rect: Quad = [0, 0, 200, 60];
  const map = (x: number, y: number) => roundedBoxDistance(x, y, rect, [20, 20, 20, 20]);
  const packed = packed1(rect, 20);
  for (const [x, y] of [[100, 1], [100, 4], [3, 30], [8, 8]] as const) {
    const full = bevelSample(map, x, y, packed, 1);
    const half = bevelSample(map, x, y, packed, 0.5);
    const zero = bevelSample(map, x, y, packed, 0);
    assert.ok(Math.hypot(full.dx, full.dy) > 0.5, `full refracts at ${x},${y}`);
    assert.ok(Math.abs(half.dx - full.dx / 2) < 1e-9 && Math.abs(half.dy - full.dy / 2) < 1e-9, `half at ${x},${y}`);
    assert.equal(Math.hypot(zero.dx, zero.dy), 0, `no lens at 0, ${x},${y}`);
  }
  // at 0 a clear face is the backdrop itself: no veil, no lift, no rim, no shadow.
  const { veil } = resolveTint("clear", rect, tintSpec);
  const m = opticalProgress(0, true);
  const v = materialVeil(veil[0], false, m);
  for (const c of [0, 0.3, 1]) assert.equal(finishGlass(c, v, veil[2] * m, true), c);
  assert.equal(rimAlpha(0, -1, 0, v, rimSpec) * m, 0);
  // full progress is the resting glass, byte for byte.
  assert.equal(materialVeil(veil[0], false, opticalProgress(1, true)), veil[0]);
  assert.equal(opticalProgress(1.2, true), 1, "clamped above");
  assert.equal(opticalProgress(-0.1, true), 0, "clamped below");
});

test("materialize keeps attached seams black and shows the black fallback directly", () => {
  const { v } = barTint();
  assert.equal(materialVeil(v(960, 0), true, opticalProgress(0, true)), 1, "bar seam black at progress 0");
  assert.equal(opticalProgress(0, false), 1, "no snapshot: no ramp");
});

function run(s: Spring, target: number, seconds: number, dt = 1 / 60): { s: Spring; xs: number[] } {
  const xs: number[] = [];
  for (let t = 0; t < seconds; t += dt) { s = springStep(s, target, materialize.omega, materialize.zeta, dt); xs.push(s.x); }
  return { s, xs };
}

test("materialize springs in at ω 22, ζ 1: monotone, no overshoot, settled within ½ s", () => {
  const { s, xs } = run({ x: 0, v: 0 }, 1, 0.5);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! >= xs[i - 1]! && xs[i]! <= 1, `monotone at frame ${i}`);
  assert.ok(springSettled(s, 1, 0.002), `settled at ${s.x.toFixed(4)}`);
  // half way inside the first ~80ms: fast enough to read as appearing, not fading.
  const half = xs.findIndex(x => x >= 0.5);
  assert.ok(half > 0 && half <= 6, `half at frame ${half}`);
});

test("materialize reverses and retriggers with its velocity, and its optical progress stays in [0,1]", () => {
  // close mid-open: keeps moving up briefly on its velocity, then turns back.
  const opening = run({ x: 0, v: 0 }, 1, 0.05).s;
  assert.ok(opening.v > 0);
  const closing = run(opening, 0, 0.6);
  assert.ok(closing.xs[0]! > opening.x - 0.05, "no jump on reverse");
  assert.ok(springSettled(closing.s, 0, 0.002), "settles closed: safe to unload");
  for (const x of closing.xs) assert.ok(opticalProgress(x, true) >= 0 && opticalProgress(x, true) <= 1);
  // retrigger mid-close: turns back up from where it is.
  const mid = run({ x: 1, v: 0 }, 0, 0.06).s;
  assert.ok(mid.v < 0 && mid.x > 0 && mid.x < 1);
  const back = run(mid, 1, 0.5);
  assert.ok(Math.abs(back.xs[0]! - mid.x) < 0.05, "continuous");
  assert.ok(springSettled(back.s, 1, 0.002));
});

test("a captured region's rows need no padding", () => {
  for (const scale of [1.25, 1.5]) {
    for (let columns = 1; columns < 2000; columns++) {
      const span = captureSpan(columns, scale);
      assert.ok(span >= columns);
      assert.equal((span * scale * 4) % 256, 0, `${columns} at ${scale}`);
    }
  }
});
