/**
 * fluid.ts: Apple's spring parameters, projection, rubber-banding, the snap
 * and the press scale, and that FrameLogic.js carries them to qml.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/fluid.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { flick, maxResponse, minResponse, noSwipe, pressScale, project, resist, rubberband, sharedStep, snapTarget, spring, springRests, swipeCancel, swipeDown, swipeDrag, swipeShown, swipeUp, trackSample, unresist, type Tuning } from "./fluid.ts";
import { springSettled, springStep, type Sample, type Spring } from "./knob.ts";

// Tokens.qml's three, plus GlassMotion's.
const tunings: Record<string, Tuning> = {
  surface: spring(0.35, 0),
  release: spring(0.4, 0.15),
  press: spring(0.25, 0.3),
  materialize: { omega: 22, zeta: 1 },
};

/** steps at 60fps until settled, as Fluid.qml does; returns the seconds and extremes. */
function settle(from: Spring, target: number, k: Tuning): { t: number; min: number; max: number } {
  let s = from;
  let min = s.x;
  let max = s.x;
  for (let i = 1; i <= 600; i++) {
    s = springStep(s, target, k.omega, k.zeta, 1 / 60);
    min = Math.min(min, s.x);
    max = Math.max(max, s.x);
    if (springSettled(s, target, 0.002)) return { t: i / 60, min, max };
  }
  return { t: Infinity, min, max };
}

test("spring() matches SwiftUI's Spring(duration:bounce:)", () => {
  // stiffness = ω², damping = 2ζω, printed by Spring(duration: 0.5, bounce: 0.2).
  const k = spring(0.5, 0.2);
  assert.ok(Math.abs(k.omega ** 2 - 157.91367) < 1e-4);
  assert.ok(Math.abs(2 * k.zeta * k.omega - 20.106193) < 1e-5);
  assert.equal(spring(0.35).zeta, 1);
});

test("every tuning settles from anywhere, either way, within 2s", () => {
  for (const [name, k] of Object.entries(tunings))
    for (const x of [-0.3, 0, 0.4, 1, 1.3])
      for (const v of [-20, -3, 0, 3, 20])
        for (const target of [0, 1]) assert.ok(settle({ x, v }, target, k).t < 2, `${name} from ${x} at ${v} to ${target}`);
});

test("any response settles, and a diverged spring stops", () => {
  for (const response of [0, 0.001, 0.02, minResponse, 0.1])
    for (const bounce of [0, 0.3, 0.6]) assert.ok(settle({ x: 0, v: 0 }, 1, spring(response, bounce)).t < 2, `${response}, ${bounce}`);
  for (const s of [{ x: NaN, v: 0 }, { x: 1, v: NaN }, { x: Infinity, v: 0 }, { x: 1, v: -Infinity }]) assert.ok(springSettled(s, 1, 0.002), `${s.x}, ${s.v}`);
  // tuned past the substeps by hand (GlassMotion takes a raw omega): it still ends.
  assert.ok(settle({ x: 0, v: 0 }, 1, { omega: 2000, zeta: 1 }).t < Infinity);
});

test("bounce 0 never overshoots from rest; the press does, a little", () => {
  assert.ok(settle({ x: 0, v: 0 }, 1, tunings.surface!).max <= 1);
  const back = settle({ x: 1, v: 0 }, 0, tunings.press!);
  assert.ok(back.min < -0.01 && back.min > -0.1, `${back.min}`);
});

test("a retarget mid-flight keeps position and velocity", () => {
  const k = tunings.surface!;
  let s: Spring = { x: 0, v: 0 };
  for (let i = 0; i < 6; i++) s = springStep(s, 1, k.omega, k.zeta, 1 / 60);
  assert.ok(s.v > 1);
  const next = springStep(s, 0, k.omega, k.zeta, 1 / 240);
  assert.ok(next.v > 0, "still travelling open just after the reversal");
  assert.ok(next.x > s.x);
  assert.ok(settle(s, 0, k).t < 2);
});

