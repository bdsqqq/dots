/**
 * receding rows (stack.ts): transform endpoints, different heights, scrolling
 * both ways and the topmost hit (DESIGN.md slice C1).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/stack.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { anchorHandoff, anchoredY, exitPlays, hitRow, recede, recedeBlur, rowTops, scrollAnchor, stackSmooth, visibleSpan } from "./stack.ts";
import { blurRadius, radiusAt, smooth } from "./scrolledge.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("shares the scroll edge's curve and blur radius", () => {
  for (const t of [-1, 0, 0.25, 0.5, 0.8, 1, 2]) near(stackSmooth(t), smooth(t));
  assert.ok(recedeBlur < blurRadius);
});

test("below or at H a row is left alone", () => {
  for (const y of [0, 10, 500]) {
    const r = recede(y, 100, 0, 0);
    assert.deepEqual(r, { t: 0, p: 0, top: y, scale: 1, opacity: 1, blur: 0, resting: true, retired: false });
  }
  assert.equal(recede(40, 100, 0, 40).top, 40, "exactly at H is still resting");
});

test("start endpoint: just past H the transform is continuous with rest", () => {
  const r = recede(-1e-6, 100, 0, 0);
  assert.equal(r.resting, false);
  near(r.top, 0, 1e-4);
  near(r.scale, 1, 1e-9);
  near(r.opacity, 1, 1e-9);
  near(r.blur, 0, 1e-9);
});

test("end endpoint: at t=1 the row has lifted, shrunk, faded and retired", () => {
  const r = recede(-100, 100, 0, 0);
  assert.equal(r.t, 1);
  assert.equal(r.p, 1);
  near(r.top, -20, 1e-9);
  near(r.scale, 0.9);
  near(r.opacity, 0);
  near(r.blur, 6);
  assert.equal(r.retired, true);
  assert.deepEqual(recede(-5000, 100, 0, 0), r, "clamped past t=1");
});

test("the lift is min(24, .2h): short rows lift less, tall rows cap at 24", () => {
  near(recede(-60, 60, 0, 0).top, -12);
  near(recede(-200, 200, 0, 0).top, -24);
  near(recede(-400, 400, 0, 0).top, -24);
  // the 2t − t² ease: three quarters of the lift by half way.
  near(recede(-100, 200, 0, 0).top, -24 * 0.75);
});

test("t spans the row and its gap, measured from H", () => {
  const r = recede(40 - 55, 100, 10, 40);
  near(r.t, 0.5);
  near(r.p, 0.5);
  near(r.scale, 0.95);
  near(r.opacity, 0.85, 1e-9);
  near(recede(40 - 110, 100, 10, 40).t, 1);
});

test("opacity holds (1 − .3p) until t=.8, then fades out by t=1", () => {
  const at = (t: number) => recede(-t * 100, 100, 0, 0);
  near(at(0.8).opacity, 1 - 0.3 * stackSmooth(0.8));
  assert.ok(at(0.9).opacity < at(0.8).opacity);
  near(at(0.9).opacity, (1 - 0.3 * stackSmooth(0.9)) * 0.5);
  assert.ok(at(0.99).opacity < 0.01);
});

test("monotone as y falls, and scrolling back retraces exactly", () => {
  const ys = Array.from({ length: 101 }, (_, i) => 30 - i * 1.3);
  const down = ys.map((y) => recede(y, 87, 6, 30));
  for (let i = 1; i < down.length; i++) {
    assert.ok(down[i]!.t >= down[i - 1]!.t);
    assert.ok(down[i]!.scale <= down[i - 1]!.scale);
    assert.ok(down[i]!.opacity <= down[i - 1]!.opacity + 1e-12);
    assert.ok(down[i]!.top <= down[i - 1]!.top + 1e-12);
  }
  const up = [...ys].reverse().map((y) => recede(y, 87, 6, 30));
  assert.deepEqual([...up].reverse(), down, "no hysteresis: back is the same path");
});

test("the next row covers: a receding row's ink stops at the next row's top", () => {
  // two rows, 100 and 60 tall, gap 8, scrolled 50 past H = 0.
  const [a, b] = rowTops([100, 60], 8, 50);
  const ra = recede(a!.y, a!.h, a!.g, 0);
  const span = visibleSpan(ra, a!.y, a!.h, a!.g);
  near(span.bottom, b!.y);
  assert.ok(span.top < span.bottom);
  assert.equal(recede(b!.y, b!.h, b!.g, 0).resting, true);
  // once retired nothing paints.
  const gone = rowTops([100, 60], 8, 108);
  const rg = recede(gone[0]!.y, 100, 8, 0);
  assert.equal(rg.retired, true);
  const s = visibleSpan(rg, gone[0]!.y, 100, 8);
  assert.equal(s.top, s.bottom);
});

test("different heights recede at their own rate", () => {
  const rows = rowTops([140, 60, 90], 0, 70);
  const r0 = recede(rows[0]!.y, rows[0]!.h, rows[0]!.g, 0);
  near(r0.t, 0.5);
  assert.equal(recede(rows[1]!.y, 60, 0, 0).resting, true);
  const deeper = rowTops([140, 60, 90], 0, 170);
  near(recede(deeper[1]!.y, 60, 0, 0).t, 0.5);
  assert.equal(recede(deeper[0]!.y, 140, 0, 0).retired, true);
});

test("topmost hit: the covering row wins, receding rows swallow taps", () => {
  const W = 320;
  const rows = rowTops([100, 80, 80], 0, 50);
  // y=60 is row 1 (top at 50): resting, so it activates.
  assert.equal(hitRow(rows, 0, W, 160, 60), 1);
  // y=10 shows receding row 0 only: swallowed, never passed through.
  assert.equal(hitRow(rows, 0, W, 160, 10), -1);
  // row 0 has shrunk about its centre, so its sides no longer catch taps.
  assert.equal(hitRow(rows, 0, W, 2, 10), -1);
  // the last row and past it.
  assert.equal(hitRow(rows, 0, W, 160, 200), 2);
  assert.equal(hitRow(rows, 0, W, 160, 300), -1);
  // with a header, only the resting rows below H take taps.
  const withHeader = rowTops([100, 80], 0, 0);
  assert.equal(hitRow(withHeader, 40, W, 160, 50), -1, "row 0 has slid under H");
});

test("blur is max(6p, 10b) per pixel, never stacked (review S1)", () => {
  // h=112 at y=−56: a 32px bare top band over the row's top half.
  const h = 112;
  const r = recede(-56, h, 0, 0);
  const span = visibleSpan(r, -56, h, 0);
  const rows = [{ top: span.top, bottom: span.bottom, radius: r.blur }];
  const e = { hiddenTop: 400, hiddenBottom: 400, bandTop: 32, bandBottom: 32 };
  for (let y = Math.ceil(span.top); y < span.bottom; y++) {
    near(radiusAt(y, 400, e, rows), Math.max(r.blur, 10 * (y < 32 ? smooth(1 - y / 32) : 0)));
    assert.ok(radiusAt(y, 400, e, rows) >= r.blur, `y=${y} loses the recession blur`);
  }
  // past the band the recession alone: 6p (3px at p=.5).
  near(radiusAt(40, 400, e, rows), 3);
  near(radiusAt(0, 400, e, rows), 10);
  // outside every row only the edge counts.
  near(radiusAt(200, 400, e, rows), 0);
  near(radiusAt(390, 400, e, rows), 10 * smooth(1 - 10 / 32));
});

const tops = (hs: number[]) => rowTops(hs, 0, 0).map((r) => ({ y: r.y, h: r.h }));

test("anchor: at the top nothing holds, so arrivals show at the top (review S2)", () => {
  assert.equal(scrollAnchor(tops([100, 100]), 0, 0), null);
});

test("anchor: a prepend above the view shifts contentY by the new row (review S2)", () => {
  const before = tops([100, 120, 90, 110]);
  const a = scrollAnchor(before, 64, 0)!;
  assert.deepEqual(a, { index: 0, offset: 64 });
  // a 80px row arrives at index 0: the anchored row is now index 1, at y 80.
  const after = tops([80, 100, 120, 90, 110]);
  assert.equal(anchoredY(after[a.index + 1]!.y, a.offset, 0, 500 - 200), 144);
});

test("anchor: a removal above keeps the visible row; a removal of the anchor uses the next (review S2)", () => {
  const before = tops([100, 120, 90, 110]);
  const a = scrollAnchor(before, 140, 0)!;
  assert.deepEqual(a, { index: 1, offset: 40 });
  // row 0 leaves: row 1 moves to y 0.
  const after = tops([120, 90, 110]);
  assert.equal(anchoredY(after[a.index - 1]!.y, a.offset, 0, 320 - 200), 40);
  // the anchor itself leaving is skipped: the next row holds the view.
  const b = scrollAnchor(before, 140, 0, (i) => i === 1)!;
  assert.deepEqual(b, { index: 2, offset: 140 - 220 });
  // clamped to the new end when the list got shorter.
  assert.equal(anchoredY(300, 40, 0, 120), 120);
  assert.equal(anchoredY(-10, 0, 0, 120), 0);
});

test("the leaving anchor hands off to the row after it, measured before the collapse", () => {
  // ten 100px rows at contentY 120: row 1 holds the view, row 2 shows at viewport y 80.
  const before = tops(Array(10).fill(100));
  const a = scrollAnchor(before, 120, 0)!;
  assert.deepEqual(a, { index: 1, offset: 20 });
  const h = anchorHandoff(before, 120, a.index)!;
  assert.deepEqual(h, { index: 2, offset: -80 });
  // row 1 collapses to 0 and is gone: row 2 now starts at 100 in content, and
  // contentY follows it, so row 2 stays at viewport y 80 the whole way.
  for (const collapsed of [100, 60, 0]) {
    const rowY = 100 + collapsed;
    const y = anchoredY(rowY, h.offset, 0, 1000 - 400);
    assert.equal(rowY - y, 80);
  }
  // rows already leaving are passed over; the last row hands back to the one before it.
  assert.deepEqual(anchorHandoff(before, 120, 1, (i) => i === 2), { index: 3, offset: 120 - 300 });
  assert.deepEqual(anchorHandoff(before, 850, 9), { index: 8, offset: 50 });
  assert.equal(anchorHandoff(tops([100]), 10, 0), null);
});

test("a leaving row's wrapper waits only for an exit that shows", () => {
  // no delegate: released at once.
  assert.equal(exitPlays(null, 400), false);
  // above or below the viewport: nothing to see, released at once.
  assert.equal(exitPlays({ top: -300, bottom: -200 }, 400), false);
  assert.equal(exitPlays({ top: 400, bottom: 500 }, 400), false);
  // partly or fully in view: the exit plays and releases it at its end.
  assert.equal(exitPlays({ top: -50, bottom: 50 }, 400), true);
  assert.equal(exitPlays({ top: 350, bottom: 450 }, 400), true);
  assert.equal(exitPlays({ top: 100, bottom: 200 }, 400), true);
});
