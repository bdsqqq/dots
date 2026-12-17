/**
 * knob.ts: the glass knob's spring, stretch, flick decision and tick snap,
 * and that FrameLogic.js carries them to qml.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/knob.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { decay, flickVelocity, pressSpring, snapToTicks, springSettled, springStep, stretch, switchDecision, switchSpring, type Spring } from "./knob.ts";

function run(target: number, omega: number, zeta: number, seconds: number, from: Spring = { x: 0, v: 0 }): { end: Spring; peak: number } {
  let s = from;
  let peak = s.x;
  for (let t = 0; t < seconds; t += 1 / 60) {
    s = springStep(s, target, omega, zeta, 1 / 60);
    peak = Math.max(peak, s.x);
  }
  return { end: s, peak };
}

test("the press spring settles near its target within half a second", () => {
  const { end } = run(1, pressSpring.omega, pressSpring.zeta, 0.5);
  assert.ok(Math.abs(end.x - 1) < 0.02, `x ${end.x}`);
});

test("the press spring overshoots by the underdamped amount (ζ .6 ≈ 9.5%)", () => {
  const { peak } = run(1, pressSpring.omega, pressSpring.zeta, 1);
  const expected = Math.exp((-pressSpring.zeta * Math.PI) / Math.sqrt(1 - pressSpring.zeta ** 2));
  assert.ok(Math.abs(peak - 1 - expected) < 0.01, `peak ${peak}, expected ${1 + expected}`);
});

test("the switch spring overshoots less than the press spring", () => {
  assert.ok(run(1, switchSpring.omega, switchSpring.zeta, 1).peak < run(1, pressSpring.omega, pressSpring.zeta, 1).peak);
});

test("a long or negative frame stays stable", () => {
  const s = springStep({ x: 0, v: 0 }, 1, 16, 0.6, 10);
  assert.ok(Number.isFinite(s.x) && Math.abs(s.x) < 2);
  assert.deepEqual(springStep({ x: 0.3, v: 2 }, 1, 16, 0.6, -1), { x: 0.3, v: 2 });
});

test("settled needs both position and velocity small", () => {
  assert.ok(springSettled({ x: 0.999, v: 0.001 }, 1, 0.002));
  assert.ok(!springSettled({ x: 1, v: 0.5 }, 1, 0.002));
  assert.ok(!springSettled({ x: 0.99, v: 0 }, 1, 0.002));
});

test("stretch: 3e-5 per px/s, capped at 4%, y shrinks by .45 of it", () => {
  assert.deepEqual(stretch(0), { x: 1, y: 1 });
  const s = stretch(1000);
  assert.ok(Math.abs(s.x - 1.03) < 1e-9 && Math.abs(s.y - (1 - 0.45 * 0.03)) < 1e-9);
  assert.deepEqual(stretch(-5000), stretch(5000));
  assert.ok(Math.abs(stretch(1e6).x - 1.04) < 1e-9);
  assert.ok(Math.abs(stretch(1e6).y - 0.982) < 1e-9);
});

test("decay falls by e per time constant and stops at zero tau", () => {
  assert.ok(Math.abs(decay(100, 0.08, 0.08) - 100 / Math.E) < 1e-9);
  assert.equal(decay(100, 0.1, 0), 0);
  assert.equal(decay(100, -1, 0.08), 100);
});

test("flick velocity reads only the last window", () => {
  const samples = [
    { t: 0, x: 0 },
    { t: 100, x: 50 },
    { t: 150, x: 51 },
    { t: 180, x: 53 },
  ];
  assert.ok(Math.abs(flickVelocity(samples, 80) - 3 / 80) < 1e-9);
  assert.equal(flickVelocity([], 80), 0);
  assert.equal(flickVelocity([{ t: 5, x: 3 }], 80), 0);
});

test("a flick wins over the side; slow releases go by side of .5", () => {
  assert.equal(switchDecision(0.2, 0.11), true);
  assert.equal(switchDecision(0.8, -0.2), false);
  assert.equal(switchDecision(0.6, 0.05), true);
  assert.equal(switchDecision(0.4, -0.05), false);
  assert.equal(switchDecision(0.5, 0), true);
});

test("release snap: nearest tick or end within the radius, untouched without ticks", () => {
  const ticks = [0.25, 0.5, 0.75];
  assert.equal(snapToTicks(0.26, ticks, 0, 1, 0.03), 0.25);
  assert.equal(snapToTicks(0.3, ticks, 0, 1, 0.03), 0.3);
  assert.equal(snapToTicks(0.98, ticks, 0, 1, 0.03), 1);
  assert.equal(snapToTicks(0.26, [], 0, 1, 0.03), 0.26);
});

test("FrameLogic.js exposes the knob functions to qml", () => {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(renderLogic().replace(".pragma library", "") + "\nthis.out = { springStep, stretch, flickVelocity, switchDecision, snapToTicks, pressSpring, switchSpring, springSettled, decay };", ctx);
  const out = ctx.out as Record<string, (...a: unknown[]) => unknown>;
  assert.equal(JSON.stringify(out.stretch!(0)), JSON.stringify({ x: 1, y: 1 }));
  assert.equal(out.switchDecision!(0.9, 0), true);
});
