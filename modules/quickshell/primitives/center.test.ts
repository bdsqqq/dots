/**
 * the notification center's pure math (center.ts).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/center.test.ts
 */
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { barUnder, underBar, cornerCover, seamComposite, seamFallback, seamLayer, seamWeight, veilAlpha, edgeMix, barBand, barBlurMax, barFadePast, barVeilMax, centerOrder, centerSync, edgeAt, edgeBand, edgeBlurMax, edgeVeilMax, historyMatch, holdStable, modelOps, modelRuns, slideOffset, dragPosition, centerDismiss } from "./center.ts";
import { snapTarget } from "./fluid.ts";
import type { ModelOp } from "./center.ts";
import { groupSlots, scrollAnchor, stableAfterArrival } from "./stack.ts";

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

test("the bar: darkest at the top bezel, readable mid-bar, gone a little below it", () => {
  const barHeight = 32;
  const band = barBand(barHeight);
  assert.equal(band, barHeight + barFadePast);
  const top = edgeAt(0, band, 1, barBlurMax, barVeilMax);
  assert.equal(top.radius, barBlurMax);
  assert.equal(top.veil, barVeilMax);
  // light ink (#F5F5F5) over a white window at mid-bar: ≥ 4.5:1.
  const mid = edgeAt(barHeight / 2, band, 1, barBlurMax, barVeilMax);
  const lum = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const bg = lum(255 * (1 - mid.veil));
  assert.ok((lum(0xf5) + 0.05) / (bg + 0.05) >= 4.5, "mid-bar contrast " + mid.veil);
  // the bar's bottom keeps a little, the band's end none: no hard edge.
  const bottom = edgeAt(barHeight, band, 1, barBlurMax, barVeilMax).strength;
  assert.ok(bottom > 0 && bottom < 0.3, "bottom " + bottom);
  assert.equal(edgeAt(band, band, 1, barBlurMax, barVeilMax).strength, 0);
  // continuous: no row-to-row step bigger than a smooth ramp's.
  for (let y = 1; y <= band; y++) {
    const d = edgeAt(y - 1, band, 1, barBlurMax, barVeilMax).strength - edgeAt(y, band, 1, barBlurMax, barVeilMax).strength;
    assert.ok(d >= 0 && d < 2 / band, "row " + y);
  }
});

test("the center over the bar: the larger band wins, never a double tint", () => {
  const band = barBand(32);
  for (let y = 0; y <= band; y += 4) {
    const top = edgeAt(y, band, 1, barBlurMax, barVeilMax);
    const right = edgeAt(100, 500, 1);
    const m = edgeMix(right, top);
    assert.equal(m.veil, Math.max(top.veil, right.veil));
    assert.ok(m.veil <= Math.max(barVeilMax, edgeVeilMax));
  }
  // below the bar's band the center is unchanged.
  assert.deepEqual(edgeMix(edgeAt(100, 500, 1), edgeAt(band, band, 1, barBlurMax, barVeilMax)), edgeAt(100, 500, 1));
});

test("over a fullscreen window the bar is a translucent veil, no frozen pixels", () => {
  const barHeight = 32;
  const band = barBand(barHeight);
  // the darkening alone: the same ramp as the live pass's veil.
  for (let y = 0; y <= band; y++) {
    assert.equal(veilAlpha(y, band), edgeAt(y, band, 1, barBlurMax, barVeilMax).veil, "row " + y);
  }
  // never opaque, so the window shows through even at the bezel.
  assert.ok(veilAlpha(0, band) < 1);
  // the fade under the strip is mostly clear and gone at the band's end.
  assert.ok(veilAlpha(barHeight, band) < 0.3 * barVeilMax);
  assert.equal(veilAlpha(band, band), 0);
});

