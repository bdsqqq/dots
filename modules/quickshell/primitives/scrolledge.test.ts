/**
 * scrolledge.ts: the edge strength, ends, bypass and keeping a selection
 * sharp; that ScrollEdgeLogic.js carries them to qml; and that the shader's
 * constants match.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/scrolledge.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { renderEdgeLogic } from "./build-shaders.ts";
import { bareBand, blurRadius, edgeStrength, fade, fits, headerExtra, hidden, hiddenRamp, maxRows, radiusAt, reveal, smooth, strengthAt, treatment, type Viewport } from "./scrolledge.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("S is the clamped smoothstep", () => {
  near(smooth(-1), 0);
  near(smooth(0), 0);
  near(smooth(0.5), 0.5);
  near(smooth(1), 1);
  near(smooth(2), 1);
  near(smooth(0.25), 0.15625);
});

test("an edge is full at the viewport edge with ≥16 hidden, zero at the band's inner edge", () => {
  near(edgeStrength(16, 0, 32), 1);
  near(edgeStrength(400, 0, 32), 1);
  near(edgeStrength(400, 32, 32), 0);
  near(edgeStrength(400, 40, 32), 0);
  near(edgeStrength(400, 16, 32), 0.5);
});

test("zero at a true end, ramping in over the first 16 hidden px", () => {
  near(edgeStrength(0, 0, 32), 0);
  near(edgeStrength(8, 0, 32), 0.5);
  assert.ok(edgeStrength(4, 0, 32) < edgeStrength(8, 0, 32));
  near(edgeStrength(100, 0, 0), 0);
});

test("two edges take the max, never the sum", () => {
  // a 40px viewport with both 32px bands overlapping in the middle.
  const e = { hiddenTop: 100, hiddenBottom: 100, bandTop: 32, bandBottom: 32 };
  near(strengthAt(20, 40, e), Math.max(edgeStrength(100, 20, 32), edgeStrength(100, 20, 32)));
  assert.ok(strengthAt(20, 40, e) <= 1);
});

test("treatment: radius 10b, premultiplied scale 1 − .85b", () => {
  assert.deepEqual(treatment(0), { radius: 0, scale: 1 });
  near(treatment(1).radius, 10);
  near(treatment(1).scale, 0.15);
  near(treatment(0.5).scale, 1 - 0.425);
});

test("the band defaults: header depth + 12 under search, 32 bare", () => {
  assert.equal(headerExtra, 12);
  assert.equal(bareBand, 32);
  assert.equal(44 + 8 + headerExtra, 64);
});

const list = (contentY: number, contentHeight = 1000, height = 400, topMargin = 0, bottomMargin = 0): Viewport => ({
  contentY,
  originY: 0,
  contentHeight,
  height,
  topMargin,
  bottomMargin
});

test("hidden px on each side, zero at each true end", () => {
  assert.deepEqual(hidden(list(0)), { top: 0, bottom: 600 });
  assert.deepEqual(hidden(list(600)), { top: 600, bottom: 0 });
  assert.deepEqual(hidden(list(100)), { top: 100, bottom: 500 });
});

test("a top margin (rows inset under a header) is part of the extent", () => {
  // first row inset by 52: rest at contentY −52.
  const v = list(-52, 1000, 400, 52);
  assert.deepEqual(hidden(v), { top: 0, bottom: 652 });
  assert.deepEqual(hidden({ ...v, contentY: 0 }), { top: 52, bottom: 600 });
});

test("short and empty lists bypass the effect", () => {
  assert.ok(fits(list(0, 300)));
  assert.ok(fits(list(0, 0)));
  assert.ok(fits(list(-52, 348, 400, 52)));
  assert.ok(!fits(list(-52, 349, 400, 52)));
  assert.deepEqual(hidden(list(0, 300)), { top: 0, bottom: 0 });
});

test("reveal keeps a row wholly inside the sharp area", () => {
  const v = list(200);
  // row at 210 sits under the 64px top band: scroll so its top is at 64.
  assert.equal(reveal(210, 44, v, 64, 32), 210 - 64);
  // row at 560..604 is under the bottom band (368..400 in view at 200 → 360..404).
  assert.equal(reveal(560, 44, v, 64, 32), 604 - 368);
  // already sharp: stay.
  assert.equal(reveal(300, 44, v, 64, 32), 200);
});

test("reveal goes to the true end for the first and last rows", () => {
  const v = list(300, 1000, 400, 52);
  assert.equal(reveal(0, 44, v, 64, 32), -52);
  assert.equal(reveal(956, 44, v, 64, 32), 600);
  // a list that fits never moves.
  assert.equal(reveal(0, 44, list(0, 200), 64, 32), 0);
});

test("ScrollEdgeLogic.js carries the math to qml", () => {
  const ctx = vm.createContext({});
  vm.runInContext(renderEdgeLogic().replace(".pragma library", ""), ctx);
  const run = (src: string) => vm.runInContext(src, ctx);
  near(run("edgeStrength(400, 16, 32)"), 0.5);
  assert.deepEqual(JSON.parse(run("JSON.stringify(hidden({ contentY: 0, originY: 0, contentHeight: 1000, height: 400, topMargin: 0, bottomMargin: 0 }))")), { top: 0, bottom: 600 });
  assert.equal(run("bareBand"), 32);
});

test("the shader's constants match", () => {
  const frag = readFileSync(new URL("shaders/scrolledge.frag", import.meta.url), "utf8");
  const constant = (name: string) => Number(new RegExp(`const float ${name} = ([\\d.]+);`).exec(frag)?.[1]);
  assert.equal(constant("hiddenRamp"), hiddenRamp);
  assert.equal(constant("blurRadius"), blurRadius);
  assert.equal(constant("fadeAmount"), fade);
});

test("the bottom band is measured from a visible clip edge (review S4)", () => {
  const e = { hiddenTop: 0, hiddenBottom: 400, bandTop: 32, bandBottom: 32 };
  // 8px tucked under the clip: full strength at the visible edge, not 8px below it.
  near(strengthAt(392, 400, e, 8), 1);
  near(strengthAt(360, 400, e, 8), 0);
  near(strengthAt(376, 400, e, 8), 0.5);
  near(strengthAt(376, 400, e), smooth(1 - 24 / 32));
});

test("radiusAt: no rows is the plain edge (the launcher), at most two rows count", () => {
  const e = { hiddenTop: 400, hiddenBottom: 400, bandTop: 32, bandBottom: 32 };
  for (const y of [0, 10, 31, 200, 390]) near(radiusAt(y, 400, e), treatment(strengthAt(y, 400, e)).radius);
  assert.equal(maxRows, 2);
  const rows = [0, 1, 2].map((i) => ({ top: 100, bottom: 200, radius: i + 1 }));
  near(radiusAt(150, 400, e, rows), 2);
});

test("the shader carries two row slots and the bottom inset", () => {
  const frag = readFileSync(new URL("shaders/scrolledge.frag", import.meta.url), "utf8");
  assert.match(frag, /float bottomInset;/);
  assert.match(frag, /vec4 row0;\s*vec4 row1;/);
  assert.match(frag, /max\(blurRadius \* b, own\)/);
});
