/**
 * the notification center's pure math (center.ts).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/center.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardProgress, centerOrder, edgeAt, edgeBand, edgeBlurMax, edgeVeilMax, historyMatch, modelOps, slideOffset, swipeCloses, swipeTrack } from "./center.ts";
import type { ModelOp } from "./center.ts";

test("the edge effect is strongest at the bezel and gone at the band's inner edge", () => {
  const bezel = edgeAt(0, 500, 1);
  assert.equal(bezel.radius, edgeBlurMax);
  assert.equal(bezel.veil, edgeVeilMax);
  assert.equal(edgeAt(500, 500, 1).strength, 0);
  assert.equal(edgeAt(900, 500, 1).strength, 0);
  // monotonic falloff toward the centre.
  let prev = Infinity;
  for (let d = 0; d <= 500; d += 25) {
    const s = edgeAt(d, 500, 1).strength;
    assert.ok(s <= prev);
    prev = s;
  }
});

test("closed or bandless: no effect; progress scales it", () => {
  assert.equal(edgeAt(0, 500, 0).strength, 0);
  assert.equal(edgeAt(0, 0, 1).strength, 0);
  assert.equal(edgeAt(0, 500, 0.5).radius, edgeBlurMax / 2);
  assert.equal(edgeAt(0, 500, 2).radius, edgeBlurMax, "overshoot clamps");
});

test("the band never exceeds the output", () => {
  assert.equal(edgeBand(1280, 352), 512);
  assert.equal(edgeBand(400, 352), 400);
});

test("the column slides in from the bezel and a drag only pushes it back out", () => {
  assert.equal(slideOffset(0, 352, 0), 352);
  assert.equal(slideOffset(1, 352, 0), 0);
  assert.equal(slideOffset(1, 352, 40), 40);
  assert.equal(slideOffset(1, 352, -40), 0, "dragging toward the centre doesn't pull it past home");
});

test("cards materialize only once the column is half in", () => {
  assert.equal(cardProgress(0.3), 0);
  assert.equal(cardProgress(0.5), 0);
  assert.equal(cardProgress(1), 1);
  assert.ok(cardProgress(0.75) > 0 && cardProgress(0.75) < 1);
});

test("a swipe back closes past a third or on a flick", () => {
  assert.equal(swipeCloses(130, 0, 352), true);
  assert.equal(swipeCloses(100, 0, 352), false);
  assert.equal(swipeCloses(30, 900, 352), true);
  assert.equal(swipeCloses(8, 900, 352), false, "a tap's jitter is not a flick");
});

test("history groups stay contiguous at their newest member", () => {
  assert.deepEqual(centerOrder(["a", "b", "a", "c", "b"]), [0, 2, 1, 4, 3]);
  assert.deepEqual(centerOrder([]), []);
  assert.deepEqual(centerOrder(["constructor", "x", "constructor"]), [0, 2, 1]);
});

test("a replacement updates its history entry instead of adding one", () => {
  const live = {};
  const entries = [{ live: {}, id: -1 }, { live: live, id: -2 }, { live: null, id: 3 }];
  assert.equal(historyMatch(entries, live, 0), 1, "an id-less replacement matches its live notification (review S4)");
  assert.equal(historyMatch(entries, {}, 3), 2);
  assert.equal(historyMatch(entries, null, 0), -1, "a detached entry never matches by its null live");
  assert.equal(historyMatch(entries, {}, 9), -1);
  assert.equal(historyMatch(entries, {}, 0), -1, "id 0 never matches");
});

test("a swipe's release reads the tracked drag, not qt's zeroed translation (review S1)", () => {
  // qt's order on release: translationChanged(0) with active false, then activeChanged.
  let dx = 0;
  for (const t of [10, 80, 160]) dx = swipeTrack(true, t, dx);
  dx = swipeTrack(false, 0, dx);
  assert.equal(dx, 160);
  assert.equal(swipeCloses(dx, 0, 352), true, "past a third closes");
  assert.equal(swipeTrack(true, -40, dx), 0, "toward the centre clamps to 0");
  let short = 0;
  for (const t of [10, 60]) short = swipeTrack(true, t, short);
  assert.equal(swipeCloses(swipeTrack(false, 0, short), 0, 352), false, "a short drag springs back");
});

function apply(before: number[], ops: ModelOp[]): number[] {
  const cur = before.slice();
  for (const o of ops) {
    if (o.op === "remove") cur.splice(o.at, 1);
    else if (o.op === "insert") cur.splice(o.at, 0, o.id);
    else cur.splice(o.to, 0, cur.splice(o.from, 1)[0]!);
  }
  return cur;
}

test("history rows change by ListModel ops, never a new model (review S3)", () => {
  assert.deepEqual(modelOps([1, 2, 3, 4], [1, 2, 4]), [{ op: "remove", at: 2 }], "a dismissal is one remove");
  assert.deepEqual(modelOps([1, 2, 3], [9, 1, 2, 3]), [{ op: "insert", at: 0, id: 9 }], "an arrival is one insert");
  assert.deepEqual(modelOps([1, 2, 3], [3, 1, 2]), [{ op: "move", from: 2, to: 0 }], "a replacement is one move");
  assert.deepEqual(modelOps([1, 2, 3], [1, 2, 3]), []);
  assert.deepEqual(modelOps([], []), []);
  const cases: [number[], number[]][] = [
    [[1, 2, 3, 4, 5], [6, 3, 1, 5]],
    [[1, 2, 3], []],
    [[], [4, 5]],
    [[1, 2, 3, 4], [4, 3, 2, 1]],
    [[5, 1, 2, 3, 4], [7, 1, 5, 4, 8]],
  ];
  for (const [before, after] of cases) assert.deepEqual(apply(before, modelOps(before, after)), after);
});