test("the edge blur leaves the screen's corner cutouts pure black", () => {
  const w = 1920, h = 1200, r = 8;
  // each corner's pixel is the bezel, fully.
  for (const [x, y] of [[0.5, 0.5], [w - 0.5, 0.5], [0.5, h - 0.5], [w - 0.5, h - 0.5]] as const) {
    assert.equal(cornerCover(x, y, w, h, r), 1, x + "," + y);
  }
  // inside the rounded rect, untouched: along the edges and the arc's inside.
  assert.equal(cornerCover(w / 2, 0.5, w, h, r), 0);
  assert.equal(cornerCover(0.5, h / 2, w, h, r), 0);
  assert.equal(cornerCover(r, r, w, h, r), 0);
  assert.equal(cornerCover(r - (r - 1) / Math.SQRT2, r - (r - 1) / Math.SQRT2, w, h, r), 0);
  // a one-px antialiased ramp across the arc, monotone outward.
  let prev = 0;
  for (let d = 0; d <= r * Math.SQRT2; d += 0.25) {
    const c = cornerCover(r - d / Math.SQRT2, r - d / Math.SQRT2, w, h, r);
    assert.ok(c >= prev, "d " + d);
    prev = c;
  }
  assert.equal(cornerCover(r - (r + 1) / Math.SQRT2, r - (r + 1) / Math.SQRT2, w, h, r), 1);
  // off: no corners.
  assert.equal(cornerCover(0, 0, w, h, 0), 0);
  // 853 logical px at 1.5 are 1279.5: the last pixel's centre is on the edge.
  assert.equal(cornerCover(1279.5 / 1.5, 300, 853, 533, r, 1.5), 0);
});

test("barBand never goes negative", () => {
  assert.equal(barBand(-5), barFadePast);
});

test("the column slides in from the bezel", () => {
  assert.equal(slideOffset(0, 352), 352);
  assert.equal(slideOffset(1, 352), 0);
  assert.equal(slideOffset(0.5, 352), 176);
  assert.ok(slideOffset(1.05, 352) < 0, "an overshoot carries it past home");
});

test("large slides ease into 32px of overtravel for both the finger and the spring", () => {
  for (const travel of [352, 700]) {
    const held = dragPosition(1, -travel, travel);
    const offset = slideOffset(held, travel);
    assert.ok(Math.abs(slideOffset(1 + 0.01 / travel, travel) + 0.01) < 0.00001);
    assert.ok(offset < 0 && offset > -32);
    assert.ok(Math.abs(slideOffset(dragPosition(held, 0, travel), travel) - offset) < 1e-9);
    assert.ok(slideOffset(1.4, travel) < offset);
    assert.ok(Math.abs(slideOffset(1000, travel) + 32) < 0.01);
  }
  for (const travel of [32, 100]) assert.equal(slideOffset(1.25, travel), -travel / 4);
});

test("a drag moves the column 1:1 out and rubber-bands inward", () => {
  assert.equal(dragPosition(1, 176, 352), 0.5);
  assert.equal(dragPosition(0.6, 0, 352), 0.6, "taken mid-flight, it doesn't jump");
  const inward = dragPosition(1, -352, 352);
  assert.ok(inward > 1 && inward < 1.3);
});

test("taken past home, the column doesn't jump", () => {
  for (const from of [1.01, 1.068, 1.16, 1.25]) assert.ok(Math.abs(dragPosition(from, 0, 352) - from) < 1e-9, `${from}`);
  assert.ok(dragPosition(1.16, 20, 352) < 1.16);
});

test("a slow drag closes past a third of the column", () => {
  const release = (dx: number) => snapTarget(dragPosition(1, dx, 352), 0, 1 - centerDismiss);
  assert.equal(release(352 / 3 - 2), 1);
  assert.equal(release(352 / 3 + 2), 0);
});

test("the column and its backdrop come and go together", () => {
  const travel = 352;
  const gap = 16;
  for (let p = 0; p <= 1; p += 0.001) {
    const shown = travel - slideOffset(p, travel);
    const veil = edgeAt(0, 512, p).veil * 255;
    // no cards yet: the bezel is darkened by less than 5 of 255.
    if (shown <= gap) assert.ok(veil < 5, `${p}`);
    if (p > gap / travel + 0.001) assert.ok(shown > gap, `${p}`);
  }
});

