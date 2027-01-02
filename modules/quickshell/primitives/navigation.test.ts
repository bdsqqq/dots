import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { dropField, dropTall } from "../launcher/droplet.ts";
import { beadDepth, beadShape, beadTravel, navCancel, navCorner, navDown, navMove, navStart, navUp, noNav, type NavAction, type Navigation } from "./navigation.ts";

test("overlapping corners resolve by bezel distance, never by input source or sample count", () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    const reach = 50 / scale;
    const start = (x: number, y: number) => navStart(x, y, 1280, 800, scale);
    for (let x = 0; x <= 1280; x++) {
      assert.equal(start(x, 0), "top");
      assert.equal(start(x, 800), "bottom");
    }
    for (let y = 1; y < 800; y++) {
      assert.equal(start(0, y), "left");
      assert.equal(start(1280, y), "right");
    }
    assert.equal(start(reach, 100), "left");
    assert.equal(start(100, reach), "top");
    assert.equal(start(reach + 0.01, reach + 0.01), null);
    assert.equal(start(1280 - reach - 0.01, 800 - reach - 0.01), null);
    assert.equal(start(1280 - 4, 800 - 5), "right");
    assert.equal(start(1280 - 5, 800 - 5), "bottom");
  }
});

test("in a bottom overlap only an unclaimed horizontal direction borrows the bottom", () => {
  for (const zone of ["left", "right"] as const) {
    const down = navDown(noNav, zone, 200, 400, 0, 1);
    assert.equal(navCorner(down, zone, 1280, 203, 400), "bottom");
    assert.equal(navCorner(down, zone, 1280, 197, 400), zone === "left" ? "bottom" : "right");
    assert.equal(navCorner(down, zone, 1280, 203, 403), zone);
    const pivot = navMove(down, 200, 388, 10);
    assert.equal(navCorner(pivot, zone, 1280, 211, 388), zone);
    assert.equal(navCorner(pivot, zone, 1280, 212, 388), "bottom");
  }
});

test("a bottom contact gets back a borrowed side before the panel can take a tie", () => {
  const borrowed = navMove(navDown(noNav, "right", 1250, 780, 0, 1.25), 1249, 784, 30);
  assert.equal(borrowed.direction, "down");
  for (const dy of [12, 13, 14]) {
    assert.equal(navCorner(borrowed, "bottom", 1280, 1236, 780 + dy), "bottom");
    assert.equal(navCorner(borrowed, "right", 1280, 1236, 780 + dy), "right");
  }
  assert.equal(navCorner(borrowed, "bottom", 1280, 1236, 795), "right");
});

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
    assert.equal(result.inward, false);
    assert.equal(result.nav, noNav);
    assert.equal(navUp(navMove(result.nav, 0, 0, 90), true, 100).action, null);
  }
});

test("three logical pixels preview a destination without locking the first noisy sample", () => {
  for (const zone of ["bottom", "left", "right"] as const) {
    assert.equal(stroke(zone, -1, 2).direction, null);
    const hint = stroke(zone, -1, -3, 2);
    assert.equal(hint.direction, "up");
    assert.equal(hint.leg, null);
    assert.equal(hint.progress, Math.hypot(1, 3) * 2 / 50);
    assert.equal(navUp(hint, true, 80).action, null);
    const next = navMove(hint, zone === "bottom" ? 250 : 200, zone === "bottom" ? 400 : 450, 60);
    assert.equal(next.turned, false);
    assert.equal(navUp(next, true, 80).action, zone === "bottom" ? "focus-column-left" : "focus-window-or-workspace-up");
  }
  assert.equal(stroke("right", -3, 2).direction, null);
  assert.equal(stroke("bottom", -3, -3).direction, null);
});

test("jitter, short strokes, wrong axes and downward bottom swipes do nothing", () => {
  assert.equal(stroke("bottom", 0, -11).progress, 11 / 50);
  assert.equal(stroke("bottom", 0, -20).progress, 0.4);
  for (const p of [stroke("bottom", 0, 0), stroke("bottom", 0, -49), stroke("bottom", 0, 90),
    stroke("left", 60, 0), stroke("right", -60, 0), stroke("left", 0, Infinity), stroke("left", 0, -60, NaN)]) {
    assert.equal(navUp(p, true, 80).action, null);
  }
});

