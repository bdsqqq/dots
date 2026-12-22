/**
 * the noise the glass passes add before they round to 8 bits, so a long dark
 * gradient doesn't band. shaders/dither.glsl mirrors this (the shaders run
 * it, nothing in qml does); change them together.
 */

/** one 8-bit level. */
const level = 1 / 255;

const fract = (x: number): number => x - Math.floor(x);

/** interleaved gradient noise at a physical pixel, −.435 .. .435 of a level, so with a half float's error a value on a level still rounds to it; no time in it. */
export function ditherNoise(x: number, y: number): number {
  return (fract(52.9829189 * fract(0.06711056 * Math.floor(x) + 0.00583715 * Math.floor(y))) - 0.5) * 0.87;
}

/** a premultiplied colour channel, 0..1, with the noise on it: under half a level, less near black. */
export function ditherColour(c: number, noise: number): number {
  return c + noise * Math.min(level, 2 * c);
}

/** alpha: up to twice the colour's, less near clear and opaque, against the colour's noise. */
export function ditherAlpha(a: number, noise: number): number {
  return a - noise * 2 * Math.min(level, Math.min(a, 1 - a));
}

/** what an 8-bit target stores. */
export function quantise(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}
