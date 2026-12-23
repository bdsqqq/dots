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

import { arrivalAnchor, exitPlays, groupKey, hitRects, leaveCall, stableAfterArrival } from "./stack.ts";

test("S9: an app called constructor is just a key", () => {
  const s = groupSlots(["constructor", "constructor", "toString"], {});
  assert.deepEqual(s.map((x) => [x.size, x.shown]), [[2, true], [2, false], [1, true]]);
  assert.equal(groupSlots(["constructor", "constructor"], { constructor: true })[1]!.shown, true);
  assert.deepEqual(regroupMoves(["constructor", "x", "constructor"]), [[2, 1]]);
  assert.equal(groupKey("constructor", "", 1), "desktop:constructor");
});

test("S6: group by desktop entry, not display name; name only as a fallback", () => {
  assert.notEqual(groupKey("org.a.Mail", "Mail", 1), groupKey("org.b.Mail", "Mail", 2));
  assert.equal(groupKey("org.a.Mail", "Mail", 1), groupKey("org.a.Mail", "Mail (2)", 2));
  assert.equal(groupKey("", "Mail", 1), "name:Mail");
  assert.notEqual(groupKey("Mail", "", 1), groupKey("", "Mail", 2), "namespaced: an id never meets a name");
  assert.notEqual(groupKey("", "", 1), groupKey("", "", 2));
});

test("S2: release never calls the server; only the user dismisses, only the clock expires", () => {
  assert.equal(leaveCall("dismissed", false), "dismiss");
  assert.equal(leaveCall("expired", false), "expire");
  assert.equal(leaveCall("closed", false), null, "closed by the server: release only");
  assert.equal(leaveCall("closed", true), null);
  assert.equal(leaveCall("expired", true), null, "closed during its exit: no second close");
  assert.equal(leaveCall("dismissed", true), null);
});

test("S3/S5: hidden rows and parked stacks release at once, no exit", () => {
  assert.equal(exitPlays({ top: 40, bottom: 40 }, 300), false, "hidden group member: zero height");
  assert.equal(exitPlays(null, 300), false);
  assert.equal(exitPlays({ top: 10, bottom: 90 }, 300), true);
  assert.equal(exitPlays({ top: 10, bottom: 90 }, 300, false), false, "parked/unmapped");
});

test("S4: an arrival for a lower group keeps the anchor; a group front hiding hands off", () => {
  // nine 80px cards (gap 8): a b c d e f g h i; scrolled to 190, anchor c (y 176).
  const keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const rows = keys.map((_, i) => ({ y: i * 88, h: 80 }));
  const stable = stableAfterArrival(keys, {}, "g");
  assert.deepEqual(stable, [true, true, true, true, true, true, false, true, true]);
  assert.deepEqual(arrivalAnchor(rows, 190, 2, stable), { index: 2, offset: 14 });
  // the arrival is the anchor's own app: the old front hides, the next row holds.
  const own = stableAfterArrival(keys, {}, "c");
  assert.deepEqual(arrivalAnchor(rows, 190, 2, own), { index: 3, offset: 190 - 264 });
  // expanded: the anchor's group moves up, so it can't hold either.
  assert.equal(stableAfterArrival(["a", "c", "c"], { c: true }, "c")[2], false);
  assert.equal(arrivalAnchor(rows, 0, -1, stable), null);
});

test("round 2 S2: a same-app arrival over an expanded group already first keeps the anchor", () => {
  // 30 expanded rows of one app, scrolled into the middle: nothing moves, nothing hides.
  const keys = Array.from({ length: 30 }, () => "c");
  const rows = keys.map((_, i) => ({ y: i * 88, h: 80 }));
  const stable = stableAfterArrival(keys, { c: true }, "c");
  assert.ok(stable.every(Boolean));
  assert.deepEqual(arrivalAnchor(rows, 1000, 11, stable), { index: 11, offset: 1000 - 968 });
  // collapsed, the old front hides: the next shown row holds.
  const collapsed = stableAfterArrival(["c", "c", "x"], {}, "c");
  assert.deepEqual(collapsed, [false, false, true]);
  // an expanded group below others still moves up: its rows can't hold.
  assert.deepEqual(stableAfterArrival(["a", "c", "c"], { c: true }, "c"), [true, false, false]);
});

