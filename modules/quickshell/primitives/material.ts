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
/** px: the most of its size that counts. anything bigger gives as something this big does. */
export const materialReach = 200;

const materialRate = 100 * Math.log1p(materialX);

/** px a thing `L` px long at rest stretches under a finger that travelled `d` px. not `stretch`: FrameLogic.js is one scope, and that is the knob's (knob.ts). */
export function stretchOf(d: number, L: number): number {
  const size = Math.min(L, materialReach);
  return (Math.sign(d) * size * Math.log1p((materialRate * Math.abs(d)) / size)) / materialRate;
}

/** the travel that stretches it by `y` px: where a finger catching it there takes it from. finite whatever `y` is. */
export function unstretch(y: number, L: number): number {
  const size = Math.min(L, materialReach);
  return (Math.sign(y) * size * Math.expm1(Math.min((materialRate * Math.abs(y)) / size, 100))) / materialRate;
}

/** finger px per px of stretch, stretched by `s` of the size that counts. */
export function friction(s: number): number {
  return (1 + materialX) ** (100 * Math.abs(s));
}
