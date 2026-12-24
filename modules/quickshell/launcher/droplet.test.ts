import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dropBack, dropBlob, dropFade, dropField, dropFloat, dropInk, dropLobes, dropOpenFrom, dropShadow, dropShape, dropTorn, dropTravel, dropVeil, type Drop } from "./droplet.ts";
import { gooFrame, roundedRectDistance } from "../controlcenter/goo.ts";
import { rect } from "../controlcenter/grid.ts";
import { spring, type Tuning } from "../primitives/fluid.ts";
import { edgeVeilAt, smoothMin } from "../primitives/glass.ts";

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
  let y = Math.max(0, s.y);
  while (y < 400 && dropField(s.x, y, s) < 0) y += 0.25;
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

test("one body from the bezel to the drop while it hangs, on the finger", () => {
  for (let d = 6; d <= dropTravel; d += 1) {
    const s = at(d);
    for (let y = 0; y < s.y; y += 0.5) assert.ok(dropField(640, y, s) < 0, `d ${d}: a gap at ${y}`);
    assert.ok(reach(s) >= d - 1, `d ${d}: reaches ${reach(s)}`);
    if (d >= 24) assert.ok(d - s.y < s.r * 0.65, `d ${d}: the finger is ${d - s.y} off its centre`);
  }
  assert.ok(Math.abs(dropBlob(dropTravel).y - dropTravel) < 1e-9);
});

// siri's, frame by frame from a recording at 2px/pt: how deep it is, then
// [y, width] down its outline, pt.
const siri: readonly { readonly bottom: number; readonly rows: readonly (readonly [number, number])[] }[] = [
  { bottom: 48, rows: [[2, 147.5], [10, 116], [20, 94.5], [30, 77]] },
  { bottom: 78.5, rows: [[2, 166.5], [10, 136.5], [20, 117.5], [30, 106.5], [40, 99.5], [60, 76.5]] },
  { bottom: 110, rows: [[2, 168], [10, 138], [20, 120.5], [30, 110.5], [40, 106], [60, 101.5]] },
  { bottom: 137, rows: [[2, 149.5], [10, 114], [20, 97], [30, 91.5], [40, 91], [60, 97.5], [80, 102], [100, 96.5]] },
  { bottom: 151, rows: [[2, 128.5], [10, 83], [20, 63], [30, 59.5], [40, 66], [60, 84], [80, 98], [100, 102]] },
];
test("the outline is siri's at every depth", () => {
  for (const { bottom, rows } of siri) {
    let d = 0;
    while (reach(at(d)) < bottom && d < dropTravel) d += 0.25;
    const s = at(d);
    assert.ok(Math.abs(reach(s) - bottom) < 1.5, `${bottom}: ${reach(s)}`);
    let sum = 0;
    for (const [y, w] of rows) {
      const off = width(s, y) - w;
      sum += off * off;
      assert.ok(Math.abs(off) < 14, `${bottom} deep, at ${y}: ${width(s, y)}, not ${w}`);
    }
    assert.ok(Math.sqrt(sum / rows.length) < 6, `${bottom}: ${Math.sqrt(sum / rows.length)} rms`);
  }
});

test("its sides are smooth: no notch where the neck meets the drop", () => {
  for (let d = 30; d <= 200; d += 5) {
    const s = at(d), w: number[] = [];
    for (let y = 6; y < s.y + s.r * 0.6; y += 4) w.push(width(s, y) / 2);
    // one waist: once it widens again it goes on to the drop's own width.
    let turns = 0;
    for (let i = 2; i < w.length; i++) {
      const was = w[i - 1]! - w[i - 2]!, now = w[i]! - w[i - 1]!;
      if (Math.sign(now) * Math.sign(was) < 0 && Math.max(Math.abs(was), Math.abs(now)) > 0.5) turns++;
      if (i > 3) assert.ok(Math.abs(now - was) < 3, `d ${d}, at ${6 + i * 4}: bends by ${now - was}`);
    }
    assert.ok(turns <= 2, `d ${d}: turns ${turns} times`);
  }
});

