import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buttonsSwap, noticeColumn, onSide, osdBounds, osdClear, osdHit, osdHome, osdNoticeRoom, osdOutline, osdPlace, osdSamples, osdSize, osdSlider } from "./osd.ts";
import type { Buttons, OsdPlace } from "./osd.ts";
import { inflate, intersects, stackMaxHeight, stackTop } from "./surfaces.ts";
import { glassTile } from "./glass.ts";
import { transforms } from "../verticals/displays.ts";

const tokens = readFileSync(new URL("../design/Tokens.qml", import.meta.url), "utf8");
const at = Number(/volumeButtons: \(\{ edge: "top", at: ([\d.]+), up: "right" \}\)/.exec(tokens)![1]);
const buttons: Buttons = { edge: "top", at, up: "right" };
const land = { width: 1280, height: 800 };
const port = { width: 800, height: 1280 };
const outOf = (t: string) => (/90|270/.test(t) ? port : land);
const place = (t: string, bar = 0, taken: Parameters<typeof osdPlace>[4] = [], b = buttons) => osdPlace(outOf(t), t, b, bar, taken, 18, 24);
const inside = (r: { x: number; y: number; width: number; height: number }, o: { width: number; height: number }) =>
  r.x >= 0 && r.y >= 0 && r.x + r.width <= o.width && r.y + r.height <= o.height;

test("the provider tile covers the entire spring, including moves during a showing", () => {
  for (const [name, value] of Object.entries({ bevelMax: 14, bevelShare: 0.16, bevelDepth: 3, refraction: 2, ior: 1.5, glareRadius: 3 })) {
    assert.equal(Number(new RegExp(name + ": ([0-9.]+)").exec(tokens)![1]), value, name);
  }
  // At least .75 / sqrt(2) gradient: one of the rounded rectangle's
  // outward components is >= 1/sqrt(2), and the .75 step back can't go
  // farther out. The opposite side is >= 12px away at rest, beyond the
  // 11px stencil; the bevel then grows at .16 times the shorter side.
  // Max Fresnel offset plus the coverage and linear filtering fringes.
  const fresnel = 16 / (0.75 / Math.SQRT2 / 1.5) * 1.6 + 14 * 0.35;
  assert.ok(fresnel + 1 + 1 / 1.5 < 80);
  // Snell: before x=.1 the profile is low. After it the decreasing
  // slope is bounded by the derivative at .098 (two-sided stencil).
  const a = 1 - 0.098;
  const slope = 3 * a ** 3 / (1 - a ** 4) ** 0.75;
  const tilt = Math.atan(slope);
  const reach = 14 * 3 * 2 * Math.max((1 - 0.9 ** 4) ** 0.25 * Math.sqrt(1.5 ** 2 - 1),
    Math.tan(tilt - Math.asin(Math.sin(tilt) / 1.5)));
  assert.ok(reach + 1 + 1 / 1.5 < 80);
  for (const t of transforms) {
    const out = outOf(t);
    const home = glassTile(out, osdSamples(out, place(t), 0)!, 1.5);
    assert.equal(home.width * home.height, 512 * 256);
    for (const bar of [0, 32]) for (let step = 0; step <= 64; step++) {
      const blocks = step % 2 ? [noticeColumn(out.width - 328, bar + 8, 320)] : [];
      const p = place(t, bar, blocks, { ...buttons, at: step / 64 });
      assert.equal(osdSamples(out, p, -0.01), null);
      for (let i = 0; i <= 144; i++) {
        const open = i / 100;
        const r = inflate(osdOutline(out, p, open).rect, 80);
        const tile = glassTile(out, osdSamples(out, p, open)!, 1.5);
        assert.ok(tile.x <= Math.max(0, r.x * 1.5) && tile.y <= Math.max(0, r.y * 1.5));
        assert.ok(tile.x + tile.width >= Math.min(out.width, r.x + r.width) * 1.5 - 1e-8);
        assert.ok(tile.y + tile.height >= Math.min(out.height, r.y + r.height) * 1.5 - 1e-8);
      }
    }
  }
});

test("one fixed rectangular capture must span at least 1904 of 1920 columns and the full height", () => {
  // At the midpoint of a straight side grad has length 1.5. At progress
  // 1 even normal incidence reflects (.04 × .35 > .002). Trace two
  // actual pixel centres through the outward term in liquidglass.frag.
  const scale = 1.5;
  const panel = (turn: string) => osdOutline(land, place(turn), 1).rect;
  const right = panel("normal"), left = panel("180");
  const w = Math.min(14, 0.16 * right.height);
  const reflected = (depth: number) => {
    assert.ok(depth < w + 2);
    return 0.6 * depth + w * 0.35;
  };
  // The 24th pixel in from each end, and the first visible row in
  // from either bezel. Clamp after accounting for bilinear filtering.
  const past = reflected(23.5 / scale);
  const first = Math.floor((left.x - past) * scale - 0.5);
  const last = Math.ceil((right.x + right.width + past) * scale - 0.5);
  assert.equal(last - first + 1, 1904);
  assert.ok(right.y - reflected(0.5 / scale - right.y) < 0);
  const bottom = left.y + left.height;
  assert.ok(bottom + reflected(bottom - land.height + 0.5 / scale) > land.height);
});