test("50 panel pixels of straight-line displacement with room for diagonal drift but not a tie", () => {
  assert.equal(navUp(stroke("bottom", 24.9, 0, 2), true, 80).action, null);
  assert.equal(navUp(stroke("bottom", 25, 0, 2), true, 80).action, "focus-column-left");
  assert.equal(navUp(stroke("left", 10, 39, 1.25), true, 80).action, "focus-window-or-workspace-up");
  assert.equal(navUp(stroke("left", 20, 39, 1.25), true, 80).action, "focus-window-or-workspace-up");
  assert.equal(navUp(stroke("right", -32, 54), true, 80).action, "focus-window-or-workspace-up");
  const p = stroke("bottom", -100, -60);
  assert.equal(p.progress, 1);
  const outside = navMove(p, 100, 331, 55);
  assert.equal(outside.progress, 0);
  assert.equal(navUp(outside, true, 80).action, null);
});

test("a messy start can resolve on either axis; only the clear run earns distance", () => {
  for (const [zone, dx, dy, runX, runY, action] of [
    ["bottom", 18, -18, 30, -60, "toggle-overview"],
    ["bottom", 0, 14, -60, -30, "focus-column-right"],
    ["left", 15, 4, 30, 60, "focus-window-or-workspace-up"],
    ["right", -16, -19, -30, -60, "focus-window-or-workspace-down"],
  ] as const) {
    const start = stroke(zone, dx, dy);
    assert.equal(start.direction, null);
    for (const steps of [1, 6, 30]) {
      let p = start;
      for (let i = 1; i <= steps; i++) {
        p = navMove(p, 200 + dx + runX * i / steps, 400 + dy + runY * i / steps, 40 + i);
        if (i / steps <= 0.6) assert.equal(navUp(p, true, 90).action, null);
      }
      assert.equal(navUp(p, true, 90).action, action, `${zone}, ${steps} steps`);
    }
  }
  for (const zone of ["left", "right", "bottom"] as const) {
    const tie = stroke(zone, -90, -100);
    assert.equal(navUp(navMove(tie, 110, 280, 50), true, 80).action, null);
  }
});

test("a finger that went where nothing is may still turn; only the turn earns distance", () => {
  for (const steps of [1, 2, 20, 300]) {
    let p = navDown(noNav, "left", 200, 400, 0, 1);
    for (let i = 1; i <= steps; i++) p = navMove(p, 200 + 300 * i / steps, 400, i);
    assert.equal(p.direction, "right");
    assert.equal(p.progress, 0);
    assert.deepEqual(navUp(p, true, 340), { nav: noNav, action: null, inward: false });
    const short = navMove(p, 500, 449, 345);
    assert.equal(navUp(short, true, 360).action, null, `${steps} steps`);
    assert.equal(navUp(navMove(short, 500, 450, 350), true, 360).action, "focus-window-or-workspace-up", `${steps} steps`);
  }
});

test("right-edge jitter before an inward pull never previews a workspace", () => {
  const jitter = stroke("right", -2, -3);
  assert.equal(jitter.direction, null);
  const panel = navMove(jitter, 188, 394, 60);
  assert.equal(panel.progress, 0);
  assert.equal(navUp(navMove(panel, 0, 360, 80), true, 90).inward, true);
});

test("an early workspace lock gives way to a sustained slanted center pull", () => {
  for (const angle of [20, 25, 30]) for (const steps of [1, 4, 12, 30, 220]) {
    const radians = angle * Math.PI / 180;
    let p = stroke("right", -8, -12, 2);
    for (let i = 1; i <= steps; i++) {
      const d = 220 * i / steps;
      p = navMove(p, 192 - d * Math.cos(radians), 388 - d * Math.sin(radians), 40 + i);
    }
    assert.equal(p.progress, 0);
    assert.deepEqual(navUp(p, true, 300), { nav: noNav, action: null, inward: true }, `${angle}°, ${steps} steps`);
  }
});

