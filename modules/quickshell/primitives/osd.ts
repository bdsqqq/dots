/**
 * the volume OSD (../overlays/OsdVolume.qml): where it is, which end is
 * louder, and its outline from a bare slider to the panel it opens into.
 *
 * it sits at the volume buttons, on the built-in panel's edge they are behind.
 * lengths are logical px on the output: `along` the edge, from its left or top
 * end, and `depth` in from it. the slider's middle is the same point in both
 * shapes, so opening never moves it under a finger.
 *
 * pure. build.ts bundles this into FrameLogic.js: syntax qml's engine runs.
 */
import { inflate, intersects } from "./surfaces.ts";
import type { Rect } from "./surfaces.ts";
import type { Size } from "./glass.ts";

export type Edge = "top" | "right" | "bottom" | "left";

/** the two buttons in native landscape (Tokens.qml volumeButtons). */
export type Buttons = {
  readonly edge: "top" | "bottom";
  /** midway between the two, 0 the screen's left end, 1 its right. */
  readonly at: number;
  /** the end volume up is at. */
  readonly up: "left" | "right";
};

export type OsdPlace = {
  readonly edge: Edge;
  /** the slider's middle, along the edge. */
  readonly along: number;
  /** px between the edge and the panel; 0: it hangs from the bezel. */
  readonly inset: number;
  /** which way louder is along the edge: 1 right or down, -1 left or up. */
  readonly louder: 1 | -1;
};

/** the slider's length; the slider alone, `gap` off the edge and `rest` deep; the panel, `pad` past the slider's ends and `open` deep. */
export const osdSize = { length: 200, gap: 8, rest: 24, pad: 16, open: 84 } as const;
/** the least room above it that notices are left with; with less, it gets out of their way instead. */
export const osdNoticeRoom = 240;

/** niri's transform, as displays.ts spells it → clockwise quarter turns of the device, and a picture mirrored left to right. */
const turns: Readonly<Record<string, { readonly quarter: 0 | 1 | 2 | 3; readonly flipped: boolean }>> = {
  normal: { quarter: 0, flipped: false },
  "90": { quarter: 1, flipped: false },
  "180": { quarter: 2, flipped: false },
  "270": { quarter: 3, flipped: false },
  flipped: { quarter: 0, flipped: true },
  "flipped-90": { quarter: 1, flipped: true },
  "flipped-180": { quarter: 2, flipped: true },
  "flipped-270": { quarter: 3, flipped: true },
};

/** whether the buttons trade places, so the upper or right one is louder: ../../niri/volume-key/volume-key.c `turned`. */
export function buttonsSwap(transform: string): boolean {
  const t = turns[transform];
  return t !== undefined && (t.quarter === 1 || t.quarter === 2);
}

/** a point of the native landscape screen (0..1 each way, or past it) on the picture drawn there. */
function onPicture(u: number, v: number, transform: string): [number, number] {
  const t = turns[transform]!;
  const [x, y] = t.quarter === 0 ? [u, v] : t.quarter === 1 ? [1 - v, u] : t.quarter === 2 ? [1 - u, 1 - v] : [v, 1 - u];
  return [t.flipped ? 1 - x! : x!, y!];
}

export function onSide(edge: Edge): boolean {
  return edge === "left" || edge === "right";
}

/** the rect that spans `from`..`to` along an edge, `near`..`far` in from it. */
export function edgeRect(out: Size, edge: Edge, from: number, to: number, near: number, far: number): Rect {
  if (edge === "top") return { x: from, y: near, width: to - from, height: far - near };
  if (edge === "bottom") return { x: from, y: out.height - far, width: to - from, height: far - near };
  if (edge === "left") return { x: near, y: from, width: far - near, height: to - from };
  return { x: out.width - far, y: from, width: far - near, height: to - from };
}

/** the open panel: what it may ever cover. */
export function osdBounds(out: Size, p: OsdPlace): Rect {
  const half = osdSize.length / 2 + osdSize.pad;
  return edgeRect(out, p.edge, p.along - half, p.along + half, p.inset, p.inset + osdSize.open);
}

/** where no button is: bottom centre, louder to the right, its shadow (`spill`) `clearance` off the edge. */
export function osdHome(out: Size, spill: number, clearance: number): OsdPlace {
  return { edge: "bottom", along: Math.round(out.width / 2), inset: clearance + spill, louder: 1 };
}

/**
 * at the buttons of an output turned by `transform` ("": not the built-in
 * panel, or not known), clear of `bar` px along its top and of `taken`. it
 * moves along its edge no further than it has to; where that edge has no room,
 * and where the transform and the output's shape disagree (a turn not read
 * back yet), it is at `osdHome`.
 */