test("projection is 803's formula", () => {
  assert.ok(Math.abs(project(1000) - 499) < 1e-9);
  assert.equal(project(0), 0);
  assert.equal(project(-1000), -project(1000));
  assert.ok(project(1000, 0.99) < project(1000));
});

test("the rubber band is monotone, softer than the finger and bounded", () => {
  let last = 0;
  for (let over = 1; over < 5000; over += 7) {
    const y = rubberband(over, 300);
    assert.ok(y > last && y < over && y < 300, `${over}`);
    last = y;
  }
  assert.equal(rubberband(0, 300), 0);
  assert.equal(rubberband(-5, 300), 0);
  assert.equal(rubberband(5, 0), 0);
  assert.equal(resist(0.4, 0, 1, 1), 0.4);
  assert.ok(resist(1.5, 0, 1, 1) > 1 && resist(1.5, 0, 1, 1) < 1.5);
  assert.ok(Math.abs(resist(-0.5, 0, 1, 1) + (resist(1.5, 0, 1, 1) - 1)) < 1e-12, "same both ends");
  assert.equal(resist(-3, -Infinity, 1, 1), -3);
});

test("unresist undoes resist", () => {
  for (const x of [-2, -0.1, 0, 0.5, 1, 1.05, 1.4, 3]) assert.ok(Math.abs(unresist(resist(x, 0, 1, 0.3), 0, 1, 0.3) - x) < 1e-9, `${x}`);
  assert.ok(isFinite(unresist(5, 0, 1, 0.3)), "past what a finger can reach");
});

test("a release goes where it was headed, not where it is", () => {
  assert.equal(snapTarget(0.6, 0), 1);
  assert.equal(snapTarget(0.4, 0), 0);
  assert.equal(snapTarget(0.9, -2), 0, "a flick shuts from under a third out");
  assert.equal(snapTarget(0.3, 2), 1, "reversed on the way out, it reopens");
  assert.equal(snapTarget(0.98, -0.2), 1, "a tap's jitter doesn't shut it");
  assert.equal(snapTarget(0.6, 0, 2 / 3), 0, "from its own threshold");
});

test("the release velocity: moving is fast, moving then holding is slow", () => {
  let s: Sample[] = [];
  for (let t = 0; t <= 200; t += 10) s = trackSample(s, { t, x: 1 - t / 500 });
  assert.ok(Math.abs(flick(s, 200) + 2) < 1e-9);
  assert.ok(s.length <= 10, "old samples are dropped");
  assert.equal(flick(s, 400), 0);
  assert.equal(flick([], 0), 0);
  // one touch update, 92px of 352 in 30ms, counted from the press.
  assert.ok(flick(trackSample([{ t: 0, x: 1 }], { t: 30, x: 1 - 92 / 352 }), 30) < -8);
});

test("a tuning that can't come to rest is never built, and is caught if hand-written (S11)", () => {
  for (const r of [Infinity, -Infinity, NaN, 0, -1, 1e300]) {
    const k = spring(r, 0);
    assert.ok(springRests(k), `response ${r}`);
    assert.ok(k.omega >= (2 * Math.PI) / maxResponse && k.omega <= (2 * Math.PI) / minResponse, `response ${r}`);
  }
  for (const b of [NaN, Infinity, -5, 5]) assert.ok(springRests(spring(0.4, b)), `bounce ${b}`);
  for (const omega of [0, -1, NaN, Infinity]) assert.equal(springRests({ omega, zeta: 1 }), false);
  assert.equal(springRests({ omega: 10, zeta: 0 }), false);
});

test("a recognised drag starts where the surface is, then stays 1:1 (S12)", () => {
  for (const dir of [1, -1]) {
    const s = swipeDrag(swipeDown(noSwipe, 500, 0), 500 + 11 * dir, 1, 10);
    assert.equal(s.phase, "dragging");
    assert.equal(swipeShown(s, 500 + 11 * dir), dir, "11px in, past a 10px threshold: 1px");
    assert.equal(swipeShown(s, 500 + 60 * dir) - swipeShown(s, 500 + 11 * dir), 49 * dir);
    assert.equal(swipeShown(s, 500), -10 * dir, "1:1 back past the press too");
  }
  const fast = swipeDrag(swipeDown(noSwipe, 500, 0), 592, 1, 10);
  assert.equal(swipeShown(fast, 592), 82, "only the threshold is absorbed");
  assert.equal(swipeShown(swipeDrag(swipeDown(noSwipe, 500, 0), 504, 1, 10), 504), 0, "recognised early, it absorbs what there was");
});