test("a panel pull permits EdgePull release, never a navigation action or blob progress", () => {
  for (const dx of [-12, -300]) {
    const p = stroke("right", dx, -12);
    assert.equal(p.direction, "left");
    assert.equal(p.inward, true);
    assert.equal(p.progress, 0);
    const result = navUp(p, true, 55);
    assert.deepEqual(result, { nav: noNav, action: null, inward: true });
    assert.equal(navUp(result.nav, true, 60).inward, false);
    assert.equal(navUp(p, false, 60).inward, false);
    assert.equal(navUp(navCancel(p), true, 60).inward, false);
    const second = navDown(p, "bottom", 10, 100, 50, 1);
    assert.equal(navUp(second, true, 60).inward, false);
  }
});

test("a right-edge diagonal that caught the panel can straighten into a workspace swipe", () => {
  const panel = stroke("right", -16, 12);
  assert.equal(panel.inward, true);
  for (const steps of [1, 4, 20]) {
    let p = panel;
    for (let i = 1; i <= steps; i++) p = navMove(p, 184 - 24 * i / steps, 412 + 60 * i / steps, 40 + i);
    assert.deepEqual(p.anchor, panel.pivot);
    assert.equal(p.inward, false);
    assert.equal(navUp(p, true, 80).action, "focus-window-or-workspace-up");
  }
});

test("a turn to where nothing is gives the action up, and may turn on", () => {
  const across = stroke("bottom", 100, -20);
  const out = navMove(across, 300, 400, 50);
  assert.equal(out.swipe.phase, "dragging");
  assert.equal(navUp(out, true, 80).action, null);
  assert.equal(navUp(navMove(out, 300, 300, 60), true, 80).action, "toggle-overview");
});

test("neither a notification hold nor the vertical leg after it has a deadline", () => {
  const start = navDown(noNav, "right", 600, 300, 0, 2);
  const held = navMove(start, 598, 300, 1700);
  let p = navMove(held, 300, 300, 2000);
  assert.equal(navUp(p, true, 2400).inward, true);
  for (const [i, y] of [301, 299, 304, 308, 311].entries()) {
    p = navMove(p, 300, y, 6000 + 50 * i, true);
    assert.equal(p.inward, true);
  }
  p = navMove(p, 300, 312, 7000, true);
  assert.equal(p.direction, "down");
  assert.equal(p.inward, false);
  assert.deepEqual(p.anchor, { x: 300, y: 300, t: 2000 });
  assert.equal(p.progress, 24 / 50);
  const short = navMove(p, 300, 317, 7100);
  assert.deepEqual(navUp(short, true, 7110), { nav: noNav, action: null, inward: false }, "34 panel px");
  const ready = navMove(short, 300, 325, 7200);
  const result = navUp(ready, true, 12000);
  assert.equal(result.action, "focus-window-or-workspace-up");
  assert.equal(result.inward, false);
});

test("turning inward begins at the elbow; a short lift hook cannot fling open the center", () => {
  const down = navDown(noNav, "right", 500, 300, 0, 2);
  const up = navMove(down, 500, 100, 200);
  for (const distance of [12, 17, 24, 25]) {
    const hook = navMove(up, 500 - distance, 100, 215);
    assert.equal(hook.inward, true);
    assert.deepEqual(hook.anchor, { x: 500, y: 100, t: 200 });
    const result = navUp(hook, true, 216);
    assert.equal(result.action, null);
    assert.equal(result.inward, distance === 25);
  }
  const far = navMove(up, 250, 100, 500);
  const vertical = navMove(far, 250, 35, 600, true);
  assert.equal(navUp(vertical, true, 700).action, "focus-window-or-workspace-down");
  const again = navMove(vertical, 230, 35, 800);
  assert.equal(again.anchor.x, 250);
  assert.equal(navUp(again, true, 1000).inward, false, "no previous depth");
});

test("bottom turns in both orders: no distance carried into overview or either column", () => {
  for (const sign of [-1, 1]) {
    const x = 200 + sign * 180;
    const column = stroke("bottom", sign * 180, 0);
    const overview = navMove(column, x, 350, 80);
    assert.equal(overview.direction, "up");
    assert.equal(navUp(overview, true, 100).action, "toggle-overview");
    const lifted = stroke("bottom", 0, -250);
    const short = navMove(lifted, 200 + sign * 20, 150, 90);
    assert.equal(short.progress, 0.4);
    assert.equal(navUp(short, true, 100).action, null);
    const next = navMove(short, 200 + sign * 50, 150, 110);
    assert.equal(navUp(next, true, 120).action, sign < 0 ? "focus-column-right" : "focus-column-left");
  }
});