export function osdPlace(out: Size, transform: string, buttons: Buttons, bar: number, taken: readonly Rect[], spill: number, clearance: number): OsdPlace {
  const home = osdHome(out, spill, clearance);
  const t = turns[transform];
  if (t === undefined || (t.quarter % 2 === 1) !== out.height > out.width) return home;
  const v = buttons.edge === "top" ? 0 : 1;
  const [x, y] = onPicture(buttons.at, v, transform);
  const [upX, upY] = onPicture(buttons.up === "right" ? 2 : -1, v, transform);
  const side = t.quarter % 2 === 1;
  const edge: Edge = side ? (x < 0.5 ? "left" : "right") : y < 0.5 ? "top" : "bottom";
  const toUp = side ? upY - y : upX - x;
  const louder = toUp > 0 !== buttonsSwap(transform) ? 1 : -1;

  const length = side ? out.height : out.width;
  const half = osdSize.length / 2 + osdSize.pad;
  const inset = edge === "top" && bar > 0 ? bar + osdSize.gap : 0;
  const lo = half + osdSize.gap;
  const hi = length - lo;
  const at = Math.round(Math.min(Math.max((side ? y : x) * length, lo), hi));
  const blocks = taken.map((r) => inflate(r, spill + osdSize.gap)).concat(bar > 0 && edge !== "top" ? [inflate({ x: 0, y: 0, width: out.width, height: bar }, osdSize.gap)] : []);
  // its place, and flush with either end of what is in its way.
  const spots = [at];
  for (const b of blocks) {
    const from = side ? b.y : b.x;
    spots.push(Math.floor(from - half), Math.ceil(from + (side ? b.height : b.width) + half));
  }
  const place = (along: number): OsdPlace => ({ edge, along, inset, louder });
  const clear = spots.filter((s) => {
    const r = osdBounds(out, place(s));
    return s >= lo && s <= hi && !blocks.some((b) => intersects(b, r));
  });
  if (clear.length === 0) return home;
  return place(clear.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a)));
}

/**
 * whether it can stay at `p`: under `bar`, and its shadow (`spill`) still a gap
 * off `taken`. any nearer and a notice stack stops short of it (surfaces.ts
 * stackMaxHeight), down to nothing when the bar goes.
 */
export function osdClear(out: Size, p: OsdPlace, bar: number, taken: readonly Rect[], spill: number): boolean {
  const bounds = osdBounds(out, p);
  const kept = inflate(bounds, spill + osdSize.gap);
  return bounds.y >= bar && !taken.some((r) => intersects(r, kept));
}

/**
 * its outline `open` of the way (0 the slider alone, 1 the panel; a spring may
 * overshoot), with each corner's radius. from the bezel it hangs, square
 * there, `over` px past the edge so no rim shows, black at the edge by `black`.
 */
export function osdOutline(out: Size, p: OsdPlace, open: number): { rect: Rect; radii: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number }; over: number; black: number } {
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const part = Math.min(Math.max(open, 0), 1);
  const hangs = p.inset === 0;
  const near = p.inset + mix(osdSize.gap, hangs ? -osdSize.gap : 0, part);
  const far = p.inset + mix(osdSize.gap + osdSize.rest, osdSize.open, open);
  const half = osdSize.length / 2 + mix(0, osdSize.pad, open);
  const inner = mix(osdSize.rest / 2, 20, part);
  const outer = hangs ? mix(osdSize.rest / 2, 0, part) : inner;
  const r = (a: Edge, b: Edge) => (p.edge === a || p.edge === b ? outer : inner);
  return {
    rect: edgeRect(out, p.edge, p.along - half, p.along + half, near, far),
    radii: { topLeft: r("top", "left"), topRight: r("top", "right"), bottomRight: r("bottom", "right"), bottomLeft: r("bottom", "left") },
    over: Math.max(-near, 0),
    black: hangs ? part : 0,
  };
}

/**
 * Keep a single tile over the whole opening, including 8% overshoot. A
 * hanging exit only moves toward its edge. Retargets can overshoot further:
 * grow with the actual spring, or fall back on undershoot (a shrinking
 * capsule's two sides can meet in the shader's gradient stencil).
 */
export function osdSamples(out: Size, place: OsdPlace, open: number): Rect | null {
  if (open < 0) return null;
  const panel = osdOutline(out, place, Math.max(open, 1.08)).rect;
  // The unmerged lens samples inward (Snell) and outward (Fresnel).
  // See the sampling bounds in osd.test.ts. No blur or mipmaps.
  return inflate(panel, 80);
}

/** the slider's middle on the output, and its clockwise turn: it draws louder to the right. */
export function osdSlider(out: Size, p: OsdPlace): { x: number; y: number; turn: 0 | 90 | 180 | -90 } {
  const depth = p.inset + osdSize.gap + osdSize.rest / 2;
  const c = edgeRect(out, p.edge, p.along, p.along, depth, depth);
  return { x: c.x, y: c.y, turn: onSide(p.edge) ? (p.louder > 0 ? 90 : -90) : p.louder > 0 ? 0 : 180 };
}

/** what takes a finger: 44 px around the slider or the open panel, without the edge's own strip (EdgeStrips.qml). */
export function osdHit(out: Size, p: OsdPlace, open: boolean): Rect {
  const half = osdSize.length / 2 + (open ? osdSize.pad : 0);
  const near = p.inset === 0 ? osdSize.gap : p.inset;
  return edgeRect(out, p.edge, p.along - half, p.along + half, near, p.inset + (open ? osdSize.open : osdSize.gap + 44));
}

/**
 * what a mapped notice stack takes from it: the column down from `top`, as far
 * as it keeps when the OSD is below it (surfaces.ts stackMaxHeight).
 */
export function noticeColumn(x: number, top: number, width: number): Rect {
  return { x, y: top, width, height: osdNoticeRoom };
}
