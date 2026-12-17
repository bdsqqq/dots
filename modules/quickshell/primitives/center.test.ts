/**
 * the notification center's pure math (center.ts).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/center.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardProgress, centerOrder, edgeAt, edgeBand, edgeBlurMax, edgeVeilMax, historyMatch, slideOffset, swipeCloses } from "./center.ts";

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
  const entries = [{ source: {}, id: 3 }, { source: live, id: 7 }];
  assert.equal(historyMatch(entries, live, 0), 1);
  assert.equal(historyMatch(entries, {}, 3), 0);
  assert.equal(historyMatch(entries, {}, 9), -1);
  assert.equal(historyMatch(entries, {}, 0), -1, "id 0 never matches");
});
