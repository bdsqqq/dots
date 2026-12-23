import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dropBack, dropBlob, dropField, dropFloat, dropInk, dropLobes, dropOpenFrom, dropShape, dropTorn, dropTravel, dropVeil, type Drop } from "./droplet.ts";
import { gooFrame, roundedRectDistance } from "../controlcenter/goo.ts";
import { rect } from "../controlcenter/grid.ts";
import { smoothMin } from "../primitives/glass.ts";

const at = (d: number, m = 0, x = 640, root = 640): Drop => {
  const b = dropBlob(d);
  return dropShape(d, m, root, x, b.y, b.r);
};
/** the black's width at height y, and how far down it reaches in the drop's column. */
const width = (s: Drop, y: number): number => {
  let n = 0;
  for (let x = s.x - 200; x < s.x + 200; x += 0.25) if (dropField(x, y, s) < 0) n += 0.25;
  return n;
};
const reach = (s: Drop): number => {
  let y = 0;
  while (y < 300 && dropField(s.x, y, s) < 0) y += 0.25;
  return y;
};

test("nothing shows at rest, and it comes out of the edge without a jump", () => {
  for (let x = 540; x < 740; x += 2) for (let y = 0; y < 60; y += 1) assert.ok(dropField(x, y, at(0)) > 0.5, `${x},${y}`);
  let last = 0;
  for (let d = 0; d <= dropTravel; d += 0.5) {
    const r = reach(at(d));
    assert.ok(r >= last - 0.25 && r - last < 3, `at ${d}: ${last} to ${r}`);
    last = r;
  }
});

test("one body from the bezel to the drop while it hangs, under the finger", () => {
  for (let d = 12; d <= dropTravel; d += 1) {
    const s = at(d);
    for (let y = 0; y < s.y; y += 0.5) assert.ok(dropField(640, y, s) < 0, `d ${d}: a gap at ${y}`);
    assert.ok(reach(s) >= d - 1, `d ${d}: reaches ${reach(s)}`);
  }
  assert.ok(Math.abs(dropBlob(60).y - 60) < 1e-9);
});

test("a wide foot, a waist that thins as it stretches", () => {
  let last = Infinity;
  for (const d of [48, 60, 72, 84, 95]) {
    const s = at(d);
    let waist = Infinity;
    for (let y = 2; y < s.y; y += 1) waist = Math.min(waist, width(s, y));
    assert.ok(width(s, 0) > waist * 1.5, `d ${d}: foot ${width(s, 0)}, waist ${waist}`);
    assert.ok(waist < last, `d ${d}: ${waist} after ${last}`);
    assert.ok(waist >= 2, `d ${d}: still holds, ${waist}`);
    last = waist;
  }
  let neck = Infinity;
  for (let d = 24; d <= dropTravel; d++) {
    assert.ok(at(d).neck <= neck);
    neck = at(d).neck;
  }
});

test("a sideways pull slants the neck without parting it", () => {
  const s = at(70, 0, 700, 640);
  for (let t = 0; t <= 1; t += 0.02) assert.ok(dropField(640 + 60 * t, s.y * t, s) < 0);
});

test("torn, the neck goes back to both ends and leaves the bezel clean", () => {
  const half = at(96, 0.12);
  assert.ok(dropField(640, half.y / 2, half) > 0, "parted in the middle");
  assert.ok(dropField(640, 1, half) < 0 && dropField(640, half.y - half.r - 1, half) < 0, "both ends still there");
  for (const d of [20, 40, 96]) {
    const s = at(d, 0.45);
    for (let x = 500; x < 780; x += 2) for (let y = 0; y < s.y - s.r - 1; y += 1) assert.ok(dropField(x, y, s) > 0.5, `${d}: ${x},${y}`);
  }
});