test("the buttons' edge, place and louder end in every transform", () => {
  const got = Object.fromEntries(transforms.map((t) => { const p = place(t); return [t, [p.edge, p.along, p.louder]]; }));
  assert.deepEqual(got, {
    normal: ["top", 1144, 1],
    "90": ["right", 1144, -1],
    "180": ["bottom", 136, 1],
    "270": ["left", 136, -1],
    flipped: ["top", 136, -1],
    "flipped-90": ["left", 1144, -1],
    "flipped-180": ["bottom", 1144, -1],
    "flipped-270": ["right", 136, -1],
  });
});

test("buttons on the bottom edge: volume down still points up at 90", () => {
  const got = transforms.slice(0, 4).map((t) => { const p = place(t, 0, [], { edge: "bottom", at: 0.1, up: "right" }); return [p.edge, p.along, p.louder]; });
  assert.deepEqual(got, [["bottom", 128, 1], ["left", 128, -1], ["top", 1152, 1], ["right", 1152, -1]]);
});

test("the buttons the other way round: only the louder end changes", () => {
  for (const t of transforms) {
    const p = place(t);
    assert.deepEqual(place(t, 0, [], { edge: "top", at, up: "left" }), { edge: p.edge, along: p.along, inset: p.inset, louder: -p.louder }, t);
  }
});

test("the same swap as the button command", () => {
  const c = readFileSync(new URL("../../niri/volume-key/volume-key.c", import.meta.url), "utf8");
  const rows = [...c.matchAll(/\{ "(\w+)", (true|false) \}/g)];
  assert.equal(rows.length, transforms.length);
  for (const [, name, swap] of rows) {
    const t = name!.replace(/^Normal$/, "normal").replace(/^Flipped$/, "flipped").replace(/^Flipped(\d+)$/, "flipped-$1");
    assert.ok((transforms as readonly string[]).includes(t), t);
    assert.equal(buttonsSwap(t), swap === "true", t);
  }
});

test("any other output, an unknown transform or a turn not read back yet: bottom centre", () => {
  for (const out of [land, port, { width: 2560, height: 1440 }]) {
    const p = osdPlace(out, "", buttons, 0, [], 18, 24);
    assert.deepEqual(p, { edge: "bottom", along: out.width / 2, inset: 42, louder: 1 });
    const r = inflate(osdBounds(out, p), 18);
    assert.equal(r.y + r.height, out.height - 24);
  }
  assert.equal(osdPlace(port, "normal", buttons, 0, [], 18, 24).inset, 42);
  assert.equal(osdPlace(land, "90", buttons, 0, [], 18, 24).inset, 42);
});

test("never under the bar, and never off the output", () => {
  for (const t of transforms) for (const bar of [0, 32]) for (const b of [0, 0.05, at, 1]) {
    const p = place(t, bar, [], { edge: "top", at: b, up: "right" });
    const r = osdBounds(outOf(t), p);
    assert.ok(inside(r, outOf(t)), t);
    assert.ok(r.y >= bar || bar === 0, `${t} ${bar}`);
    assert.notEqual(p.inset, 42, "still at its edge");
  }
  assert.equal(place("normal", 32).inset, 40);
});

test("beside the notices that are there, as near as it goes", () => {
  const column = noticeColumn(952, 8, 320);
  const p = place("normal", 0, [column]);
  assert.equal(p.edge, "top");
  const r = osdBounds(land, p);
  // its shadow a gap off them.
  assert.equal(r.x + r.width + 18, 952 - 8);
  // turned, there is room above it: the stack stops short instead.
  const tall = noticeColumn(472, 8, 320);
  assert.equal(place("90", 0, [tall]).along, 1144);
  const reserve = inflate(osdBounds(port, place("90")), 18);
  assert.equal(stackTop(472, 8, 320, osdNoticeRoom, reserve), 8);
  assert.equal(stackMaxHeight(472, 8, 320, 1254, reserve), reserve.y - 8 - 8);
});

