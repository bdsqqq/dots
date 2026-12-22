/**
 * dither.ts: the bands go, the gradient and every exact value stay, and
 * shaders/dither.glsl does the same maths.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/dither.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { edgeAt, veilAlpha } from "./center.ts";
import { ditherAlpha, ditherColour, ditherNoise, quantise } from "./dither.ts";

const band = 512;
/** the center's gradient over a flat backdrop of level `backdrop`, along one row. */
const exact = (x: number, backdrop: number) => (backdrop / 255) * (1 - edgeAt(band - x - 0.5, band, 1).veil);

/** the biggest step between neighbouring 4 px columns of a 64-row patch, in levels: what the eye sees as a band's edge. */
function sharpestStep(at: (x: number, y: number) => number): number {
  const mean: number[] = [];
  for (let x = 0; x + 4 <= band; x += 4) {
    let sum = 0;
    for (let i = 0; i < 4; i++) for (let y = 0; y < 64; y++) sum += at(x + i, y);
    mean.push(sum / 256);
  }
  return mean.reduce((worst, m, i) => (i > 0 ? Math.max(worst, Math.abs(m - mean[i - 1]!)) : 0), 0);
}

test("the center's gradient has no band edges left", () => {
  assert.ok(sharpestStep((x) => quantise(exact(x, 84))) > 0.9, "rounding alone steps a whole level at once");
  const step = sharpestStep((x, y) => quantise(ditherColour(exact(x, 84), ditherNoise(x, y))));
  // the slope itself is up to .37 of a level per 4 px.
  assert.ok(step < 0.5, `${step}`);
});

test("the gradient's average doesn't move", () => {
  for (let x = 0; x + 16 <= band; x += 16) {
    let sum = 0;
    let want = 0;
    for (let i = 0; i < 16; i++) for (let y = 0; y < 16; y++) {
      sum += quantise(ditherColour(exact(x + i, 84), ditherNoise(x + i, y)));
      want += exact(x + i, 84) * 255;
    }
    assert.ok(Math.abs(sum - want) / 256 < 0.1, `x ${x}: ${(sum - want) / 256}`);
  }
});

test("a value already on a level, black, clear and opaque all stay", () => {
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    const n = ditherNoise(x, y);
    // a half float between .5 and 1 is up to a sixteenth of a level off.
    for (const v of [0, 1, 2, 84, 254, 255]) for (const off of [-1 / 16, 0, 1 / 16]) assert.equal(quantise(ditherColour(v / 255, n) + off / 255), v);
    assert.equal(ditherColour(0, n), 0, "black before it is rounded, too");
    assert.equal(ditherAlpha(0, n), 0);
    assert.equal(ditherAlpha(1, n), 1);
  }
});

test("the veil's alpha keeps its average, within what 8 bits hold", () => {
  for (const d of [1, 8, 20, 30, 40, 46, 47]) {
    const a = veilAlpha(d, 48);
    let sum = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) sum += quantise(ditherAlpha(a, ditherNoise(x, y)));
    assert.ok(Math.abs(sum / 4096 - a * 255) < (a * 255 < 0.5 ? 0.3 : 0.1), `${d}: ${sum / 4096} for ${a * 255}`);
  }
});

test("the shaders run the same noise, on the output's pixels, with no clock", () => {
  const read = (name: string) => readFileSync(new URL(`shaders/${name}`, import.meta.url), "utf8");
  const glsl = read("dither.glsl");
  assert.match(glsl, /fract\(52\.9829189 \* fract\(0\.06711056 \* at\.x \+ 0\.00583715 \* at\.y\)\) - 0\.5\) \* 0\.87/);
  assert.match(glsl, /c\.rgb \+ n \* min\(vec3\(1\.0 \/ 255\.0\), 2\.0 \* c\.rgb\)/);
  assert.match(glsl, /c\.a - n \* 2\.0 \* min\(1\.0 \/ 255\.0, min\(c\.a, 1\.0 - c\.a\)\)/);
  assert.doesNotMatch(glsl.replace(/\/\/.*/g, ""), /time/i);
  // the bar and the center: one phase, whichever surface draws the pixel.
  for (const name of ["edgeblur.frag", "edgeveil.frag"]) assert.match(read(name), /dithered\(.*, q \* texelScale\)/, name);
  for (const name of ["liquidglass.frag", "googlass.frag"]) assert.match(read(name), /fragColor = dithered\(.*, gl_FragCoord\.xy\)/, name);
});
