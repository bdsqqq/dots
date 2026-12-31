/**
 * how the material gives when it is pulled past its rest: easily at first, then
 * ever harder, by how much of its rest size it is stretched. why, and where it
 * applies: ../docs/MOTION-MATERIAL.md. niri has the same rule;
 * material.vectors.json is what both are tested against.
 *
 * only this file knows the curve. callers pass travel and a rest size, and must
 * not count on a stretch having no limit, or on it having one.
 */

/** how much each 1% of stretch adds to the friction. */
export const materialX = 0.06;

function materialRate(X: number): number {
  return 100 * Math.log1p(X);
}

/** px a thing `L` px big at rest stretches under a finger that travelled `d` px. not `stretch`: FrameLogic.js is one scope, and that is the knob's (knob.ts). */
export function stretchOf(d: number, L: number, X: number = materialX): number {
  const k = materialRate(X);
  return (Math.sign(d) * L * Math.log1p((k * Math.abs(d)) / L)) / k;
}

/** the travel that stretches it by `y` px: where a finger catching it there takes it from. finite whatever `y` is. */
export function unstretch(y: number, L: number, X: number = materialX): number {
  const k = materialRate(X);
  return (Math.sign(y) * L * Math.expm1(Math.min((k * Math.abs(y)) / L, 100))) / k;
}

/** finger px per px of stretch, stretched by `s` rest sizes. */
export function friction(s: number, X: number = materialX): number {
  return (1 + X) ** (100 * Math.abs(s));
}