test("EdgePull owns retreat; only an armed panel tolerates a short diagonal drift", () => {
  const down = navDown(noNav, "right", 500, 300, 0, 1);
  const panel = navMove(down, 200, 300, 200);
  for (const [dx, dy] of [[12, 0], [10, 13], [-13, 24], [14, -20]] as const) {
    const drift = navMove(panel, 200 + dx, 300 + dy, 500, true);
    assert.equal(drift.inward, true);
    assert.equal(navUp(drift, true, 650).inward, true);
  }
  const short = navMove(down, 460, 300, 40);
  const ambiguous = navMove(short, 447, 320, 55);
  assert.equal(ambiguous.leg, "left");
  assert.equal(ambiguous.direction, null);
  assert.equal(navUp(ambiguous, true, 60).inward, false);
  const tie = navMove(down, 488, 312, 40);
  assert.equal(navUp(navMove(tie, 488, 313, 60), true, 65).inward, false);
});

test("easing back and pulling again measures drift from the retreat", () => {
  const start = navDown(noNav, "right", 500, 300, 0, 1);
  const deep = navMove(start, 200, 300, 200);
  const retreat = navMove(deep, 300, 315, 300, true);
  for (const steps of [1, 5, 25, 75]) {
    let p = retreat;
    for (let i = 1; i <= steps; i++) p = navMove(p, 300 - 75 * i / steps, 315 + 15 * i / steps, 300 + 150 * i / steps, true);
    assert.deepEqual(navUp(p, true, 600), { nav: noNav, action: null, inward: true });
  }
});

test("an armed panel's diagonal tolerance is shared across moves, not renewed per sample", () => {
  const down = navDown(noNav, "right", 500, 300, 0, 1);
  const deep = navMove(down, 200, 300, 200);
  for (const steps of [1, 10, 50]) {
    let p = navMove(deep, 200, 300, 500, true);
    for (let i = 1; i <= steps; i++) p = navMove(p, 200 - 60 * i / steps, 300 + 150 * i / steps, 500 + 200 * i / steps, true);
    assert.equal(p.direction, null, `${steps} leaning steps`);
    assert.deepEqual(navUp(p, true, 900), { nav: noNav, action: null, inward: false });
  }
});

test("continuing inward after a wobble keeps depth from before it", () => {
  const start = navDown(noNav, "right", 500, 300, 0, 1);
  const first = navMove(start, 360, 300, 150);
  for (const steps of [0, 1, 5]) {
    let p = first;
    for (let i = 1; i <= steps; i++) p = navMove(p, 360 - 10 * i / steps, 300 + 14 * i / steps, 150 + 20 * i / steps);
    p = navMove(p, 210, 314, 320);
    assert.deepEqual(p.anchor, start.anchor);
    assert.equal(p.along, 290);
    assert.equal(navUp(p, true, 520).inward, true);
  }
});

test("an inward run at 22 degrees recovers the panel after an unarmed wobble", () => {
  const start = navDown(noNav, "right", 500, 300, 0, 1);
  const first = navMove(start, 400, 340, 100);
  const wobble = navMove(first, 390, 354, 120);
  assert.equal(wobble.inward, false);
  for (const steps of [1, 7, 28, 140]) {
    let p = wobble;
    for (let i = 1; i <= steps; i++) p = navMove(p, 390 - 140 * i / steps, 354 + 56 * i / steps, 120 + 200 * i / steps);
    assert.equal(p.anchor, start.anchor);
    assert.equal(navUp(p, true, 520).inward, true, `${steps} steps`);
  }
});

test("a 29 degree pull settles as it advances, leaving room for drift at the end", () => {
  const start = navDown(noNav, "right", 500, 300, 0, 1);
  for (const steps of [1, 13, 25, 50, 83, 250]) {
    let p = start;
    for (let i = 1; i <= steps; i++) p = navMove(p, 500 - 250 * i / steps, 300 + 140 * i / steps, 300 * i / steps, p.along >= 160);
    const drift = navMove(p, 255, 453, 350, true);
    assert.equal(navUp(drift, true, 500).inward, true, `${steps} steps`);
  }
});