test("where it is put is where it may stay, and a stack beside it keeps its height without the bar", () => {
  for (const t of transforms) for (const bar of [0, 32]) for (const x of [8, 300, 472, 952]) {
    const out = outOf(t);
    const column = noticeColumn(Math.min(x, out.width - 328), bar + 8, 320);
    const p = place(t, bar, [column]);
    assert.ok(osdClear(out, p, bar, [column], 18), `${t} ${bar} ${x}`);
    const reserve = inflate(osdBounds(out, p), 18);
    assert.ok(!intersects(column, reserve));
    // the bar goes, the OSD stays where it is.
    assert.ok(stackMaxHeight(column.x, 8, 320, out.height - 26, reserve) >= osdNoticeRoom, `${t} ${bar} ${x}`);
  }
  const p = place("normal");
  const r = osdBounds(land, p);
  assert.equal(osdClear(land, p, 0, [noticeColumn(r.x - 320 - 26, 8, 320)], 18), true);
  assert.equal(osdClear(land, p, 0, [noticeColumn(r.x - 320 - 25, 8, 320)], 18), false);
  assert.equal(osdClear(land, p, 32, [], 18), false);
});

test("no room along the edge: bottom centre", () => {
  assert.equal(place("normal", 0, [{ x: 0, y: 0, width: 1280, height: 60 }]).edge, "bottom");
});

test("a stack that maps after it starts under it, whole", () => {
  const reserve = inflate(osdBounds(land, place("normal")), 18);
  const top = stackTop(952, 8, 320, osdNoticeRoom, reserve);
  assert.equal(top, reserve.y + reserve.height + 8);
  assert.equal(stackMaxHeight(952, top, 320, 774, reserve), 774 - top);
  assert.ok(!intersects({ x: 952, y: top, width: 320, height: 600 }, reserve));
  // shown again over that stack, the OSD is where it was.
  assert.equal(place("normal", 0, [noticeColumn(952, top, 320)]).along, 1144);
  assert.equal(stackTop(16, 8, 320, osdNoticeRoom, reserve), 8);
  assert.equal(stackTop(952, 8, 320, osdNoticeRoom, null), 8);
});

const places: [string, { width: number; height: number }, OsdPlace][] = [
  ...transforms.map((t): [string, { width: number; height: number }, OsdPlace] => [t, outOf(t), place(t)]),
  ["bar", land, place("normal", 32)],
  ["home", land, osdHome(land, 18, 24)],
];

test("the outline grows round a slider that stays put, and never past its bounds", () => {
  for (const [name, out, p] of places) {
    const s = osdSlider(out, p);
    const rest = osdOutline(out, p, 0).rect;
    assert.equal(rest.x + rest.width / 2, s.x, name);
    assert.equal(rest.y + rest.height / 2, s.y, name);
    assert.deepEqual([rest.width, rest.height], onSide(p.edge) ? [24, 200] : [200, 24], name);
    const b = osdBounds(out, p);
    for (let e = 0; e <= 1; e += 0.05) {
      const o = osdOutline(out, p, e);
      assert.ok(o.rect.x <= s.x && o.rect.x + o.rect.width >= s.x && o.rect.y <= s.y && o.rect.y + o.rect.height >= s.y);
      const cut = inflate(b, 1e-9 + o.over);
      assert.ok(o.rect.x >= cut.x && o.rect.y >= cut.y && o.rect.x + o.rect.width <= cut.x + cut.width && o.rect.y + o.rect.height <= cut.y + cut.height, `${name} ${e}`);
    }
  }
});

test("black and square where it meets the bezel, clear and round where it floats", () => {
  const hung = osdOutline(land, place("normal"), 1);
  assert.deepEqual([hung.black, hung.over, hung.rect.y, hung.radii], [1, 8, -8, { topLeft: 0, topRight: 0, bottomRight: 20, bottomLeft: 20 }]);
  assert.deepEqual(osdOutline(port, place("90"), 1).radii, { topLeft: 20, topRight: 0, bottomRight: 0, bottomLeft: 20 });
  assert.equal(osdOutline(land, place("normal"), 0).black, 0);
  for (const p of [place("normal", 32), osdHome(land, 18, 24)]) {
    const o = osdOutline(land, p, 1);
    assert.deepEqual([o.black, o.over, o.radii.topLeft, o.radii.bottomRight], [0, 0, 20, 20]);
  }
});

test("a finger's room: 44 deep, off the edge's own 8 px strip, on the slider's length", () => {
  for (const [name, out, p] of places) for (const open of [false, true]) {
    const h = osdHit(out, p, open);
    assert.ok(inside(h, out), name);
    assert.ok(Math.min(h.width, h.height) >= (open ? osdSize.open - osdSize.gap : 44), name);
    const s = osdSlider(out, p);
    assert.ok(s.x > h.x && s.x < h.x + h.width && s.y > h.y && s.y < h.y + h.height, name);
    if (p.edge === "top") assert.ok(h.y >= 8);
    if (p.edge === "right") assert.ok(h.x + h.width <= out.width - 8);
  }
});
