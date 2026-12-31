import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { friction, materialReach, stretchOf, unstretch } from "./material.ts";

const vectors: [d: number, L: number, px: number][] = JSON.parse(readFileSync(new URL("material.vectors.json", import.meta.url), "utf8"));
const sizes = [40, 102, 200, 352, 1280];
const near = (a: number, b: number, by: number, what: string) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, want ${b}`);

test("the vectors niri is tested against too, both ways", () => {
  for (const [d, L, px] of vectors) {
    near(stretchOf(d, L), px, 1e-4, `${d} ${L}`);
    // the table rounds `px`, which friction multiplies on the way back.
    near(unstretch(px, L), d, 1e-4 * friction(px / Math.min(L, materialReach)), `back, ${d} ${L}`);
  }
});

test("the inverse gives the finger back, either way, and is finite for anything drawn", () => {
  for (const L of sizes) {
    for (const d of [-300, -1, 0, 0.1, 5, 50, 400, 2000, 6000]) near(unstretch(stretchOf(d, L), L), d, 1e-6, `${L} ${d}`);
    for (const y of [L, 10 * L, 1e6 * L, -1e6 * L]) assert.ok(Number.isFinite(unstretch(y, L)), `${y}`);
  }
});

test("it never runs ahead of the finger, always gives a little more, and ever less", () => {
  for (const L of sizes) {
    let was = 0, step = Infinity;
    for (let d = 10; d <= 2000; d += 10) {
      const y = stretchOf(d, L);
      assert.ok(y > was && y <= d, `${d}`);
      assert.ok(y - was <= step + 1e-9, `${d}: gives more than before`);
      step = y - was;
      was = y;
    }
  }
});

test("the same share of any size, as far as size counts", () => {
  for (const u of [0.1, 1, 5]) {
    const share = stretchOf(u * 40, 40) / 40;
    for (const L of [102, materialReach]) near(stretchOf(u * L, L) / L, share, 1e-9, `${L}`);
  }
  for (const d of [50, 400]) assert.equal(stretchOf(d, 5 * materialReach), stretchOf(d, materialReach));
});

test("friction is the finger px one more px of stretch costs", () => {
  for (const s of [0.01, 0.2, 0.7]) near((unstretch(s + 1e-6, 1) - unstretch(s - 1e-6, 1)) / 2e-6, friction(s), 1e-3, "slope");
});
