/**
 * the launcher body's tint: siri's panel flipped vertically
 * (../docs/refs/2-siri-stained-to-clear.jpg). results stay stained; from the
 * header seam the veil opens upward to clear at the top edge, where the search
 * field sits. LiquidGlass mixes by t^2.5 from `from` to `to`, so the glass
 * just above the seam is still near black and the top edge is fully open.
 *
 * endpoints are fractions of the glass (the item minus spill), as
 * ../primitives/glass.ts resolveTint takes them.
 */
export type HeaderFade = {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly startVeil: number;
  readonly endVeil: number;
};

/**
 * @param seam - logical px from the glass's top to the header/results seam
 * @param height - the glass's height
 * @param stainedVeil - the results' veil (Tokens liquidGlass.stainedVeil)
 * a collapsed or degenerate body (no height, seam at or past the bottom) is
 * stained throughout rather than fading over nothing.
 */
export function headerFade(seam: number, height: number, stainedVeil: number): HeaderFade | "stained" {
  if (!(height > 0) || !(seam > 0)) return "stained";
  const at = Math.min(seam / height, 1);
  return { from: [0.5, at], to: [0.5, 0], startVeil: stainedVeil, endVeil: 0 };
}
