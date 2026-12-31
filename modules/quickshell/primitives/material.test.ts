import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { friction, materialX, stretchOf, unstretch } from "./material.ts";

const vectors: [X: number, u: number, s: number][] = JSON.parse(readFileSync(new URL("material.vectors.json", import.meta.url), "utf8"));
const near = (a: number, b: number, by: number, what: string) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, want ${b}`);

test("the vectors niri reads too, both ways and at any size", () => {
  assert.ok(vectors.some(([X]) => X === materialX), "no row for materialX");
  for (const [X, u, s] of vectors) for (const L of [1, 40, 102, 800]) {
    near(stretchOf(u * L, L, X) / L, s, 1e-6, `${X} ${u}`);
    // the table rounds `s`, which friction multiplies on the way back.
    near(unstretch(s * L, L, X) / L, u, 1e-6 * friction(s, X), `back, ${X} ${u}`);
  }
});

test("the inverse gives the finger back, either way, and is finite for anything drawn", () => {
  for (const X of [0.03, materialX, 0.12]) for (const L of [40, 102, 800]) {
    for (const d of [-300, -1, 0, 0.1, 5, 50, 400, 2000]) near(unstretch(stretchOf(d, L, X), L, X), d, 1e-6, `${X} ${L} ${d}`);
    for (const y of [L, 10 * L, 1e6 * L, -1e6 * L]) assert.ok(Number.isFinite(unstretch(y, L, X)), `${y}`);
  }
});

test("it never runs ahead of the finger, always gives a little more, and ever less", () => {
  for (const X of [0.03, materialX, 0.12]) for (const L of [40, 102, 800]) {
    let was = 0, step = Infinity;
    for (let d = 10; d <= 2000; d += 10) {
      const y = stretchOf(d, L, X);
      assert.ok(y > was && y <= d, `${d}`);
      assert.ok(y - was <= step + 1e-9, `${d}: gives more than before`);
      step = y - was;
      was = y;
    }
  }
});

test("friction is the finger px one more px of stretch costs", () => {
  for (const X of [0.03, materialX, 0.12]) for (const s of [0.01, 0.2, 0.7]) {
    near((unstretch(s + 1e-6, 1, X) - unstretch(s - 1e-6, 1, X)) / 2e-6, friction(s, X), 1e-3, "slope");
  }
});