test("it tears off at 96px, and is taken back only above 72", () => {
  let torn = false;
  const move = (d: number) => (torn = dropTorn(torn, true, true, d / dropTravel));
  assert.deepEqual([90, 95.9, 96, 95, 80, 72, 71.9, 80, 95.9, 96].map(move), [false, false, true, true, true, true, false, false, false, true]);
  assert.equal(dropTorn(false, true, false, 0.3), true, "let go to open");
  assert.equal(dropTorn(true, false, false, 1), false, "closed");
  assert.equal(dropTorn(true, false, true, 1.2), false, "closed under the finger");
  assert.equal(dropOpenFrom(false), 1);
  assert.equal(dropOpenFrom(true), dropBack);
});

test("the panel hangs from its place and never goes far", () => {
  assert.equal(dropFloat(1), 0);
  let last = -Infinity;
  for (let p = -1; p < 6; p += 0.05) {
    assert.ok(dropFloat(p) > last && Math.abs(dropFloat(p)) < 72);
    last = dropFloat(p);
  }
});

test("the glass starts as the very drop the black one ends as", () => {
  const b = dropBlob(96);
  const source = rect(640 - b.r, b.y - b.r, b.r * 2, b.r * 2);
  const f = gooFrame(source, rect(410, 160, 460, 480), b.r, 24, 0);
  const { lobes, merge } = dropLobes(f.card.width, f.card.height, 62, 24, 0);
  for (const l of lobes) assert.deepEqual(l, { x: 0, y: 0, width: f.card.width, height: f.card.height });
  assert.equal(merge, 0);
  for (let a = 0; a < 6.28; a += 0.1) {
    const x = 640 + Math.cos(a) * b.r;
    const y = b.y + Math.sin(a) * b.r;
    assert.ok(Math.abs(roundedRectDistance(x, y, f.card, 24)) < 1e-6);
  }
});

test("at rest it is the launcher's own two lobes", () => {
  assert.deepEqual(dropLobes(460, 480, 61, 24, 1), { lobes: [{ x: 0, y: 0, width: 460, height: 61 }, { x: 0, y: 61, width: 460, height: 419 }], merge: 24 });
});

test("one rounded body until late, never swelling past its box", () => {
  const card = (m: number) => gooFrame(rect(618, 74, 44, 44), rect(410, 160, 460, 480), 22, 24, m).card;
  let waist = -Infinity;
  for (let m = 0; m <= 1.0001; m += 0.01) {
    const c = card(m);
    const { lobes, merge } = dropLobes(c.width, c.height, 61, 24, m);
    const field = (x: number, y: number) => {
      const d = lobes.map((l) => (l.height > 0 ? roundedRectDistance(x, y, rect(l.x, l.y, l.width, l.height), 24) : Infinity));
      return smoothMin(d[0]!, d[1]!, merge);
    };
    let out = 0;
    for (let y = 0; y <= c.height; y += 2) while (field(-out, y) < 0) out += 0.1;
    assert.ok(out < 1, `m ${m}: ${out}px past its side`);
    const side = field(0, Math.min(61, c.height / 2));
    if (m <= 0.5) assert.ok(Math.abs(side) < 1e-9, `m ${m}: a waist already, ${side}`);
    waist = Math.max(waist, side);
  }
  assert.ok(waist > 2, `and it ends with one: ${waist}`);
});

test("black to clear and the ink ride the morph", () => {
  assert.equal(dropVeil(0, 0.1), 1);
  assert.ok(Math.abs(dropVeil(1, 0.1) - 0.1) < 1e-12);
  assert.equal(dropVeil(1.05, 0.1), dropVeil(1, 0.1));
  assert.equal(dropInk(0.4), 0);
  assert.equal(dropInk(1), 1);
  for (let m = 0; m < 1; m += 0.01) {
    assert.ok(dropVeil(m + 0.01, 0.1) <= dropVeil(m, 0.1));
    assert.ok(dropInk(m + 0.01) >= dropInk(m));
  }
});

test("droplet.frag has the same field", () => {
  const src = readFileSync(new URL("../primitives/shaders/droplet.frag", import.meta.url), "utf8");
  for (const line of ["h * h / (4.0 * k)", "p.y + 1.0", "length(p - drop.xy) - drop.z", "(1.0 - tear) * 0.5"]) assert.ok(src.includes(line), line);
});
