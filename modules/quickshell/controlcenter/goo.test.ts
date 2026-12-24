/**
 * goo.ts: the expansion's gooey morph and its queue, and their GridLogic.js bundle.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/goo.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { catcherTap, contentInteractive, gooInputSlack, gooField, gooFrame, gooLean, gooPeek, gooReach, gooShrink, gooStretch, gooStackMin, stackPanel, gooMerge, gooOvershoot, gooSpring, expansionShown, leadWarp, liftOnClosed, liftOnRequest, roundedRectDistance } from "./goo.ts";
import { springSettled, springStep } from "../primitives/knob.ts";
import { renderLogic } from "./build.ts";
import { rect } from "./grid.ts";

// the output pill (2×1, top right) opening to three columns, down and left.
const source = rect(216, 8, 188, 88);
const target = rect(116, 8, 288, 320);

/** the spring from 0 toward 1 (or back), frame by frame at 60Hz. */
function run(from: number, to: number): number[] {
  let s = { x: from, v: 0 };
  const xs: number[] = [];
  for (let i = 0; i < 600; i++) {
    s = springStep(s, to, gooSpring.omega, gooSpring.zeta, 1 / 60);
    xs.push(s.x);
    if (springSettled(s, to, 0.002)) break;
  }
  return xs;
}

test("the spring is the reference's: period .46s, underdamped, settles in under a second", () => {
  assert.ok(Math.abs(gooSpring.omega - (2 * Math.PI) / 0.46) < 1e-9);
  assert.ok(gooSpring.zeta >= 0.6 && gooSpring.zeta <= 0.76);
  const xs = run(0, 1);
  assert.ok(Math.max(...xs) > 1.01, "overshoots");
  assert.ok(xs.length < 60, `settles in ${xs.length} frames`);
});

