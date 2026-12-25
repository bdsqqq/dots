import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { navCancel, navDown, navMove, navUp, noNav, type NavAction, type Navigation } from "./navigation.ts";

function stroke(zone: Navigation["zone"], dx: number, dy: number, scale = 1): Navigation {
  return navMove(navDown(noNav, zone, 200, 400, 0, scale), 200 + dx, 400 + dy, 40);
}

test("seven bindings: feedback follows the finger; only the first release returns a niri action", () => {
  const bindings: [Navigation["zone"], number, number, Navigation["direction"], NavAction][] = [
    ["left", 0, -60, "up", "focus-window-or-workspace-down"],
    ["left", 0, 60, "down", "focus-window-or-workspace-up"],
    ["right", 0, -60, "up", "focus-window-or-workspace-down"],
    ["right", 0, 60, "down", "focus-window-or-workspace-up"],
    ["bottom", -60, 0, "left", "focus-column-right"],
    ["bottom", 60, 0, "right", "focus-column-left"],
    ["bottom", 0, -60, "up", "toggle-overview"],
  ];
  for (const [zone, dx, dy, direction, action] of bindings) {
    const p = stroke(zone, dx, dy);
    assert.equal(p.direction, direction);
    assert.equal(p.progress, 1);
    assert.ok(!("action" in p));
    const result = navUp(p, true, 80);
    assert.equal(result.action, action);
    assert.equal(result.nav, noNav);
    assert.equal(navUp(navMove(result.nav, 0, 0, 90), true, 100).action, null);
  }
});

test("jitter, short strokes, wrong axes and downward bottom swipes do nothing", () => {
  assert.equal(stroke("bottom", 0, -11).progress, 0);
  assert.equal(stroke("bottom", 0, -20).progress, 0.4);
  for (const p of [stroke("bottom", 0, 0), stroke("bottom", 0, -49), stroke("bottom", 0, 90),
    stroke("left", 60, 0), stroke("right", -60, 0), stroke("left", 0, Infinity), stroke("left", 0, -60, NaN)]) {
    assert.equal(navUp(p, true, 80).action, null);
  }
});

test("50 panel pixels of straight-line displacement, within 15 degrees at release", () => {
  assert.equal(navUp(stroke("bottom", 24.9, 0, 2), true, 80).action, null);
  assert.equal(navUp(stroke("bottom", 25, 0, 2), true, 80).action, "focus-column-left");
  assert.equal(navUp(stroke("left", 10, 39, 1.25), true, 80).action, "focus-window-or-workspace-up");
  assert.equal(navUp(stroke("left", 11, 39, 1.25), true, 80).action, null);
  const p = stroke("bottom", -100, -26);
  assert.equal(p.progress, 1);
  const outside = navMove(p, 100, 373, 55);
  assert.equal(outside.progress, 0);
  assert.equal(navUp(outside, true, 80).action, null);
});

test("an inward start belongs to notifications, including a tie; a turn cannot take it back", () => {
  for (const dx of [-12, -20]) {
    const p = stroke("right", dx, -12);
    assert.equal(navUp(navMove(p, 190, 300, 60), true, 80).action, null);
  }
});

test("a reversal cancels past threshold, across the origin, or after several small steps", () => {
  const p = stroke("bottom", 80, 0);
  assert.equal(navUp(navMove(p, 279, 400, 45), true, 80).action, "focus-column-left", "jitter");
  for (const x of [256, 200, 120]) {
    const back = navMove(p, x, 400, 50);
    assert.equal(back.progress, 0);
    assert.equal(navUp(back, true, 80).action, null);
    assert.equal(navUp(navMove(back, 300, 400, 55), true, 80).action, null);
  }
  let q = stroke("right", 0, -100);
  for (let i = 1; i <= 12; i++) q = navMove(q, 200, 300 + i, 40 + i);
  assert.equal(navUp(q, true, 80).action, null);
});

test("cancel, missing release, and a second finger suppress every lift until all fingers are up", () => {
  const p = stroke("left", 0, 80);
  assert.equal(navUp(p, false, 80).action, null);
  assert.equal(navUp(navMove(navCancel(p), 200, 510, 60), true, 80).action, null);
  const two = navDown(p, "left", 200, 410, 50, 1);
  assert.equal(two.progress, 0);
  const first = navUp(two, true, 60);
  assert.equal(first.action, null);
  assert.equal(first.nav.swipe.fingers, 1);
  const last = navUp(navMove(first.nav, 200, 510, 65), true, 80);
  assert.equal(last.action, null);
  assert.equal(last.nav, noNav);
});

test("timeout includes a stationary hold; valid event times beat delivery delay", () => {
  const p = stroke("bottom", 0, -80);
  assert.equal(navUp(p, true, 1499).action, "toggle-overview");
  assert.equal(navUp(p, true, 1500).action, null);
  assert.equal(navMove(p, 200, 310, 1500).progress, 0);
  assert.equal(navUp(p, true, 90, { pressTimestamp: 100, timestamp: 1600 }).action, null);
  assert.equal(navUp(p, true, 1600, { pressTimestamp: 100, timestamp: 190 }).action, "toggle-overview");
  assert.equal(navUp(p, true, 1600, { pressTimestamp: 0, timestamp: 90 }).action, null);
});

test("FrameLogic.js exposes the same release contract to qml", () => {
  const script = renderLogic().replace(/^\.pragma library$/m, "");
  assert.equal(vm.runInNewContext(`${script}
    const down = navDown(noNav, "bottom", 5, 6, 10, 2);
    const moved = navMove(down, -20, 6, 20);
    navUp(moved, true, 30).action;
  `), "focus-column-right");
});
