/**
 * notification cards and groups (stack.ts): peeks, group slots, regrouping
 * (DESIGN.md slice C2).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/cards.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupSlots, peekFaces, peekReserve, recede, regroupMoves } from "./stack.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("peeks: none for a single card, at most two, farthest first", () => {
  assert.deepEqual(peekFaces(1, 320, 80), []);
  assert.equal(peekFaces(2, 320, 80).length, 1);
  const f = peekFaces(7, 320, 80);
  assert.deepEqual(f.map((p) => p.d), [2, 1]);
});

test("peek d: scale 1−.06d about the bottom centre, .022·W·d lower, opacity 1−.2d", () => {
  const [far, near1] = peekFaces(3, 320, 80);
  near(near1!.scale, 0.94);
  near(near1!.opacity, 0.8);
  near(near1!.width, 320 * 0.94);
  near(near1!.x + near1!.width / 2, 160, 1e-9);
  near(near1!.y + near1!.height, 80 + 0.022 * 320);
  near(far!.scale, 0.88);
  near(far!.opacity, 0.6);
  near(far!.y + far!.height, 80 + 2 * 0.022 * 320);
});

test("reserve matches the lowest peek's bottom", () => {
  assert.equal(peekReserve(1, 320), 0);
  near(peekReserve(2, 320), 7.04);
  near(peekReserve(9, 320), 14.08);
  const faces = peekFaces(9, 320, 80);
  near(80 + peekReserve(9, 320), Math.max(...faces.map((p) => p.y + p.height)));
});

test("group slots: collapsed shows the front only, expanded shows all with one header", () => {
  const keys = ["a", "a", "a", "b", "c", "c"];
  const col = groupSlots(keys, {});
  assert.deepEqual(col.map((s) => s.shown), [true, false, false, true, true, false]);
  assert.deepEqual(col.map((s) => s.header), [false, false, false, false, false, false]);
  assert.deepEqual(col.map((s) => s.pos), [0, 1, 2, 0, 0, 1]);
  assert.equal(col[0]!.size, 3);
  const exp = groupSlots(keys, { a: true });
  assert.deepEqual(exp.map((s) => s.shown), [true, true, true, true, true, false]);
  assert.deepEqual(exp.map((s) => s.header), [true, false, false, false, false, false]);
  assert.equal(groupSlots(["b"], { b: true })[0]!.header, false, "a group of one is a plain card");
});

test("regroup: a new row pulls its group right behind it, order kept", () => {
  assert.deepEqual(regroupMoves(["a", "b", "a", "c", "a"]), [[2, 1], [4, 2]]);
  assert.deepEqual(regroupMoves(["a", "a", "b"]), []);
  assert.deepEqual(regroupMoves(["a", "b", "c"]), []);
  assert.deepEqual(regroupMoves([]), []);
  // applying the moves leaves groups contiguous
  const list = ["a", "b", "a", "c", "a"];
  for (const [from, to] of regroupMoves(list)) list.splice(to, 0, list.splice(from, 1)[0]!);
  assert.deepEqual(list, ["a", "a", "a", "b", "c"]);
});

test("dim rows: a card resting under the title row (y ≥ H) is fully opaque", () => {
  // C2 lays rows out from the title row's bottom: viewport y starts at H.
  for (const H of [0, 44]) for (const y of [H, H + 0.5, H + 300]) assert.equal(recede(y, 80, 8, H).opacity, 1);
});

test("recedeRect: identity at rest, scaled about the top centre when receding", async () => {
  const { recedeRect } = await import("./stack.ts");
  const rect = { x: 10, y: 20, width: 300, height: 80 };
  assert.deepEqual(recedeRect(rect, recede(50, 100, 8, 0), 50, 320), rect);
  const r = recede(-54, 100, 8, 0);
  const out = recedeRect(rect, r, -54, 320);
  near(out.width, 300 * r.scale);
  near(out.x + out.width / 2, 160 + (160 - 160) * r.scale);
  near(out.y, r.top + 54 + 20 * r.scale);
});