test("under a finger the card gives, stretched along the pull and smaller; the tile it came from doesn't", () => {
  const middle = (r: { x: number; y: number; width: number; height: number }) => [r.x + r.width / 2, r.y + r.height / 2];
  const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a}, ${b}`);
  for (const [dx, dy] of [[0, -12], [0, 12], [-12, 0], [9, 9], [-gooReach, gooReach]] as const) {
    const f = gooFrame(source, target, 44, 32, 0.8);
    const g = gooLean(f, dx, dy);
    near(middle(g.card)[0]!, middle(f.card)[0]! + dx, "x");
    near(middle(g.card)[1]!, middle(f.card)[1]! + dy, "y");
    const w = g.card.width / f.card.width, h = g.card.height / f.card.height;
    assert.ok(w < 1 && h < 1 && Math.min(w, h) >= (1 - gooShrink) * (1 - gooStretch) - 1e-9, `${w}, ${h}`);
    assert.equal(Math.sign(+(h - w).toFixed(9)) + 0, Math.sign(Math.abs(dy) - Math.abs(dx)) + 0, "longer the way it is pulled");
    assert.deepEqual(g.source, f.source);
    const reach = f.merge / 4;
    assert.ok(g.bounds.y <= Math.min(g.card.y, source.y) - reach + 1e-9);
    assert.ok(g.bounds.y + g.bounds.height >= Math.max(g.card.y + g.card.height, source.y + source.height) + reach - 1e-9);
    // it lands in its slot whatever is left of the drag, without a step.
    assert.deepEqual(gooLean(gooFrame(source, target, 44, 32, 0), dx, dy).card, source);
    let last = gooLean(gooFrame(source, target, 44, 32, 1), dx, dy).card.y;
    for (let m = 1; m >= 0; m -= 0.01) {
      const y = gooLean(gooFrame(source, target, 44, 32, m), dx, dy).card.y;
      assert.ok(Math.abs(y - last) < 8, `at ${m}: ${last} to ${y}`);
      last = y;
    }
  }
  const f = gooFrame(source, target, 44, 32, 1);
  assert.equal(gooLean(f, 0, 0), f, "at rest nothing is changed");
});

test("a stacked card leaves the title of the one below in view, while there's room", () => {
  const panel = rect(24, 16, 372, 760);
  const list = rect(16, 208, 388, 300);
  const p = stackPanel(panel, list, 570);
  assert.equal(p.y, list.y + gooPeek);
  assert.equal(p.y + p.height, 776);
  assert.deepEqual([p.x, p.width], [24, 372]);
  // at the bottom there isn't: it still gets a usable height, or all it needs.
  assert.equal(stackPanel(panel, rect(16, 700, 388, 84), 570).height, gooStackMin);
  assert.equal(stackPanel(panel, rect(16, 700, 388, 84), 200).height, 200);
  assert.ok(stackPanel(rect(24, 16, 372, 200), list, 570).y >= 16, "never past the panel");
});

test("endpoints: the card is the source at 0 and the target at 1, no merge at either", () => {
  const a = gooFrame(source, target, 44, 32, 0);
  assert.deepEqual(a.card, source);
  assert.equal(a.merge, 0);
  assert.equal(a.cardRadius, 44);
  const b = gooFrame(source, target, 44, 32, 1);
  assert.deepEqual(b.card, target);
  assert.equal(b.merge, 0);
  assert.equal(b.cardRadius, 32);
  assert.equal(b.optical, 1);
});

test("mid-flight the two outlines join: k peaks, radii swell toward a blob", () => {
  const ks = [0.1, 0.25, 0.4, 0.6, 0.8, 0.95].map((m) => gooFrame(source, target, 44, 32, m).merge);
  assert.ok(ks.every((k) => k > 0 && k <= gooMerge));
  // k shrinks as m → 1: the neck thins and separates.
  assert.ok(ks[2]! > ks[4]! && ks[4]! > ks[5]!);
  const mid = gooFrame(source, target, 44, 32, 0.5);
  assert.ok(mid.cardRadius > 32 + 10, `swollen ${mid.cardRadius}`);
  assert.ok(mid.cardRadius <= Math.min(mid.card.width, mid.card.height) / 2);
});

test("the width leads the height: a pill stretches out of the tile, then drops open", () => {
  assert.equal(leadWarp(0, 0.45), 0);
  assert.equal(leadWarp(1, 0.45), 1);
  const f = gooFrame(source, target, 44, 32, 0.3);
  const wx = (f.card.width - source.width) / (target.width - source.width);
  const hy = (f.card.height - source.height) / (target.height - source.height);
  assert.ok(wx > hy + 0.1, `w ${wx} vs h ${hy}`);
});

test("the smooth min fills the neck: points outside both shapes are inside the union", () => {
  const f = gooFrame(source, target, 44, 32, 0.35);
  const plain = (x: number, y: number): number => Math.min(roundedRectDistance(x, y, f.source, f.sourceRadius), roundedRectDistance(x, y, f.card, f.cardRadius));
  let webbed = 0;
  for (let y = 0; y < 360; y += 2) for (let x = 100; x < 420; x += 2) if (plain(x, y) > 0 && gooField(x, y, f) < 0) webbed++;
  assert.ok(webbed > 10, `${webbed} px of web`);
  // far from both, the field is the plain distance.
  assert.equal(gooField(0, 700, f), plain(0, 700));
});

test("overshoot: geometry runs a few px past, optics stay clamped", () => {
  for (const m of run(0, 1).concat(run(1, 0))) {
    const f = gooFrame(source, target, 44, 32, m);
    assert.ok(f.optical >= 0 && f.optical <= 1);
    assert.ok(f.card.x >= target.x - gooOvershoot - 1e-9 && f.card.x <= source.x + gooOvershoot + 1e-9, `x ${f.card.x} at ${m}`);
    assert.ok(f.card.y + f.card.height <= target.y + target.height + gooOvershoot + 1e-9);
    assert.ok(f.card.width >= 1 && f.card.height >= 1);
  }
  const past = gooFrame(source, target, 44, 32, 1.2);
  assert.ok(past.card.width > target.width && past.card.width <= target.width + gooOvershoot + 1e-9);
  assert.equal(past.merge, 0);
});

test("bounds hold the field: source, card and the smooth min's reach", () => {
  const f = gooFrame(source, target, 44, 32, 0.4);
  assert.ok(f.bounds.x <= Math.min(source.x, f.card.x));
  assert.ok(f.bounds.y + f.bounds.height >= f.card.y + f.card.height);
});

test("queue: another key waits for the current card to close; the same key reverses", () => {
  // nothing out: lift at once.
  assert.equal(liftOnRequest("", "output"), "output");
  // output open, battery asked: output keeps the card and collapses.
  let lifted = liftOnRequest("output", "battery");
  assert.equal(lifted, "output");
  assert.equal(expansionShown(true, lifted, "battery"), false);
  // closed: battery lifts and opens.
  lifted = liftOnClosed("battery");
  assert.equal(expansionShown(true, lifted, "battery"), true);
  // collapsing, the same key asked again: reverses immediately.
  assert.equal(expansionShown(true, "battery", ""), false);
  assert.equal(expansionShown(true, liftOnRequest("battery", "battery"), "battery"), true);
  // panel closed: never shown.
  assert.equal(expansionShown(false, "battery", "battery"), false);
  // closed with nothing wanted: nothing lifted.
  assert.equal(liftOnClosed(""), "");
});

test("rows take input only once the card has arrived and faded in", () => {
  const open = target;
  assert.equal(contentInteractive(true, open, open, 1), true);
  // within the slack on every edge: arrived.
  const near = { x: open.x + gooInputSlack, y: open.y - gooInputSlack, width: open.width, height: open.height + gooInputSlack };
  assert.equal(contentInteractive(true, near, open, 1), true);
  // the review's repro: mid-open, the card still short of the sixth row.
  const short = { ...open, height: open.height - 28.5 };
  assert.equal(contentInteractive(true, short, open, 1), false);
  // overshooting past the target counts as not arrived either.
  assert.equal(contentInteractive(true, { ...open, width: open.width + 3 }, open, 1), false);
  // arrived but still fading in, or collapsing: inert.
  assert.equal(contentInteractive(true, open, open, 0.98), false);
  assert.equal(contentInteractive(false, open, open, 1), false);
  // along a real open: never interactive before the spring settles within the slack.
  let s = { x: 0, v: 0 };
  let seen = false;
  for (let i = 0; i < 240; i++) {
    s = springStep(s, 1, gooSpring.omega, gooSpring.zeta, 1 / 60);
    const f = gooFrame(source, target, 44, 32, s.x);
    const ok = contentInteractive(true, f.card, target, 1);
    if (ok) {
      seen = true;
      assert.ok(Math.abs(f.card.y + f.card.height - target.y - target.height) <= gooInputSlack, `frame ${i}`);
    }
  }
  assert.ok(seen);
});

test("catcher taps: disclosures route through the request, elsewhere dismisses", () => {
  const out = { key: "output", rect: { x: 0, y: 0, width: 100, height: 50 } };
  const bat = { key: "battery", rect: { x: 0, y: 60, width: 100, height: 50 } };
  const ds = [out, bat];
  const card = { x: 120, y: 0, width: 100, height: 200 };
  // output open, battery's pill tapped: queue battery (output collapses first).
  assert.equal(catcherTap(10, 70, ds, card, "output"), "battery");
  // the open source tapped: collapse.
  assert.equal(catcherTap(10, 10, ds, card, "output"), "");
  // collapsing (wanted ""), the source tapped: reverse.
  assert.equal(catcherTap(10, 10, ds, card, ""), "output");
  // queued battery, output still collapsing, output tapped: it reverses.
  assert.equal(catcherTap(10, 10, ds, card, "battery"), "output");
  // a disclosure under the card is hidden: inert.
  assert.equal(catcherTap(130, 10, [{ key: "battery", rect: card }], card, "output"), null);
  // elsewhere: dismiss while something is wanted, ignore once nothing is.
  assert.equal(catcherTap(500, 500, ds, card, "output"), "");
  assert.equal(catcherTap(500, 500, ds, card, ""), null);
  // no card (unloaded): still routes.
  assert.equal(catcherTap(10, 70, ds, null, ""), "battery");
});

test("the bundle exposes goo.ts to qml and matches it", () => {
  const sandbox: Record<string, unknown> = {};
  const committed = readFileSync(new URL("GridLogic.js", import.meta.url), "utf8");
  assert.equal(committed, renderLogic(), "GridLogic.js is stale: run build.ts");
  vm.runInNewContext(committed.replace(/^\.pragma library$/m, ""), sandbox);
  const bundled = (sandbox.gooFrame as typeof gooFrame)(source, target, 44, 32, 0.4);
  assert.deepEqual(JSON.parse(JSON.stringify(bundled)), JSON.parse(JSON.stringify(gooFrame(source, target, 44, 32, 0.4))));
  assert.equal(typeof sandbox.growRect, "function");
});
