/**
 * the notification center's pure math (center.ts).
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/center.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cornerCover, seamComposite, seamFallback, seamHandoff, seamLayer, seamWeight, veilAlpha, edgeMix, barBand, barBlurMax, barFadePast, barVeilMax, cardProgress, centerOrder, edgeAt, edgeBand, edgeBlurMax, edgeVeilMax, historyMatch, holdStable, modelOps, slideOffset, swipeCloses, swipeTrack } from "./center.ts";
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
});

test("barBand never goes negative", () => {
  assert.equal(barBand(-5), barFadePast);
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
  const fade = barFadePast;
  // nothing at the strip's edge, all of it by the bar's band end, monotone.
  assert.equal(seamWeight(0, fade), 0);
  assert.equal(seamWeight(fade, fade), 1);
  assert.equal(seamWeight(fade * 4, fade), 1);
  assert.equal(seamWeight(5, 0), 1);
  let prev = -1;
  for (let y = 0; y <= fade; y += 0.5) {
    const k = seamWeight(y, fade);
    assert.ok(k >= prev);
    prev = k;
  }
  // the blur radius ramps from 0 too (the shader scales it by k).
  assert.equal(edgeAt(0, 500, 1).radius * seamWeight(0, fade), 0);
  // below the strip the veiled bar draws its top band alone (rightStop); the
  // center adds the rest, so bar + center darken by the larger veil once.
  assert.equal(seamHandoff(0.38, 0), 0.38);
  assert.equal(seamHandoff(0.2, 0.5), 0);
  assert.ok(Math.abs(1 - (1 - 0.5) * (1 - seamHandoff(0.6, 0.5)) - 0.6) < 1e-12);
  // niri stacks overlay surfaces by map order: the bar shown after the
  // center opened sits on top. at the strip's edge either order is what
  // shows just above it (the bar with the center's band over the window),
  // then it moves to the center's blur, monotone, no doubled veil, no jump.
  const veilAt = (y: number, s: number) => edgeMix(edgeAt(500 * (1 - s), 500, 1), edgeAt(barHeight + y, band, 1, barBlurMax, barVeilMax)).veil;
  const barVeil = (y: number) => veilAlpha(barHeight + y, band);
  for (const s of [1, 0.8])
    for (const [window, blurred] of [[1, 0.2], [1, 1], [0.5, 0.5], [0.2, 1], [1, 0.05]] as const)
      for (const centerOnTop of [true, false]) {
        const at = (y: number) => seamComposite(window, blurred, veilAt(y, s), barVeil(y), seamWeight(y, fade), centerOnTop);
        const above = (1 - veilAt(0, s)) * window;
        assert.ok(Math.abs(at(0) - above) < 1e-12, `edge, top ${centerOnTop}`);
        assert.ok(Math.abs(at(fade) - blurred * (1 - veilAt(fade, s))) < 1e-12);
        const dir = Math.sign(at(fade) - at(0));
        for (let y = 0; y < fade; y += 0.25) {
          const step = at(y + 0.25) - at(y);
          assert.ok(step * dir >= -1e-12, `monotone at y=${y}, s ${s}, ${window}/${blurred}, top ${centerOnTop}`);
          // a quarter row moves at most a tenth of the full span (or 0.005).
          assert.ok(Math.abs(step) < Math.max(0.1 * Math.abs(at(0) - at(fade)), 0.005), "row " + y);
        }
      }
  // round 3's case: white window, dark blur, the bar on top used to darken by
  // both right bands (0.38 under the bar's, ~0.62 → 0.3844).
  const doubled = seamComposite(1, 0.2, veilAt(0, 1), barVeil(0), 0, false);
  assert.ok(Math.abs(doubled - (1 - edgeVeilMax)) < 1e-12);
  // the black fallback (no capture): the window under the bar's top band
  // and the center's handoff darkens by the larger veil, the same at every
  // row of the seam, whichever is on top.
  for (let y = 0; y <= fade; y += 1) {
    const v = veilAt(y, 1);
    assert.ok(Math.abs(seamFallback(1, seamHandoff(v, barVeil(y)), barVeil(y)) - (1 - v)) < 1e-12, "fallback row " + y);
  }
  // the layer is premultiplied: never brighter than its alpha.
  const l = seamLayer(0.2, 0.3, 0.1, 0.5);
  assert.ok(l.rgb <= l.alpha);
});
