/**
 * surface ownership (surfaces.ts): every arrival order DESIGN.md slice A names.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/surfaces.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cutRects, exitHolds, expiryDue, expiryLeft, pauseExpiry, resumeExpiry, startExpiry, fitsLeft, inflate, lingerStep, noticeMapped, stackReserve, initialSurfaces, intersects, noticeMode, osdAction, osdRect, plan, requestOwner, settle, settleAction, settleWatchdog, stackMaxHeight,
  type Occupancy, type Owner, type Surfaces,
} from "./surfaces.ts";

const empty: Occupancy = { noticesMapped: false, osdMapped: false };
const notices: Occupancy = { noticesMapped: true, osdMapped: false };
const osd: Occupancy = { noticesMapped: false, osdMapped: true };

function open(s: Surfaces, which: "launcher" | "controls" | "center", occ = empty): Surfaces { return requestOwner(s, which, true, occ); }
function close(s: Surfaces, which: "launcher" | "controls" | "center", occ = empty): Surfaces { return requestOwner(s, which, false, occ); }
function at(owner: Owner, slot: Surfaces["slot"]): Surfaces { return { wanted: owner, granted: owner, slot, moving: false, settling: false }; }

test("controls with nothing on screen map at once; notices then float left", () => {
  assert.deepEqual(open(initialSurfaces, "controls"), at("controls", "left"));
  assert.equal(noticeMode(open(initialSurfaces, "controls"), true), "left");
});

test("controls over a hanging stack: notices leave first, controls capture after the settle", () => {
  const s = open(initialSurfaces, "controls", notices);
  assert.equal(s.granted, "none", "controls hold off: the stack is still on the right");
  assert.ok(s.settling && s.moving);
  assert.equal(s.slot, "right");
  assert.deepEqual(settle(s), at("controls", "left"));
});

test("closing controls brings notices back to the right after they leave the left", () => {
  const s = close(at("controls", "left"), "controls", notices);
  assert.ok(s.settling && s.moving);
  assert.equal(s.granted, "none");
  assert.deepEqual(settle(s), at("none", "right"));
});

test("closing controls with no notices still waits for its window, then restores the right slot", () => {
  const s = close(at("controls", "left"), "controls");
  assert.ok(s.settling);
  assert.equal(osdAction(s), "defer");
  assert.deepEqual(settle(s), at("none", "right"));
});

test("launcher and controls: latest open wins, the old owner unmaps before the new one captures", () => {
  const a = open(at("controls", "left"), "launcher", notices);
  assert.equal(a.granted, "none");
  assert.equal(a.wanted, "launcher");
  assert.deepEqual(settle(a), at("launcher", "parked"));
  const b = open(at("launcher", "parked"), "controls");
  assert.equal(b.granted, "none", "the launcher's window is still up");
  assert.deepEqual(settle(b), at("controls", "left"));
});

test("closing the owner that already lost changes nothing", () => {
  const s = at("launcher", "parked");
  assert.equal(close(s, "controls"), s);
});

test("rapid toggles while settling grant only the latest request", () => {
  let s = open(initialSurfaces, "controls", notices);
  s = open(s, "launcher", empty);
  s = close(s, "launcher", empty);
  s = open(s, "controls", empty);
  assert.ok(s.settling);
  assert.deepEqual(settle(s), at("controls", "left"));
});

test("launcher parks notices; release resumes them on the right", () => {
  const s = open(initialSurfaces, "launcher", notices);
  assert.ok(s.settling && s.moving);
  const held = settle(s);
  assert.equal(noticeMode(held, true), "parked");
  const back = close(held, "launcher");
  assert.equal(back.granted, "none");
  assert.ok(back.settling, "the launcher leaves before notices capture");
  assert.deepEqual(settle(back), at("none", "right"));
});

test("a notice arriving while parked stays parked; arriving under controls maps left", () => {
  assert.equal(noticeMode(at("launcher", "parked"), true), "parked");
  assert.equal(noticeMode(at("controls", "left"), true), "left");
});

test("narrow outputs park notices instead of overlapping the controls", () => {
  assert.equal(noticeMode(at("controls", "left"), false), "parked");
  assert.equal(noticeMode(at("none", "right"), false), "right");
});

test("osd: shows alone, dropped under an owner, deferred while surfaces settle", () => {
  assert.equal(osdAction(initialSurfaces), "show");
  assert.equal(osdAction(at("controls", "left")), "drop");
  assert.equal(osdAction(at("launcher", "parked")), "drop");
  assert.equal(osdAction(open(at("controls", "left"), "launcher")), "drop");
  assert.equal(osdAction(close(at("controls", "left"), "controls", notices)), "defer");
});

test("launcher opening over a visible osd settles first, and the osd is not replayed", () => {
  const s = open(initialSurfaces, "launcher", osd);
  assert.equal(s.granted, "none");
  assert.ok(s.settling);
  assert.equal(osdAction(s), "drop");
  const done = settle(s);
  assert.equal(done.granted, "launcher");
  assert.equal(osdAction(close(done, "launcher")), "defer");
});

test("settle is a no-op when nothing is moving", () => {
  assert.equal(settle(initialSurfaces), initialSurfaces);
  const s = at("controls", "left");
  assert.equal(plan(s, "controls", notices), s);
});

test("osd sits bottom centre, its shadow 24 above the edge", () => {
  const r = osdRect({ width: 1280, height: 800 }, { width: 300, height: 80 }, 18);
  assert.deepEqual(r, { x: 490, y: 800 - 24 - 18 - 80, width: 300, height: 80 });
  const reserved = inflate(r, 18);
  assert.equal(reserved.y + reserved.height, 800 - 24);
});

test("notices coexist with the osd only while disjoint", () => {
  const r = inflate(osdRect({ width: 1280, height: 800 }, { width: 300, height: 80 }, 18), 18);
  // right-hand stack at x 942..1280 doesn't share columns with the pill at 472..808.
  assert.equal(stackMaxHeight(942, 32, 338, 760, r), 728);
  assert.ok(!intersects({ x: 942, y: 32, width: 338, height: 728 }, r));
  // a column over the pill stops 8 above its shadow.
  assert.equal(stackMaxHeight(500, 32, 338, 760, r), r.y - 8 - 32);
  assert.ok(!intersects({ x: 500, y: 32, width: 338, height: r.y - 8 - 32 }, r));
  assert.equal(stackMaxHeight(0, 900, 10, 760, null), 0);
});

test("left slot fit: 16 from the edge and from the panel", () => {
  assert.ok(fitsLeft(1280, 452, 320));
  assert.ok(fitsLeft(352 + 452, 452, 320));
  assert.ok(!fitsLeft(351 + 452, 452, 320));
  assert.ok(!fitsLeft(600, 600, 320));
});

test("touching rects are disjoint", () => {
  assert.ok(!intersects({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }));
  assert.ok(intersects({ x: 0, y: 0, width: 10, height: 10 }, { x: 9, y: 9, width: 10, height: 10 }));
});

test("an arrival during the linger, parked, then closed by its sender leaves nothing mapped", () => {
  // the last row leaves: the window lingers for its exit.
  let l = lingerStep(false, "empty", false);
  assert.deepEqual(l, { lingering: true, timer: "start" });
  // a new notice arrives mid-linger: the linger ends with the timer.
  l = lingerStep(l.lingering, "arrive", false);
  assert.deepEqual(l, { lingering: false, timer: "stop" });
  // the launcher opens: parked.
  l = lingerStep(l.lingering, "park", true);
  assert.equal(noticeMapped(1, l.lingering, true), false);
  // the sender closes it while parked: nothing to play out.
  l = lingerStep(l.lingering, "empty", true);
  assert.equal(l.lingering, false);
  // the launcher closes: release must not remap an empty window.
  assert.equal(noticeMapped(0, l.lingering, false), false);
});

test("parking mid-linger ends it; the elapsed timer ends it too", () => {
  assert.equal(lingerStep(true, "park", true).lingering, false);
  assert.equal(lingerStep(true, "elapsed", false).lingering, false);
  assert.equal(noticeMapped(0, true, false), true, "an exit still playing keeps the window");
});

test("a stack mapped over the osd keeps that reservation after the osd leaves", () => {
  const pill = { x: 0, y: 600, width: 300, height: 100 };
  assert.equal(stackReserve(null, pill), pill);
  assert.equal(stackReserve(pill, null), pill);
  assert.equal(stackReserve(null, null), null);
  // the stack stops above the stale pill, as it did while it showed.
  assert.equal(stackMaxHeight(16, 48, 320, 760, stackReserve(null, pill)), 600 - 8 - 48);
});

test("parking pauses expiry; handoffs never extend a notice", () => {
  // 5s notice, runs 2s, parks; resumes with 3s left.
  let left = expiryLeft(5000, 1000, 3000);
  assert.equal(left, 3000);
  // ten park/resume handoffs of 100ms each: 1000ms spent, not reset.
  let now = 10_000;
  for (let i = 0; i < 10; i++) { left = expiryLeft(left, now, now + 100); now += 5000; }
  assert.equal(left, 2000);
  assert.equal(expiryLeft(100, 0, 500), 0);
  assert.equal(expiryLeft(100, 500, 0), 100, "a clock running backwards spends nothing");
});

test("expiry belongs to the notice, not its row view (review S3)", () => {
  // a 480ms notice: its view scrolled away at 200ms and back at 900ms never
  // touches the clock, so it is due at 480 regardless.
  const c = startExpiry(480, 0);
  assert.equal(expiryDue(c, 200), 280);
  assert.equal(expiryDue(c, 480), 0);
  // parking still pauses and resumes with what was left.
  const parked = pauseExpiry(c, 100);
  assert.equal(expiryDue(parked, 5000), null);
  assert.deepEqual(pauseExpiry(parked, 9000), parked);
  const resumed = resumeExpiry(parked, 5000);
  assert.equal(expiryDue(resumed, 5000), 380);
  assert.equal(expiryDue(resumed, 5380), 0);
  assert.deepEqual(resumeExpiry(resumed, 6000), resumed, "resuming a running clock keeps it");
});

test("the notification center owns the right: popups park while it is open", () => {
  assert.deepEqual(open(initialSurfaces, "center"), at("center", "parked"));
  assert.equal(noticeMode(at("center", "parked"), true), "parked");
  // a hanging stack leaves before the center captures over its spot.
  const s = open(initialSurfaces, "center", notices);
  assert.equal(s.granted, "none");
  assert.ok(s.settling && s.moving);
  assert.deepEqual(settle(s), at("center", "parked"));
  // closing it brings popups back to the right.
  const c = close(at("center", "parked"), "center");
  assert.ok(c.settling);
  assert.deepEqual(settle(c), at("none", "right"));
});

test("center vs launcher and controls: latest open wins, the old owner unmaps first", () => {
  const a = open(at("center", "parked"), "controls");
  assert.equal(a.granted, "none", "the center leaves before the controls capture");
  assert.deepEqual(settle(a), at("controls", "left"));
  const b = open(at("controls", "left"), "center", notices);
  assert.equal(b.granted, "none");
  assert.deepEqual(settle(b), at("center", "parked"));
  const c = open(at("launcher", "parked"), "center");
  assert.equal(c.granted, "none");
  assert.deepEqual(settle(c), at("center", "parked"));
  // closing the center while the launcher is the latest request changes nothing.
  const d = open(at("center", "parked"), "launcher");
  assert.deepEqual(close(d, "center"), d);
  // an osd change is dropped while the center is wanted.
  assert.equal(osdAction(at("center", "parked")), "drop");
});

test("final S2: a settle grants once no closing center is mapped, waits on one, and forces past the watchdog", () => {
  assert.equal(settleAction(false, 0), "grant");
  assert.equal(settleAction(true, 200), "wait");
  assert.equal(settleAction(true, settleWatchdog - 1), "wait");
  // the exiting center's screen left before its unmapped(): the watchdog still lets the next owner in.
  assert.equal(settleAction(true, settleWatchdog), "force");
  assert.ok(settleWatchdog >= 450 + 200, "longer than the center's exit plus a settle tick");
});

test("a closing center asked for again turns around while still mapped", () => {
  const exiting: Occupancy = { noticesMapped: false, osdMapped: false, sliding: "center" };
  const closing = close(open(initialSurfaces, "center"), "center", exiting);
  assert.equal(closing.granted, "none");
  assert.ok(closing.settling);
  const back = open(closing, "center", exiting);
  assert.deepEqual(back, { wanted: "center", granted: "center", slot: "parked", moving: false, settling: false });
  assert.equal(settle(back), back, "a late settle tick changes nothing");
  // unmapped already: a fresh map waits for the settle, so its capture is clean.
  assert.equal(open(closing, "center").granted, "none");
});

test("closing controls asked for again turn around too, once their notices are off the screen", () => {
  const exiting: Occupancy = { noticesMapped: false, osdMapped: false, sliding: "controls" };
  const closing = close(open(initialSurfaces, "controls"), "controls", { ...exiting, noticesMapped: true });
  assert.equal(closing.granted, "none");
  assert.deepEqual(open(closing, "controls", exiting), at("controls", "left"));
  assert.equal(open(closing, "controls", { ...exiting, noticesMapped: true }).granted, "none", "a stack still there would be in the way");
  for (const other of ["launcher", "center"] as const) {
    const waiting = open(closing, other, exiting);
    assert.equal(waiting.granted, "none", `${other} waits for the exit`);
    assert.equal(settle(waiting).granted, other);
  }
  // the exit on screen is the center's: its capture is no use to the controls.
  assert.equal(open(closing, "controls", { ...exiting, sliding: "center" }).granted, "none");
});

test("a closing center still holds every other owner off the screen", () => {
  const exiting: Occupancy = { noticesMapped: false, osdMapped: false, sliding: "center" };
  for (const other of ["launcher", "controls"] as const) {
    const waiting = open(open(initialSurfaces, "center"), other, exiting);
    assert.equal(waiting.granted, "none", `${other} waits for the exit`);
    assert.ok(waiting.settling);
    assert.equal(settle(waiting).granted, other);
    const back = open(waiting, "center", exiting);
    assert.equal(back.granted, "center", "latest open wins, and the other never mapped");
    assert.equal(open(back, other, exiting).granted, "none");
    // the other is up: the center waits for it to leave.
    assert.equal(open(settle(waiting), "center").granted, "none");
  }
});

test("cutRects: what a hole covers goes, the rest stays, once", () => {
  const r = { x: 10, y: 10, width: 40, height: 30 };
  const has = (list: readonly { x: number; y: number; width: number; height: number }[], x: number, y: number) =>
    list.filter((a) => x >= a.x && y >= a.y && x < a.x + a.width && y < a.y + a.height).length;
  const holes = [
    { x: 20, y: 15, width: 10, height: 10 },
    { x: 0, y: 0, width: 15, height: 15 },
    { x: 45, y: 35, width: 20, height: 20 },
    { x: 100, y: 0, width: 5, height: 5 },
    { x: 25, y: 20, width: 100, height: 3 },
  ];
  for (let n = 0; n <= holes.length; n++) {
    const cut = cutRects([r], holes.slice(0, n));
    assert.ok(cut.every((a) => a.width > 0 && a.height > 0));
    for (let x = 0; x < 60; x++) for (let y = 0; y < 50; y++) {
      const want = has([r], x, y) === 1 && has(holes.slice(0, n), x, y) === 0 ? 1 : 0;
      assert.equal(has(cut, x, y), want, `${n} holes at ${x},${y}`);
    }
  }
  assert.deepEqual(cutRects([r], [r]), []);
  assert.deepEqual(cutRects([r], []), [r]);
});

test("only the launcher's exit holds nobody up, and only while captures leave glass out", () => {
  for (const hidden of [true, false]) {
    assert.equal(exitHolds("none", hidden), false);
    for (const owner of ["controls", "center"] as const) assert.equal(exitHolds(owner, hidden), true, owner);
  }
  assert.equal(exitHolds("launcher", true), false);
  assert.equal(exitHolds("launcher", false), true);
});