test("a second finger cancels until every finger is up (S8, S9)", () => {
  let s = swipeDown(swipeDown(noSwipe, 500, 0), 600, 5);
  assert.equal(s.phase, "cancelled");
  s = swipeUp(s);
  assert.equal(swipeDrag(s, 470, 1, 10).phase, "cancelled", "the finger that is left can't drag");
  s = swipeDown(s, 700, 9);
  assert.equal(s.phase, "cancelled", "nor one that joins it");
  s = swipeUp(swipeUp(s));
  assert.equal(s.fingers, 0);
  assert.equal(s.phase, "cancelled", "a tap reported after the last up is still refused");
  s = swipeDown(s, 300, 20);
  assert.deepEqual([s.phase, s.x, s.t], ["pressed", 300, 20]);
  assert.equal(swipeDown(swipeDrag(s, 320, 1, 10), 0, 30).phase, "cancelled", "mid-drag too");
  assert.equal(swipeUp(swipeDrag(s, 320, 1, 10)).phase, "dragging", "a release reported after the up still commits");
  assert.equal(swipeUp(noSwipe).fingers, 0);
  assert.equal(swipeDrag(swipeUp(s), 320, 1, 10).phase, "pressed", "a move delivered after the touch ended starts no drag");
  assert.equal(swipeDrag(swipeCancel(s), 320, 1, 10).phase, "cancelled");
});

test("fingers are down until the last of them lifts, whichever that is (S15)", () => {
  let s = swipeDown(swipeDown(noSwipe, 10, 0), 90, 1);
  s = swipeUp(s);
  assert.equal(s.fingers, 1, "the first of two lifted: one still drags");
  s = swipeUp(swipeDown(s, 40, 2));
  assert.equal(s.fingers, 1, "another came and went");
  assert.equal(swipeUp(s).fingers, 0);
});

test("the press swells small controls, barely moves wide ones, and flips by sign", () => {
  assert.equal(pressScale(64, 64, 4), 1.06);
  assert.equal(pressScale(64, 64, -4), 0.94);
  const row = pressScale(320, 32, 4);
  assert.equal(row, 1.025);
  assert.ok((320 * (row - 1)) / 2 <= 4);
  assert.equal(pressScale(0, 0, 4), 1);
});

test("FrameLogic.js carries it to qml", () => {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(renderLogic().replace(/^\.pragma library$/m, ""), ctx);
  for (const f of ["spring", "project", "rubberband", "resist", "snapTarget", "flick", "trackSample", "pressScale", "dragPosition", "springRests", "swipeDown", "swipeUp", "swipeCancel", "swipeDrag", "swipeShown"]) assert.equal(typeof ctx[f], "function", f);
});

test("FrameLogic.js avoids what Qt 6.12's QML engine lacks", () => {
  const js = renderLogic();
  for (const m of [".flat(", ".flatMap(", ".findLast(", ".at(", "catch {", "{ ..."]) assert.ok(!js.includes(m), `FrameLogic.js uses ${m}`);
});

test("fingers that move pull by their mean, one that trembles holds", () => {
  assert.deepEqual(sharedStep([]), { u: 0, v: 0 });
  assert.deepEqual(sharedStep([{ u: 10, v: 0 }, { u: 0, v: 0 }]), { u: 10, v: 0 });
  assert.deepEqual(sharedStep([{ u: 10, v: 4 }, { u: 6, v: 0 }]), { u: 8, v: 2 });
  assert.deepEqual(sharedStep([{ u: 10, v: 0 }, { u: -0.4, v: 0.4 }]), { u: 10, v: 0 });
});