test("round 2 S3: re-keying a collapsed front never hands the anchor to its hidden successor", () => {
  // P A A C B: the first A (index 1) becomes B and moves to the top.
  const keys = ["P", "A", "A", "C", "B"];
  const stable = stableAfterArrival(keys, {}, "B", 1);
  assert.deepEqual(stable, [true, false, false, true, false], "the second A was hidden before: not a candidate");
  const rows = [{ y: 0, h: 80 }, { y: 88, h: 80 }, { y: 168, h: 0 }, { y: 176, h: 80 }, { y: 264, h: 80 }];
  assert.deepEqual(arrivalAnchor(rows, 100, 1, stable), { index: 3, offset: 100 - 176 });
});

test("S8: the mask is the cards and the title, gaps pass through, clipped to the viewport", () => {
  const title = { x: 10, y: 8, width: 320, height: 40 };
  const r = hitRects([{ top: -30, bottom: 20 }, { top: 28, bottom: 108 }, { top: 116, bottom: 400 }, { top: 5, bottom: 5 }], 10, 48, 320, 300, 26, title);
  assert.deepEqual(r, [
    title,
    { x: 10, y: 48, width: 320, height: 20 },
    { x: 10, y: 76, width: 320, height: 80 },
    { x: -3, y: 63, width: 26, height: 26 },
    { x: 10, y: 164, width: 320, height: 184 },
    { x: -3, y: 151, width: 26, height: 26 },
  ]);
  // the gap between the second and third card (window y 156..164) passes through right of the × square.
  const inside = (px: number, py: number) => r.some((q) => px >= q.x && px < q.x + q.width && py >= q.y && py < q.y + q.height);
  assert.equal(inside(200, 160), false);
  assert.equal(inside(200, 100), true);
  // the 8px gap between the second and third card is outside every rect but the third's × margin.
  assert.equal(hitRects([], 0, 0, 320, 300, 10, null).length, 0);
});

test("a card on its way in takes input where it is", () => {
  const [card, x] = hitRects([{ top: 0, bottom: 80, x: 320 }], 10, 48, 320, 300, 26, null);
  assert.equal(card!.x, 330);
  assert.equal(x!.x, 317, "its × too");
});

test("round 2 S6: the region pool covers every painted card, however many", async () => {
  const { regionPool } = await import("./stack.ts");
  // thirteen short cards in a tall viewport, each with its × square, plus the title.
  const spans = Array.from({ length: 13 }, (_, i) => ({ top: i * 48, bottom: i * 48 + 40 }));
  const rects = hitRects(spans, 10, 48, 320, 2000, 26, { x: 10, y: 8, width: 320, height: 40 });
  assert.equal(rects.length, 27);
  const pool = regionPool(0, rects.length);
  assert.ok(pool >= rects.length);
  assert.equal(pool, 32);
  assert.equal(regionPool(pool, 3), pool, "never shrinks");
  assert.equal(regionPool(32, 33), 40);
  assert.equal(regionPool(0, 0), 0);
});

test("icons: image, then appIcon, then the desktop entry's; paths as is, names resolved, else none", async () => {
  const { iconSource } = await import("./stack.ts");
  const theme = (n: string) => (n === "slack" ? "/run/icons/slack.svg" : "");
  assert.equal(iconSource("image://qsimage/1", "slack", "x", theme), "image://qsimage/1");
  assert.equal(iconSource("", "/tmp/shot.png", "", theme), "file:///tmp/shot.png");
  assert.equal(iconSource("", "file:///a.png", "", theme), "file:///a.png");
  assert.equal(iconSource("", "slack", "", theme), "/run/icons/slack.svg");
  assert.equal(iconSource("", "missing-icon", "slack", theme), "/run/icons/slack.svg", "an unknown name falls through");
  assert.equal(iconSource("", "", "", theme), "");
  assert.equal(iconSource(null, undefined, "missing", theme), "");
});
