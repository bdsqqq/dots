/**
 * the right strip's axis lock, release and which of lisgd's opens it ignores (edge.ts), and that
 * FrameLogic.js carries them to qml.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { dropOpenFrom, dropTravel } from "../launcher/droplet.ts";
import type { EdgePull } from "./edge.ts";
import { edgeAxis, edgeCancel, edgeCommit, edgeDown, edgeDownWithin, edgeFallback, edgeMove, edgeOpenFrom, edgeOpens, edgeQuarter, edgeUp, edgeVelocity, edgeVertical, launcherPreview, launcherSlop, noPull } from "./edge.ts";

const travel = 352;
type Step = readonly [x: number, y: number, t: number];
/** a finger through `steps`, the surface resting at `position`. */
function pull(steps: readonly Step[], position = 0): EdgePull {
  const [x, y, t] = steps[0]!;
  let p = edgeDown(noPull, x, y, t);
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

test("launcher: preview at 3px inward, but only 12px settles a wrong axis or permits a flick", () => {
  assert.equal(edgeAxis(-2.9, 0, launcherSlop), "wait");
  assert.equal(edgeAxis(-3, 3, launcherSlop), "pull");
  assert.equal(edgeAxis(-3, 4, launcherSlop), "wait");
  assert.equal(edgeAxis(-11, 11.5, launcherSlop), "wait");
  assert.equal(edgeAxis(-11, 12, launcherSlop), "other");
  const down = edgeDown(noPull, 0, 640, 0);
  const point = { pressTimestamp: 10000, lastTimestamp: 10025, timestamp: 10030 };
  for (const d of [0, 2, 3, 5.5, 11.9, 12]) {
    const p = edgeMove(down, -d, 640, 25, 0, dropTravel);
    const shown = launcherPreview(p, dropTravel);
    assert.ok(shown.at > d / dropTravel);
    assert.equal(shown.samples, p.samples);
    const up = edgeUp(p, 30, point, dropTravel);
    assert.equal(up.thrown, d < 12 ? 0 : 4);
    assert.equal(edgeOpens(up, 30, dropOpenFrom(false)), d >= 12);
  }
});

test("launcher: a hold adds only visual depth and rejoins the finger before tear-off", () => {
  let p = edgeDown(noPull, 0, 640, 0);
  let last = launcherPreview(p, dropTravel).at;
  assert.ok(last > 0 && last < 0.25);
  for (let d = 1; d <= 120; d++) {
    p = edgeMove(p, -d, 640, 200 + d * 5, 0, dropTravel);
    const at = launcherPreview(p, dropTravel).at;
    assert.ok(at > last && at - last <= 0.010001);
    if (d >= 40) assert.equal(at, p.at);
    last = at;
  }
});

test("launcher: 1:1 to where it tears off, then the material's stretch, and back the same way", () => {
  const down = edgeDown(noPull, 0, 640, 0);
  const at = (d: number, was = down) => edgeMove(was, -d, 640, 200, 0, dropTravel, undefined, undefined, 480);
  for (const d of [12, 25, 50, 75, 99, 100]) assert.ok(Math.abs(at(d).at * dropTravel - d) < 1e-9, `${d}`);
  for (const [d, hang] of [[150, 30.8510], [250, 57.6932], [400, 78.4]] as const)
    assert.ok(Math.abs((at(d).at - 1) * dropTravel - hang) < 0.3, `${d}: ${(at(d).at - 1) * dropTravel}`);
  assert.ok(Math.abs(at(80, at(400)).at - 0.8) < 1e-9, "back");
});

test("a pull puts the surface's edge under the finger from the bezel", () => {
  assert.equal(pull([[-4, 400, 0], [-10, 400, 8]]).swipe.phase, "pressed");
  const p = pull([[-4, 400, 0], [-10, 400, 8], [-16, 401, 16]]);
  assert.equal(p.swipe.phase, "dragging");
  assert.ok(Math.abs(p.at - 16 / travel) < 1e-9);
  const far = edgeMove(p, -travel / 2, 430, 24, 0, travel);
  assert.equal(far.at, 0.5);
  assert.equal(edgeMove(far, -88, 430, 32, 0, travel).at, 0.25, "and back");
  const past = edgeMove(far, -travel * 2, 430, 40, 0, travel);
  assert.ok(past.at > 1 && past.at < 2, "past open it resists");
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
  assert.equal(edgeOpens(edgeUp(p, 68), 68), false);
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
  assert.equal(edgeOpens(edgeUp(pull(line(-200, 0, 400)), 400), 400), true, "the up may be reported first");
  assert.equal(edgeOpens(edgeCancel(pull(line(-200, 0, 400))), 400), false);
});

test("right edge: a real hold suppresses a late 16px move without projecting from event times", () => {
  const at = (last: number) => pull([[-2, 400, 0], [-87, 400, 250], [-103, 400, last]]);
  const opens = (p: EdgePull) => edgeOpens(p, 556, edgeOpenFrom(travel));
  const point = { pressTimestamp: 10000, lastTimestamp: 10300, timestamp: 10550 };
  const late = at(477);
  assert.equal(opens(edgeUp(at(476), 556)), false);
  assert.equal(opens(edgeUp(late, 556)), true);
  assert.equal(edgeUp(late, 556, point).thrown, 0);
  assert.equal(edgeUp(late, 556, { ...point, timestamp: 10380 }).thrown, 0);
  for (const other of [null, { ...point, timestamp: 10379 }, { ...point, pressTimestamp: 0 }, { ...point, lastTimestamp: 9999 }]) {
    assert.equal(edgeUp(late, 556, other).thrown, edgeVelocity(late, 556));
  }
  const fast = { pressTimestamp: 10000, lastTimestamp: 10050, timestamp: 10060 };
  assert.equal(edgeUp(at(476), 556, fast).thrown, 0, "no revival on the right");
  assert.equal(opens(edgeUp(edgeCancel(late), 556, fast)), false);
});

test("a short pull uses the event interval even when dispatch drops the press sample", () => {
  const p = pull([[-4, 400, 0], [-34, 400, 20], [-64, 400, 150]]);
  assert.notEqual(p.samples[0]?.t, p.swipe.t);
  const point = { pressTimestamp: 10000, lastTimestamp: 10050, timestamp: 10060 };
  const up = edgeUp(p, 280, point, travel);
  assert.ok(Math.abs(edgeVelocity(up, 5000) - 1000 / travel) < 1e-9);
  assert.equal(edgeOpens(up, 280), true);
  assert.equal(edgeOpens(edgeUp(edgeCancel(p), 280, point, travel), 280), false);
  for (const bad of [null, { ...point, timestamp: 10049 }, { ...point, lastTimestamp: 0 }, { ...point, timestamp: 10081 }]) {
    assert.equal(edgeUp(p, 280, bad, travel).thrown, 0);
  }
});

test("a late lift keeps the on-time flick window for a longer pull", () => {
  for (const [px, ms] of [[60, 85], [60, 120], [70, 150]] as const) {
    const p = pull(Array.from({ length: 6 }, (_, i) => [-4 - (px * i) / 5, 400, ((ms - 5) * i) / 5]));
    const point = { pressTimestamp: 10000, lastTimestamp: 10000 + ms - 5, timestamp: 10000 + ms };
    const late = edgeUp(p, ms + 100, point, travel);
    assert.equal(late.thrown, edgeVelocity(p, ms));
    assert.equal(edgeOpens(late, ms + 100), true);
    assert.equal(edgeOpens(edgeUp(edgeCancel(p), ms + 100, point, travel), ms + 100), false);
  }
});

test("launcher: the same touch throws the same way across delayed and coalesced Qt frames", () => {
  // tst_shell's delayed_launcher_lift on llvmpipe and software: dispatch ms
  // and scene y. the batched run skipped the first 20px move on one frame.
  function replay(moves: [t: number, y: number, speed: number, x?: number, sideSpeed?: number][], lift: number, last: number, up: number) {
    let p = edgeDown(noPull, -4, 640, 0);
    for (const [t, y, speed, x = 640, sideSpeed] of moves) p = edgeMove(p, -y, x, t, 0, dropTravel, speed, sideSpeed);
    const point = { pressTimestamp: 10000, lastTimestamp: 10000 + last, timestamp: 10000 + up };
    return edgeUp(p, lift, point, dropTravel);
  }
  const opens = (p: EdgePull) => edgeOpens(p, 1000, dropOpenFrom(false));
  const flick = replay([[134, 24, 400], [1692, 44, 400], [1735, 64, 400]], 1843, 105, 120);
  const slow = replay([[28, 44, 70], [155, 64, 70]], 173, 600, 610);
  assert.equal(opens(flick), true);
  assert.equal(opens(slow), false);
  assert.equal(flick.thrown, 3.25, "400px/s for 65ms, still for 15ms");
  assert.ok(Math.abs(edgeVelocity(slow, 1000) - 0.6125) < 1e-9, "70px/s for 70ms, still for 10ms");
  assert.equal(replay([[46, 24, 400], [83, 44, 400], [120, 64, 400]], 230, 105, 120).thrown, flick.thrown);
  assert.equal(replay([[11, 44, 70], [39, 64, 70]], 146, 600, 610).thrown, slow.thrown);
  // same long press, but the last move was a flick, a reversal or a hold.
  assert.equal(opens(replay([[28, 44, 36], [155, 64, 875]], 173, 600, 610)), true);
  assert.equal(opens(replay([[28, 84, 70], [155, 64, -875]], 173, 600, 610)), false);
  assert.equal(replay([[28, 44, 36], [155, 64, 875]], 173, 600, 680).thrown, 0);

  // Qt skipped y=62: y=63 has the final pixel's speed, not the 39px's.
  assert.equal(opens(replay([[20, 24, 70], [140, 63, 87.5]], 260, 600, 610)), false);
  assert.equal(opens(replay([[200, 24, 70], [600, 63, 87.5]], 610, 600, 610)), false, "merged move, prompt lift");
  assert.equal(opens(replay([[140, 63, 87.5]], 260, 600, 610)), false);
  // 1px in 8ms at the end must neither launch a resting pull nor undo a flick.
  for (const delay of [0, 120]) {
    assert.equal(opens(replay([[400, 62, 70], [592, 62, 0], [600, 63, 87.5]], 610 + delay, 600, 610)), false);
    assert.equal(opens(replay([[35, 24, 400], [70, 44, 400], [97, 64, 519], [105, 63, -87.5]], 120 + delay, 105, 120)), true);
    assert.equal(opens(replay([[35, 24, 400], [70, 44, 400], [105, 64, 400], [113, 64, 0, 641, 87.5]], 120 + delay, 113, 120)), true);
  }
});

test("a delayed lift cannot turn batched, sparse or stationary moves into a flick", () => {
  const point = { pressTimestamp: 10000, lastTimestamp: 10600, timestamp: 10610 };
  for (const p of [
    pull([[-4, 400, 0], [-34, 400, 5], [-64, 400, 10]]),
    pull([[-4, 400, 0], [-34, 400, 600], [-64, 400, 600]]),
    pull([[-4, 400, 0], [-63, 400, 599], [-64, 400, 600]]),
    pull([...line(-64, 0, 400), [-64, 400, 600]]),
    pull(line(-64, 0, 600)),
  ]) {
    assert.equal(edgeOpens(edgeUp(p, 710, point, travel), 710), false);
  }
});

test("a hold lasting the flick window still stops a pull delivered all at once", () => {
  const p = pull([[-4, 400, 0], [-64, 400, 10]]);
  const point = { pressTimestamp: 10000, lastTimestamp: 10050, timestamp: 10130 };
  assert.ok(edgeOpens(edgeUp(p, 15), 15));
  assert.equal(edgeUp(p, 15, point, travel).thrown, 0);
  assert.equal(edgeUp(p, 15, { ...point, timestamp: 10129 }, travel).thrown, edgeVelocity(p, 15));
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

test("lisgd's open is ignored while the finger that pulled is down and 300ms past its lift", () => {
  assert.equal(edgeFallback(true, -Infinity, false, 5000), "ignored");
  assert.equal(edgeFallback(true, -Infinity, true, 5000), "ignored");
  assert.equal(edgeFallback(false, 1000, false, 1000), "ignored");
  assert.equal(edgeFallback(false, 1000, false, 1035), "ignored", "opened, then closed by hand or given to the launcher before the report");
  assert.equal(edgeFallback(false, 1000, false, 1299), "ignored");
  assert.equal(edgeFallback(false, 1000, false, 1300), "open");
  assert.equal(edgeFallback(false, 1000, false, 1630), "open", "a genuine swipe after a pull lisgd was silent about");
  assert.equal(edgeFallback(false, 1000, false, 900), "open", "the clock was set back");
  assert.equal(edgeFallback(false, -Infinity, false, 5000), "open", "no pull yet");
});

test("an open for a center already wanted asks for nothing, so it can't restart the settling", () => {
  assert.equal(edgeFallback(false, -Infinity, true, 5000), "already");
  assert.equal(edgeFallback(false, 1000, true, 1300), "already");
});

test("an open center follows only what lands where lisgd sees an edge", () => {
  const swipe = (x: number) => edgeMove(edgeDownWithin(noPull, x, 400, 0, 33), x - 60, 400, 80, 1, travel).swipe;
  assert.equal(swipe(-4).phase, "dragging");
  assert.equal(swipe(-33).phase, "dragging");
  assert.equal(swipe(-34).phase, "cancelled");
  assert.equal(swipe(-34).fingers, 1, "its lift still counts");
});

test("a pull keeps the velocity it was let go at", () => {
  const held = pull(line(-100, 0, 100));
  assert.equal(held.thrown, null);
  const up = edgeUp(held, 100);
  assert.ok(edgeVelocity(held, 100) > 1);
  assert.equal(edgeVelocity(up, 100), edgeVelocity(held, 100));
  assert.equal(edgeVelocity(up, 5000), edgeVelocity(up, 100), "a capture that lands late changes nothing");
  assert.equal(edgeVelocity(edgeUp(held, 1000), 1000), 0, "held still");
  assert.equal(edgeDown(up, -4, 400, 900).thrown, null);
});

test("a second touch after the first lifted starts over; one landing meanwhile doesn't", () => {
  const first = pull(line(-200, 0, 400));
  assert.equal(edgeDown(edgeUp(first, 400), -4, 400, 900).swipe.phase, "pressed");
  const second = edgeDown(first, -4, 600, 408);
  assert.equal(second.swipe.phase, "cancelled");
  assert.equal(second.at, first.at, "where the pull was");
  assert.equal(edgeOpens(second, 408), false);
  const left = edgeMove(edgeUp(second, 410), -300, 600, 450, 0, travel);
  assert.equal(left.swipe.phase, "cancelled", "the finger that is left doesn't take over");
  assert.equal(edgeDown(edgeUp(left, 460), -4, 400, 900).swipe.phase, "pressed");
});

test("a long surface opens from the same px as a short one, never past half way", () => {
  assert.equal(edgeCommit, 120);
  assert.equal(edgeOpenFrom(700) * 700, edgeCommit);
  for (const depth of [101, 119, 120]) {
    assert.equal(edgeOpens(pull(line(-depth, 0, 800, 200)), 1000, edgeOpenFrom(travel)), depth >= 120);
  }
  assert.equal(edgeOpenFrom(32), 0.5);
  assert.equal(edgeOpenFrom(0), 0.5, "not laid out yet");
  const p = pull(line(-100, 0, 800, 200));
  assert.equal(edgeOpens(p, 1000), false);
  assert.equal(edgeOpens(p, 1000, 0.25), true);
});

test("the top's zones are its outer quarters", () => {
  assert.equal(edgeQuarter(1280), 320);
  assert.equal(edgeQuarter(1366), 342);
});

test("FrameLogic.js carries it to qml", () => {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(renderLogic().replace(/^\.pragma library$/m, ""), ctx);
  for (const f of ["edgeDown", "edgeMove", "edgeUp", "edgeCancel", "edgeVelocity", "edgeOpens", "edgeOpenFrom", "edgeQuarter", "edgeFallback"]) assert.equal(typeof ctx[f], "function", f);
});
