/**
 * the right strip's axis lock, release and dedupe (edge.ts), and that
 * FrameLogic.js carries them to qml.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import type { EdgePull } from "./edge.ts";
import { edgeAxis, edgeCancel, edgeDown, edgeDuplicate, edgeMove, edgeOpens, edgeOwes, edgeUp, edgeVelocity, edgeVertical } from "./edge.ts";
import { noSwipe } from "./fluid.ts";

const travel = 352;
type Step = readonly [x: number, y: number, t: number];
/** a finger through `steps`, the surface resting at `position`. */
function pull(steps: readonly Step[], position = 0): EdgePull {
  const [x, y, t] = steps[0]!;
  let p = edgeDown(noSwipe, x, y, t);
  for (const [mx, my, mt] of steps.slice(1)) p = edgeMove(p, mx, my, mt, position, travel);
  return p;
}
/** a straight move from the edge to (x, dy) over `ms`, 8ms samples, then still for `hold`. */
function line(x: number, dy: number, ms: number, hold = 0): Step[] {
  const out: Step[] = [[-4, 400, 0]];
  for (let t = 8; t <= ms; t += 8) out.push([-4 + ((x + 4) * t) / ms, 400 + (dy * t) / ms, t]);
  if (hold > 0) out.push([x, 400 + dy, ms + hold]);
  return out;
}

test("the axis locks at 12px: toward the centre pulls, along or off the edge doesn't", () => {
  assert.equal(edgeAxis(-11, 0), "wait");
  assert.equal(edgeAxis(-11, 11), "wait");
  assert.equal(edgeAxis(-12, 0), "pull");
  assert.equal(edgeAxis(-12, -12), "pull");
  assert.equal(edgeAxis(-12, 13), "other");
  assert.equal(edgeAxis(0, 12), "other");
  assert.equal(edgeAxis(12, 0), "other");
});

test("a pull puts the surface's edge under the finger from the bezel", () => {
  assert.equal(pull([[-4, 400, 0], [-10, 400, 8]]).swipe.phase, "pressed");
  const p = pull([[-4, 400, 0], [-10, 400, 8], [-16, 401, 16]]);
  assert.equal(p.swipe.phase, "dragging");
  assert.equal(p.at, 16 / travel);
  const far = edgeMove(p, -travel / 2, 430, 24, 0, travel);
  assert.equal(far.at, 0.5);
  assert.equal(edgeMove(far, -88, 430, 32, 0, travel).at, 0.25, "and back");
  const past = edgeMove(far, -travel * 2, 430, 40, 0, travel);
  assert.ok(past.at > 1 && past.at < 1.3, "past open it resists");
});

test("a pull takes a surface that is mid-exit from where it is", () => {
  const p = pull([[-4, 400, 0], [-16, 400, 8]], 0.6);
  assert.ok(Math.abs(p.at - (0.6 + 16 / travel)) < 1e-9);
  // `position` moves under it afterwards; the grab doesn't.
  assert.ok(Math.abs(edgeMove(p, -32, 400, 16, 0.9, travel).at - (0.6 + 32 / travel)) < 1e-9);
});

test("a vertical start stays cancelled however far it then goes", () => {
  const p = pull([[-4, 400, 0], [-6, 420, 8], [-300, 420, 60]]);
  assert.equal(p.swipe.phase, "cancelled");
  assert.equal(p.at, 0);
  assert.equal(edgeOpens(edgeUp(p), 68), false);
});

test("release: half way, a short flick, a reversal, a held finger", () => {
  assert.equal(edgeOpens(pull(line(-200, 0, 800, 200)), 1000), true, "past half and still");
  assert.equal(edgeOpens(pull(line(-150, 0, 800, 200)), 1000), false, "short of half and still");
  assert.equal(edgeOpens(pull(line(-60, 0, 80)), 80), true, "a flick projects past half");
  const out = line(-300, 0, 400);
  const back: Step[] = [];
  for (let i = 1; i <= 10; i++) back.push([-300 + i * 10, 400, 400 + i * 8]);
  const p = pull([...out, ...back]);
  assert.ok(p.at > 0.5 && edgeVelocity(p, 480) < 0);
  assert.equal(edgeOpens(p, 480), false, "past half but thrown back");
  assert.equal(edgeOpens(edgeUp(pull(line(-200, 0, 400))), 400), true, "the up may be reported first");
  assert.equal(edgeOpens(edgeCancel(pull(line(-200, 0, 400))), 400), false);
});

test("a move lisgd calls vertical switches workspace and never opens", () => {
  assert.equal(edgeVertical(0, 300), true);
  assert.equal(edgeVertical(-80, 300), true, "14.9 degrees");
  assert.equal(edgeVertical(-82, 300), false, "15.3");
  // locked as a pull, then dragged far down while flicking left.
  const p = pull([[-4, 100, 0], [-20, 102, 8], [-60, 500, 80], [-100, 700, 100]]);
  assert.equal(p.swipe.phase, "dragging");
  assert.equal(edgeOpens(p, 100), false);
});

test("lisgd's toggle is dropped during a pull and 300ms past it, and only then", () => {
  assert.equal(edgeDuplicate(true, -Infinity, false, 5000), true);
  assert.equal(edgeDuplicate(false, 1000, false, 1000), true);
  assert.equal(edgeDuplicate(false, 1000, false, 1299), true);
  assert.equal(edgeDuplicate(false, 1000, false, 1300), false);
  assert.equal(edgeDuplicate(false, 1000, false, 900), false, "the clock was set back");
  assert.equal(edgeDuplicate(false, -Infinity, true, 5000), false, "no pull yet, or its toggle came");
});

test("a toggle lisgd is sure to send is still dropped when a stalled shell reads it late", () => {
  assert.equal(edgeOwes(pull(line(-200, 0, 400)), 400), true);
  assert.equal(edgeOwes(pull(line(-200, 50, 400)), 400), true, "14 degrees off");
  assert.equal(edgeOwes(pull(line(-200, 60, 400)), 400), false, "17: lisgd sees nothing");
  assert.equal(edgeOwes(pull(line(-200, 0, 1600)), 1600), false, "too slow for lisgd");
  assert.equal(edgeDuplicate(false, 1000, true, 1500), true);
  assert.equal(edgeDuplicate(false, 1000, true, 3000), false);
});

test("a second touch after the first lifted starts over; one landing meanwhile doesn't", () => {
  const first = pull(line(-200, 0, 400));
  assert.equal(edgeDown(first.swipe, -4, 400, 900).swipe.phase, "cancelled");
  assert.equal(edgeDown(edgeUp(first).swipe, -4, 400, 900).swipe.phase, "pressed");
});

test("FrameLogic.js carries it to qml", () => {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(renderLogic().replace(/^\.pragma library$/m, ""), ctx);
  for (const f of ["edgeDown", "edgeMove", "edgeUp", "edgeCancel", "edgeVelocity", "edgeOpens", "edgeOwes", "edgeDuplicate"]) assert.equal(typeof ctx[f], "function", f);
});