test("nothing in the center fades with the slide but its backdrop", () => {
  const qml = readFileSync(new URL("../NotificationCenter.qml", import.meta.url), "utf8");
  assert.doesNotMatch(qml, /opacity:.*(progress|position|materialize)/i);
  // LiquidGlass's own ramp stays at its default, 1.
  const ramps = qml.split("\n").filter((l) => /^\s*progress:/.test(l));
  assert.deepEqual(ramps, []);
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

// rows as the center shows them: history newest first, in centerOrder.
function shown(history: { id: number; key: string }[]): { id: number; key: string }[] {
  return centerOrder(history.map((e) => e.key)).map((i) => history[i]!);
}
// each row's y (88px a shown card, 0 a hidden group member), in list order.
function layout(rows: { key: string }[]): { y: number; h: number }[] {
  let y = 0;
  return groupSlots(rows.map((r) => r.key), {}).map((s) => {
    const r = { y, h: s.shown ? 80 : 0 };
    y += s.shown ? 88 : 0;
    return r;
  });
}

test("hidden group members have a row only while they close", () => {
  const before = [{ id: 1, key: "a" }, { id: 2, key: "a" }, { id: 3, key: "b" }];
  const slots = groupSlots(before.map((r) => r.key), {});
  const arrived = [{ id: 9, key: "b" }, { id: 3, key: "b" }, { id: 1, key: "a" }, { id: 2, key: "a" }];
  assert.deepEqual(centerSync(before, slots, arrived, {}, [1, 3], null, [], 4).list, [9, 1], "unmapped, the old front goes");
  const up = centerSync(before, slots, arrived, {}, [1, 3], [1, 3], [], 4);
  assert.deepEqual(up.list, [9, 3, 1], "mapped, it closes in its row");
  assert.deepEqual(up.opening, []);
  assert.equal(up.places[1]!.spaced, false, "no gap after the last card");
  assert.deepEqual(up.from[9]!.slot, slots[0], "an arrival starts in the slot its index had");
  const opened = centerSync(before, slots, before, { a: true }, [1, 3], [1, 3], [], 4);
  assert.equal(opened.changed, false);
  assert.deepEqual(opened.opening, [2]);
  assert.deepEqual(opened.list, [1, 2, 3]);
  assert.deepEqual(centerSync(before, slots, before.slice(1), {}, [1, 3], [1, 3], [], 4).opening, [2], "the next front opens too");
  assert.deepEqual(centerSync(before, opened.slots, before, {}, [1, 2, 3], [1, 2, 3], [], 4).list, [1, 2, 3], "closing, it keeps its row");
  assert.deepEqual(centerSync(before, slots, before, {}, [1, 2, 3], [1, 3], [], 4).list, [1, 3], "closed, it goes");
});

test("neighbouring rows change in one go", () => {
  assert.deepEqual(modelRuns(modelOps([1, 2, 3, 4, 5], [1, 5])), [{ op: "remove", at: 1, count: 3 }]);
  assert.deepEqual(modelRuns(modelOps([1, 5], [1, 2, 3, 4, 5])), [{ op: "insert", at: 1, ids: [2, 3, 4] }]);
  assert.deepEqual(modelRuns(modelOps([1, 2, 3, 4], [2, 4])), [{ op: "remove", at: 2, count: 1 }, { op: "remove", at: 0, count: 1 }], "not across one that stays");
  assert.deepEqual(modelRuns(modelOps([1, 2, 3], [3, 1, 2])), [{ op: "move", from: 2, to: 0 }]);
});

test("a long group opens with its first rows, the rest are late once", () => {
  const rows = [1, 2, 3, 4, 5, 6].map((id) => ({ id, key: "a" }));
  const slots = groupSlots(rows.map((r) => r.key), {});
  const opened = centerSync(rows, slots, rows, { a: true }, [1], [1], [], 2);
  assert.deepEqual([opened.opening, opened.late, opened.list], [[2, 3], [4, 5, 6], [1, 2, 3]]);
  const again = centerSync(rows, opened.slots, rows, { a: true }, [1, 2, 3], [1, 2, 3], [4, 5, 6], 2);
  assert.deepEqual([again.opening, again.late, again.list], [[], [], [1, 2, 3]], "still waiting");
  const closed = centerSync(rows, opened.slots, rows, {}, [1, 2, 3], [1, 2, 3], [4, 5, 6], 2);
  assert.deepEqual(closed.list, [1, 2, 3], "one that never came needs no closing");
});

test("round 2 S2: an arrival for the anchored app hands the hold to the next row that stays", () => {
  // five apps, app 4 two notices deep; scrolled so app 4's front is the anchor.
  const history = [
    { id: 1, key: "a1" }, { id: 2, key: "a2" }, { id: 3, key: "a3" },
    { id: 4, key: "a4" }, { id: 5, key: "a5" }, { id: 6, key: "a4" },
  ];
  const before = shown(history);
  assert.deepEqual(before.map((r) => r.id), [1, 2, 3, 4, 6, 5]);
  const rowsBefore = layout(before);
  const contentY = 270; // 6px into app 4's front (y 264)
  const after = shown([{ id: 7, key: "a4" }, ...history]);
  const stable = holdStable(before, after, {});
  assert.deepEqual(stable, [true, true, true, false, false, true], "app 4 moves to the top and collapses");
  // the old rule (any row that stays) kept app 4; the new one hands off to app 5.
  const a = scrollAnchor(rowsBefore, contentY, 0, (i) => !stable[i])!;
  assert.equal(before[a.index]!.id, 5);
  const rowsAfter = layout(after);
  const y5Before = rowsBefore[5]!.y - contentY;
  const newContentY = rowsAfter[after.findIndex((r) => r.id === 5)]!.y + a.offset;
  assert.equal(rowsAfter[after.findIndex((r) => r.id === 5)]!.y - newContentY, y5Before, "app 5 keeps its place on screen");
});

test("holdStable agrees with stableAfterArrival for arrivals, and handles leaves", () => {
  const cases: string[][] = [["a", "b", "c", "d"], ["a", "c", "c", "x"], ["c", "c", "x"], ["p", "a", "a", "c", "b"]];
  for (const keys of cases) {
    for (const key of ["c", "a", "z"]) {
      const before = keys.map((k, i) => ({ id: i + 1, key: k }));
      const after = shown([{ id: 99, key }, ...before]);
      // stableAfterArrival assumes groups already contiguous, as centerOrder keeps them.
      const contiguous = shown(before);
      assert.deepEqual(holdStable(contiguous, after, {}), stableAfterArrival(contiguous.map((r) => r.key), {}, key), `${keys} + ${key}`);
    }
  }
  // a dismissal: the leaver can't hold, the rest can; a group collapsing to one shows its last.
  const before = [{ id: 1, key: "a" }, { id: 2, key: "b" }, { id: 3, key: "b" }, { id: 4, key: "c" }];
  assert.deepEqual(holdStable(before, [before[0]!, before[2]!, before[3]!], {}), [true, false, false, true]);
  assert.deepEqual(holdStable(before, [before[0]!, before[1]!, before[2]!], { b: true }), [true, true, true, false]);
});

test("final S1: dismissing the newest of an interleaved group holds the rows it passes", () => {
  // history newest first: A, B … M, A. A's front (id 1) is the newest; dismissing it sends A to the bottom.
  const keys = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "A"];
  const history = keys.map((key, i) => ({ id: i + 1, key }));
  const before = shown(history);
  assert.deepEqual(before.map((r) => r.id), [1, 14, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const after = shown(history.filter((e) => e.id !== 1));
  assert.deepEqual(after.map((r) => r.id), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  const stable = holdStable(before, after, {});
  // A is displaced; B–M only shift up by A's card, so each still holds.
  assert.deepEqual(stable, [false, false, true, true, true, true, true, true, true, true, true, true, true, true]);
  const rowsBefore = layout(before);
  const contentY = 270; // 6px into the fourth card (D, y 264)
  const anchor = scrollAnchor(rowsBefore, contentY, 0, (i) => !stable[i])!;
  assert.ok(anchor, "a visible survivor anchors");
  const id = before[anchor.index]!.id;
  assert.equal(id, 4);
  const rowsAfter = layout(after);
  const at = after.findIndex((r) => r.id === id);
  const newContentY = rowsAfter[at]!.y + anchor.offset;
  assert.equal(rowsAfter[at]!.y - newContentY, rowsBefore[anchor.index]!.y - contentY, "the anchor keeps its place on screen");
  // withdrawing the older A (id 14) only shrinks A in place: everyone surviving holds.
  assert.deepEqual(holdStable(before, shown(history.filter((e) => e.id !== 14)), {}), [true, false, true, true, true, true, true, true, true, true, true, true, true, true]);
});

test("final S1: a dismissal inside a group that keeps its place holds its neighbours", () => {
  const history = [{ id: 1, key: "a" }, { id: 2, key: "b" }, { id: 3, key: "c" }, { id: 4, key: "b" }];
  const before = shown(history);
  // b's newest leaves but b still sits between a and c: not displaced, so c
  // holds (id 4 was hidden behind b's front, so it can't).
  assert.deepEqual(holdStable(before, shown(history.filter((e) => e.id !== 2)), {}), [true, false, false, true]);
});

test("under a veiled bar the center's blur fades in below the strip, no step, either surface on top", () => {
  const barHeight = 32;
  const band = barBand(barHeight);
  const barVeil = (y: number) => veilAlpha(barHeight + y, band);
  const strip = barVeil(0);
  const fade = barFadePast;
  // nothing at the strip's edge, all of it by the bar's band end, monotone.
  assert.equal(seamWeight(strip, strip), 0);
  assert.equal(seamWeight(0, strip), 1);
  assert.equal(seamWeight(0.1, 0), 1);
  let prev = -1;
  for (let y = 0; y <= fade; y += 0.25) {
    const k = seamWeight(barVeil(y), strip);
    assert.ok(k >= prev, "weight " + y);
    prev = k;
  }
  // the blur radius ramps from 0 too (the shader scales it by k).
  assert.equal(edgeAt(0, 500, 1).radius * seamWeight(strip, strip), 0);
  // the layer is premultiplied: never brighter than its alpha.
  for (let y = 0; y <= fade; y += 2) {
    const l = seamLayer(1, 0.3, barVeil(y), strip);
    assert.ok(l.rgb <= l.alpha + 1e-12);
  }
  // niri stacks overlay surfaces by map order: the bar shown after the
  // center opened sits on top. below the strip the bar hands the center's
  // band to the center (draws nothing there), so either order composites
  // the same. across the whole band (x, in from its inner edge) at every
  // strength: at the strip it is the window under the strip's veil and the
  // right band's, at the bar's band end the center's blur; between, every
  // row lies between the two and moves one way.
  const centerBand = 500;
  for (let x = 0; x <= centerBand; x += 10)
    for (let s = 0; s <= 1.0001; s += 0.05) {
      const right = edgeAt(centerBand - x, centerBand, s).veil;
      for (const [window, blurred] of [[1, 0.2], [1, 1], [0.5, 0.5], [0.2, 1], [1, 0.05], [0, 1], [1, 0]] as const) {
        const rows: number[] = [];
        for (let y = 0; y <= fade; y += 0.25) {
          const a = seamComposite(window, blurred, right, barVeil(y), strip, true);
          const b = seamComposite(window, blurred, right, barVeil(y), strip, false);
          assert.ok(Math.abs(a - b) < 1e-12, `order x=${x} s=${s}`);
          rows.push(a);
        }
        const first = rows[0]!, last = rows[rows.length - 1]!;
        assert.ok(Math.abs(first - (1 - Math.max(right, strip)) * window) < 1e-12, `strip x=${x} s=${s}`);
        assert.ok(Math.abs(last - (1 - right) * blurred) < 1e-12, `end x=${x} s=${s}`);
        const lo = Math.min(first, last), hi = Math.max(first, last), dir = Math.sign(last - first);
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i]!;
          assert.ok(v <= hi + 1e-3 && v >= lo - 1e-3, `overshoot ${v} x=${x} s=${s} ${window}/${blurred}`);
          if (i > 0) assert.ok((v - rows[i - 1]!) * dir >= -1e-12, `monotone x=${x} s=${s} ${window}/${blurred}`);
        }
      }
    }
  // at the band's inner edge (no right band, nothing blurred yet: the
  // capture is the window) the center matches the bar's veil beside it,
  // row for row, so the band's edge shows no column either.
  for (let y = 0; y <= fade; y += 0.25)
    assert.ok(Math.abs(seamComposite(0.7, 0.7, 0, barVeil(y), strip) - (1 - barVeil(y)) * 0.7) < 1e-12, "inner edge " + y);
  // the black fallback (no capture): the same lerp with the window for the
  // blur, monotone and within its ends.
  for (const right of [0, 0.1, 0.38]) {
    let last = -1;
    for (let y = 0; y <= fade; y += 0.25) {
      const a = seamFallback(right, barVeil(y), strip);
      assert.ok(a <= Math.max(right, strip) + 1e-12 && a >= right - 1e-12, "fallback " + y);
      assert.ok(1 - a >= last - 1e-12);
      last = 1 - a;
      assert.ok(Math.abs((1 - a) * 0.6 - seamComposite(0.6, 0.6, right, barVeil(y), strip)) < 1e-12);
    }
  }
});

test("what passes under the bar fades about the strip's lower edge, clear of a panel at rest", () => {
  assert.equal(underBar(32 - barUnder / 2, 32), 0);
  assert.equal(underBar(32, 32), 0.5);
  // a panel rests space2 below the strip.
  assert.equal(underBar(40, 32), 1);
  for (let y = 24; y < 40; y += 0.25) {
    const step = underBar(y + 0.25, 32) - underBar(y, 32);
    assert.ok(step >= 0 && step < 0.03, "no line at " + y);
  }
});