test("single-pixel sideways steps cannot renew the allowance during a long downward lean", () => {
  const start = navDown(noNav, "right", 500, 300, 0, 1);
  const panel = navMove(start, 200, 300, 200);
  for (const steps of [1, 5, 19, 95]) {
    let p = panel;
    for (let i = 1; i <= steps; i++) {
      const x = 200 - Math.round(80 * i / steps);
      const y = 300 + Math.round(95 * i / steps);
      p = navMove(p, x + 1, y, 200 + 2 * i - 1, true);
      p = navMove(p, x, y, 200 + 2 * i, true);
    }
    assert.deepEqual(navUp(p, true, 500), { nav: noNav, action: null, inward: false }, `${steps} steps`);
  }
});

test("an ambiguous sideways step doesn't split a continuous upward swipe", () => {
  for (const zone of ["bottom", "right"] as const) {
    const start = navDown(noNav, zone, 500, 300, 0, 1);
    const first = navMove(start, 500, 255, 60);
    for (const steps of [0, 1, 5]) {
      let p = first;
      for (let i = 1; i <= steps; i++) p = navMove(p, 500 + 13 * i / steps, 255 - 10 * i / steps, 60 + 20 * i / steps);
      p = navMove(p, 513, 200, 140);
      assert.deepEqual(p.anchor, start.anchor);
      assert.equal(navUp(p, true, 200).action, zone === "bottom" ? "toggle-overview" : "focus-window-or-workspace-down");
    }
  }
});

test("a diagonal corner sample and a dense path both resolve to the final straight run", () => {
  const down = navDown(noNav, "right", 500, 100, 0, 1);
  for (const steps of [1, 20]) {
    let p = down;
    for (let i = 1; i <= steps; i++) p = navMove(p, 500 - 100 * i / steps, 100 + 120 * i / steps, 100 * i / steps);
    assert.equal(navUp(p, true, 110).action, null);
    for (let i = 1; i <= steps; i++) p = navMove(p, 400, 220 + 180 * i / steps, 100 + 200 * i / steps);
    assert.equal(p.direction, "down");
    assert.equal(navUp(p, true, 310).action, "focus-window-or-workspace-up");
  }
});

test("going back gives up what going on earned, as the launcher's drop: forward again it acts", () => {
  const p = stroke("bottom", 80, 0);
  assert.equal(p.full, true);
  for (const [x, action] of [[279, "focus-column-left"], [238, "focus-column-left"], [237, null], [210, null]] as const) {
    const back = navMove(p, x, 400, 50);
    assert.equal(back.swipe.phase, "dragging");
    assert.equal(back.progress, Math.min((x - 200) / 50, 1));
    assert.equal(navUp(back, true, 80).action, action, `${x}`);
    // it came from as far again: a torn one is taken back sooner than it tears.
    assert.equal(navMove(back, 249, 400, 55).full, action !== null);
    assert.equal(navUp(navMove(back, 250, 400, 60), true, 80).action, "focus-column-left");
  }
  // past where it set out it is the other way's, in one sample or many.
  for (const steps of [1, 4, 160]) {
    let q = p;
    for (let i = 1; i <= steps; i++) q = navMove(q, 280 - 129 * i / steps, 400, 40 + i);
    assert.equal(navUp(q, true, 300).action, null, `${steps} steps`);
    q = navMove(q, 149, 400, 210);
    assert.equal(navUp(q, true, 300).action, "focus-column-right", `${steps} steps`);
  }
});

test("wherever one finger goes, it keeps the contact and never gets two actions", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const zone of ["left", "right", "bottom"] as const) for (let run = 0; run < 300; run++) {
    let x = 640, y = 400, t = 0;
    let p = navDown(noNav, zone, x, y, t, 1.5, 800);
    for (let i = 0; i < 40; i++) {
      const step = random() < 0.3 ? 80 : 6;
      p = navMove(p, x += (random() - 0.5) * step, y += (random() - 0.5) * step, t += random() < 0.1 ? 5000 : 8);
      assert.notEqual(p.swipe.phase, "cancelled");
      if (p.full) assert.ok(p.direction && !p.inward);
      const up = navUp(p, true, t + 200);
      assert.ok(!(up.action && up.inward));
      assert.equal(up.nav, noNav);
      assert.equal(navUp(up.nav, true, t + 210).action, null);
    }
  }
});

