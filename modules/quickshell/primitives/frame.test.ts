/**
 * frame.ts's radius resolution, and the FrameLogic.js bundle qml loads.
 *
 * and glass.ts's shape packing and merge field, which shaders/liquidglass.frag mirrors.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/frame.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { allCorners, cornerBits, resolveFrame, type FrameInput, type FrameMetrics } from "./frame.ts";
import { renderLogic } from "./build.ts";
import { maxShapes, packShapes, roundedBoxDistance, smoothMin, type Quad } from "./glass.ts";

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
  assert.equal(packed.inner, 20, "half the shortest side, 40 / 2");
  assert.equal(packShapes([], 18).count, 0);
  const six = Array.from({ length: 6 }, (_, i) => ({ x: 0, y: i * 50, width: 10, height: 10, metrics: m }));
  assert.throws(() => packShapes(six, 0), /more than 5 shapes/);
});

test("the committed FrameLogic.js is the current build and qml's copy agrees", () => {
  const bundle = readFileSync(new URL("./FrameLogic.js", import.meta.url), "utf8");
  assert.equal(bundle, renderLogic(), "FrameLogic.js is stale: run build.ts");
  const context: { resolveFrame?: typeof resolveFrame; packShapes?: typeof packShapes } = {};
  vm.runInNewContext(`${bundle.replace(".pragma library", "")}\nthis.resolveFrame = resolveFrame;\nthis.packShapes = packShapes;`, context);
  const input: FrameInput = { radius: 8, padding: 0, border: 0, margin: -8, mask: 7, fit: "nested", outer: card, width: 100, height: 20 };
  assert.equal(JSON.stringify(context.resolveFrame!(input)), JSON.stringify(resolveFrame(input)));
  const shapes = [{ x: 0, y: 0, width: 460, height: 52, metrics: card }, { x: 0, y: 52, width: 460, height: 90, metrics: card }];
  assert.equal(JSON.stringify(context.packShapes!(shapes, 18)), JSON.stringify(packShapes(shapes, 18)));
});
