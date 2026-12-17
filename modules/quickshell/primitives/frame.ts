/**
 * corner radii for Frame.qml, adapted per corner from Ariakit's `ak-frame`
 * (see ../docs/DESIGN.md, "resolution"). a frame resolves its own four radii
 * from its declared radius and the metrics its caller injects from the frame
 * it sits in, then publishes the result for the next frame inward.
 *
 * pure, so qml runs the same code the tests do: build.ts bundles this file as
 * FrameLogic.js. keep to syntax qml's engine runs (no object spread).
 */

export type Corner = "topLeft" | "topRight" | "bottomRight" | "bottomLeft";

export type Corners = { readonly [corner in Corner]: number };

/** what a frame publishes to the frames inside it: resolved radii and its own inset. */
export type FrameMetrics = Corners & { readonly padding: number; readonly border: number };

/**
 * nested: derive from the outer frame; force: use the declared radius as is;
 * cover / start / end: sit flush against the outer frame's padding edge on
 * every side / the top and sides / the bottom and sides.
 */
export type Fit = "nested" | "force" | "cover" | "start" | "end";

/** bits of the corner mask; a cleared bit squares that corner. */
export const cornerBits: Corners = { topLeft: 1, topRight: 2, bottomRight: 4, bottomLeft: 8 };
export const allCorners = 15;

/** a nested radius never derives below this, unless the declared radius is smaller. */
export const nestedFloor = 2;
/** at or above this inset a nested frame stops deriving and uses its declared radius. */
export const nestedSwitch = 16;

export type FrameInput = {
  /** declared radius; negative counts as 0. */
  readonly radius: number;
  readonly padding: number;
  /** inside border width. */
  readonly border: number;
  /**
   * signed margin the caller lays out between the outer frame's content edge
   * and this one. covers ignore it: their caller lays out −outer.padding on
   * the edges they touch.
   */
  readonly margin: number;
  /** four-bit corner mask, see cornerBits. */
  readonly mask: number;
  readonly fit: Fit;
  /** the enclosing frame's published metrics; null makes this a root. */
  readonly outer: FrameMetrics | null;
  readonly width: number;
  readonly height: number;
};

function touches(fit: Fit, corner: Corner): boolean {
  if (fit === "cover") return true;
  if (fit === "start") return corner === "topLeft" || corner === "topRight";
  if (fit === "end") return corner === "bottomLeft" || corner === "bottomRight";
  return false;
}

function fitted(input: FrameInput, corner: Corner): number {
  const declared = Math.max(0, input.radius);
  const outer = input.outer;
  if (input.fit === "force" || outer === null) return declared;
  const outerRadius = outer[corner];
  if (input.fit === "nested") {
    const inset = outer.padding + outer.border + input.margin;
    if (inset >= nestedSwitch) return declared;
    return Math.max(Math.min(nestedFloor, declared), Math.max(0, outerRadius - inset));
  }
  // covers replace the margin with -padding on the edges they touch, so only
  // the border separates them from the outer outline there. no floor.
  return touches(input.fit, corner) ? Math.max(0, outerRadius - outer.border) : 0;
}

/**
 * resolves the four radii, applies the corner mask, then caps each radius at
 * half the shorter side. throws for an unknown fit, or a cover without outer.
 */
export function resolveFrame(input: FrameInput): FrameMetrics {
  const fit = input.fit;
  if (fit !== "nested" && fit !== "force" && fit !== "cover" && fit !== "start" && fit !== "end") {
    throw new Error(`frame: unknown fit "${String(fit)}"`);
  }
  if (input.outer === null && (fit === "cover" || fit === "start" || fit === "end")) {
    throw new Error(`frame: fit "${fit}" needs outer metrics`);
  }
  const cap = Math.max(0, Math.min(input.width, input.height)) / 2;
  const radius = (corner: Corner): number =>
    (input.mask & cornerBits[corner]) === 0 ? 0 : Math.min(fitted(input, corner), cap);
  return {
    topLeft: radius("topLeft"),
    topRight: radius("topRight"),
    bottomRight: radius("bottomRight"),
    bottomLeft: radius("bottomLeft"),
    padding: input.padding,
    border: input.border,
  };
}