test("a pull up acts from 54px deep or thrown, and always while its glyph is lit", () => {
  const deep = (px: number, t: number, from = navDown(noNav, "bottom", 300, 796, 0, 1.5, 800)) => navMove(from, 300, 800 - px, t);
  assert.equal(deep(53, 400).progress, 1);
  assert.equal(deep(53, 400).full, false);
  assert.equal(navUp(deep(53, 400), true, 900).action, null);
  assert.equal(deep(54, 400).full, true);
  assert.equal(navUp(deep(54, 400), true, 900).action, "toggle-overview");
  assert.equal(navUp(deep(40, 50), true, 55).action, "toggle-overview", "thrown");
  assert.equal(navUp(deep(40, 50), true, 1055, { lastTimestamp: 50, timestamp: 55 }).action, "toggle-overview", "thrown, told late");
  assert.equal(navUp(deep(40, 50), true, 900).action, null, "rested");
  const lit = deep(60, 410, deep(100, 400, deep(100, 300)));
  assert.equal(lit.full, true);
  assert.equal(navUp(lit, true, 412).action, "toggle-overview", "lit, however it moves");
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

test("a held finger has all the time it wants, and acts when it lifts", () => {
  for (const [dx, dy, action] of [[0, -80, "toggle-overview"], [80, 0, "focus-column-left"]] as const) {
    const p = stroke("bottom", dx, dy);
    assert.equal(navUp(p, true, 60_000).action, action);
    assert.equal(navUp(navMove(p, 200 + dx, 400 + dy, 5000), true, 5010, { lastTimestamp: 100, timestamp: 5110 }).action, action);
  }
});

test("a bead never runs ahead of the finger, always gives more, and can be caught anywhere", () => {
  let was = 0;
  for (let d = 1; d <= 800; d++) {
    const depth = beadDepth(d);
    assert.ok(depth > was && depth <= d, `${d}`);
    assert.ok(Math.abs(beadTravel(depth) - d) < 1e-6, `caught at ${d}`);
    was = depth;
  }
  assert.equal(beadDepth(-5), 0);
});

test("a bead has hardly a neck and never leaves the bezel, and its glyph is inside it", () => {
  // how wide it is, `y` px in.
  const half = (y: number, s: Parameters<typeof dropField>[2]) => {
    let lo = 0, hi = 400;
    while (hi - lo > 0.01) { const x = (lo + hi) / 2; if (dropField(x, y, s) < 0) lo = x; else hi = x; }
    return lo;
  };
  for (const seat of [0, 0.5, 1]) {
    let tip = -1;
    for (const d of [0, 2, 5, 10, 20, 35, 50, 70, 100, 150, 250, 400, 800, 5000]) {
      const b = beadShape(beadDepth(d), seat);
      const s = dropTall(b.tip, 0), mark = Math.max(b.tip / 2, s.y);
      assert.ok(b.tip > tip, `${d}: ${b.tip} after ${tip}`);
      tip = b.tip;
      let was = Infinity;
      for (let y = 0; y < b.tip - 1; y++) {
        const w = half(y, s);
        assert.ok(w > 0, `${d}: apart at ${y}`);
        // the drop's waist, past any output's width.
        assert.ok(d > 1280 || w <= was + 0.1, `${d}: a neck at ${y}, ${was} then ${w}`);
        was = w;
      }
      if (seat === 1) for (const [x, y] of [[12, -12], [12, 12]] as const) assert.ok(dropField(x, mark + y, s) < 0, `${d}: the glyph sticks out`);
    }
  }
});

test("FrameLogic.js exposes the same release contract to qml", () => {
  const script = renderLogic().replace(/^\.pragma library$/m, "");
  assert.equal(vm.runInNewContext(`${script}
    const down = navDown(noNav, "bottom", 5, 6, 10, 2);
    const moved = navMove(down, -20, 6, 20);
    navUp(moved, true, 30).action;
  `), "focus-column-right");
});