/** the narrowest it is above the drop's middle, and the widest below that. */
const waist = (s: Drop): { neck: number; drop: number } => {
  let neck = Infinity, drop = 0, from = 2;
  for (let y = 2; y < s.y; y += 2) if (width(s, y) < neck) [neck, from] = [width(s, y), y];
  for (let y = from; y < s.y + s.r; y += 2) drop = Math.max(drop, width(s, y));
  return { neck, drop };
};
test("no waist until it is deep, and it never becomes a thread", () => {
  let last = Infinity;
  for (let d = 56; d <= 260; d += 4) {
    const { neck, drop } = waist(at(d));
    if (d <= 72) assert.ok(neck > drop * 0.96, `d ${d}: a waist already, ${neck} of ${drop}`);
    assert.ok(neck >= drop * 0.55, `d ${d}: ${neck} of ${drop}`);
    assert.ok(neck <= last + 2, `d ${d}: ${neck} after ${last}`);
    last = neck;
  }
  const end = waist(at(dropTravel));
  assert.ok(end.neck < end.drop * 0.68, `one when it lets go: ${end.neck} of ${end.drop}`);
});

test("pulled, reversed and let go in any order, the outline never jumps", () => {
  const place = rect(410, 160, 460, 480);
  for (let seed = 1; seed <= 12; seed++) {
    let k = seed * 7919;
    const random = (n: number) => (k = (k * 48271) % 2147483647) % n;
    // position, morph and the root, on Launcher.qml's own springs; ms steps.
    const slide = { x: 0, v: 0 }, morph = { x: 0, v: 0 }, anchor = { x: 640, v: 0 };
    const step = (s: { x: number; v: number }, to: number, t: Tuning) => {
      for (let i = 0; i < 4; i++) {
        s.v += (t.omega * t.omega * (to - s.x) - 2 * t.zeta * t.omega * s.v) * 0.00025;
        s.x += s.v * 0.00025;
      }
    };
    let torn = false, open = true, held = true, finger = 0, goal = 60, fx = 640, gx = 640;
    let was: number[] | null = null;
    for (let ms = 0; ms < 4000; ms++) {
      if (ms % 160 === 0) {
        held = random(4) > 0;
        open = held || slide.x >= dropOpenFrom(torn);
        goal = random(170);
        gx = 400 + random(480);
        if (held) finger = slide.x * dropTravel;
      }
      finger += Math.max(-2, Math.min(2, goal - finger));
      fx += Math.max(-2, Math.min(2, gx - fx));
      torn = dropTorn(torn, open, held, slide.x);
      step(slide, held ? finger / dropTravel : open ? 1 : 0, held ? spring(0.1) : spring(0.35));
      step(morph, torn ? 1 : 0, torn ? spring(0.45, 0.3) : spring(0.35));
      step(anchor, fx, spring(0.35));
      const d = slide.x * dropTravel, b = dropBlob(d);
      const f = gooFrame(rect(fx - b.r, b.y - b.r, b.r * 2, b.r * 2), { ...place, y: place.y + dropFloat(slide.x) }, b.r, 24, morph.x);
      const cap = Math.min(b.r, f.card.height / 2);
      const s = dropShape(d, morph.x, anchor.x, f.card.x + f.card.width / 2, f.card.y + cap, cap);
      const now: number[] = [];
      for (let y = 1; y < 260; y += 16) for (let x = 340; x <= 940; x += 24) {
        const glass = morph.x > 0 ? roundedRectDistance(x, y, f.card, f.cardRadius) : Infinity;
        // the drop at the neck's end goes with it, under the panel's.
        now.push(Math.min(dropField(x, y, { ...s, r: s.r * (1 - s.tear) }), glass));
      }
      // only near the outline: far off it is no distance.
      if (was) now.forEach((v, i) => assert.ok(Math.min(Math.abs(v), Math.abs(was![i]!)) > 12 || Math.abs(v - was![i]!) < 9, `seed ${seed}, ${ms}ms: ${was![i]} to ${v}`));
      was = now;
      if (ms % 50 === 0 && morph.x < 1e-3 && !torn && d > 24) {
        const w = waist(s);
        assert.ok(w.neck >= w.drop * 0.55, `seed ${seed}, ${ms}ms, d ${d}: ${w.neck} of ${w.drop}`);
      }
    }
  }
});

test("a sideways pull slants the neck without parting it", () => {
  const s = at(70, 0, 700, 640);
  for (let t = 0; t <= 1; t += 0.02) assert.ok(dropField(640 + 60 * t, s.y * t, s) < 0);
});

test("torn, the neck goes back into the bezel and the drop, and leaves the bezel clean", () => {
  const half = at(dropTravel, 0.3);
  assert.ok(dropField(640, half.y * 0.3, half) > 0, "parted in the middle");
  assert.ok(dropField(640, 1, half) < 0 && dropField(640, half.y - half.r + 1, half) < 0, "a stub at the bezel, the other end in the drop");
  for (const d of [20, 40, dropTravel]) {
    const s = at(d, 0.45);
    for (let x = 500; x < 780; x += 2) for (let y = 0; y < s.y - s.r - 1; y += 1) assert.ok(dropField(x, y, s) > 0.5, `${d}: ${x},${y}`);
  }
});

