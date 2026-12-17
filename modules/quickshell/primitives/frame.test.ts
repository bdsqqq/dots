/**
 * frame.ts's radius resolution, and the FrameLogic.js bundle qml loads.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/frame.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { allCorners, cornerBits, resolveFrame, type FrameInput, type FrameMetrics } from "./frame.ts";
import { renderLogic } from "./build.ts";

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

test("the committed FrameLogic.js is the current build and qml's copy agrees", () => {
  const bundle = readFileSync(new URL("./FrameLogic.js", import.meta.url), "utf8");
  assert.equal(bundle, renderLogic(), "FrameLogic.js is stale: run build.ts");
  const context: { resolveFrame?: typeof resolveFrame } = {};
  vm.runInNewContext(`${bundle.replace(".pragma library", "")}\nthis.resolveFrame = resolveFrame;`, context);
  const input: FrameInput = { radius: 8, padding: 0, border: 0, margin: -8, mask: 7, fit: "nested", outer: card, width: 100, height: 20 };
  assert.equal(JSON.stringify(context.resolveFrame!(input)), JSON.stringify(resolveFrame(input)));
});