test("it tears off at 100px, and is taken back only above 75", () => {
  let torn = false;
  const move = (d: number) => (torn = dropTorn(torn, true, true, d / dropTravel));
  assert.deepEqual([90, 99.9, 100, 99, 80, 75, 74.9, 80, 99.9, 100].map(move), [false, false, true, true, true, true, false, false, false, true]);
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
  const b = dropBlob(dropTravel);
  const source = rect(640 - b.r, b.y - b.r, b.r * 2, b.r * 2);
  const f = gooFrame(source, rect(410, 160, 460, 480), b.r, 24, 0);
  const { lobes, merge } = dropLobes(f.card.width, f.card.height, 62, 24, 0);
  for (const l of lobes) assert.deepEqual(l, { x: 0, y: 0, width: f.card.width, height: f.card.height });
  assert.equal(merge, 0);
  for (let a = 0; a < 6.28; a += 0.1) {
    const x = 640 + Math.cos(a) * b.r;
    const y = b.y + Math.sin(a) * b.r;
    assert.ok(Math.abs(roundedRectDistance(x, y, f.card, f.cardRadius)) < 1e-6);
    // the neck swells the black a little past it, and lets go of that as it goes.
    if (a > 0.01 && a < 3.13) assert.ok(dropField(x, y, at(dropTravel)) > -7 && dropField(x, y, at(dropTravel)) < 1e-6);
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

// siri's: how much of what is behind it shows, down the drop's middle.
test("the glass opens where siri's does", () => {
  const through = (bottom: number, y: number) => {
    let d = 0;
    while (reach(at(d)) < bottom && d < dropTravel) d += 0.25;
    const f = dropFade(d, 0, 1, 0.38);
    return 1 - edgeVeilAt(0, y, [0, f.from, 0, 0], [0, f.length, 0, 0], f.start, f.end);
  };
  for (const [bottom, rows] of [
    [61, [[18, 0.01], [30, 0.04], [42, 0.13], [54, 0.28]]],
    [89.5, [[18, 0.01], [30, 0.05], [42, 0.13], [54, 0.24], [66, 0.38], [78, 0.59]]],
    [124.5, [[30, 0.01], [48, 0.07], [66, 0.23], [84, 0.44], [102, 0.74], [114, 0.89]]],
    [151, [[48, 0], [66, 0.02], [84, 0.14], [102, 0.31], [120, 0.57], [138, 0.9]]],
  ] as const) for (const [y, light] of rows) assert.ok(Math.abs(through(bottom, y) - light) < 0.12, `${bottom} deep, at ${y}: ${through(bottom, y)}, not ${light}`);
});

test("black until there is something to see, and never a jump into the panel's veil", () => {
  for (const d of [10, 60, 100]) assert.deepEqual([dropFade(d, 0, 0, 0.38).start, dropFade(d, 0, 0, 0.38).end], [1, 1]);
  assert.ok(Math.abs(dropFade(100, 0, 1, 0.38).end - 0.1) < 1e-9);
  for (const seen of [0, 0.5, 1]) {
    const f = dropFade(100, 1, seen, 0.38);
    assert.ok(Math.abs(f.start - 0.38) < 1e-9 && Math.abs(f.end - 0.38) < 1e-9);
  }
  let was = dropFade(0, 0, 0, 0.38);
  for (let d = 1; d <= 130; d++) {
    const f = dropFade(d, 0, 1, 0.38);
    assert.ok(Math.abs(f.from - was.from) < 2 && Math.abs(f.length - was.length) < 1, `at ${d}`);
    was = f;
  }
  assert.equal(dropShadow(0.45), 0);
  assert.equal(dropShadow(1), 1);
});

test("liquidglass.frag has the same field", () => {
  const src = readFileSync(new URL("../primitives/shaders/liquidglass.frag", import.meta.url), "utf8");
  for (const line of ["h * h / (4.0 * k)", "smin(p.y + 1.0, smin(n, length(p - pourDrop.xy) - pourDrop.z, pourNeck.w), pourNeck.z)", "(1.0 - pourNeck.y) * 0.5", "- pourDrop.w;"]) assert.ok(src.includes(line), line);
});
