/**
 * the droplet that opens the launcher: a black bead pulled out of the top
 * bezel under the finger, which tears off and becomes the panel. Launcher.qml
 * calls these through LauncherLogic.js (build.ts); droplet.test.ts pins them;
 * ../primitives/shaders/liquidglass.frag mirrors `dropField`. see ../docs/FLUID.md
 * "the droplet". its outline is fitted to siri's on an ipad, row by row.
 *
 * two springs drive it: `position`, the finger's depth over `dropTravel`
 * (primitives/Slide.qml), and `m`, 0 a drop, 1 the panel (controlcenter/goo.ts
 * gooFrame between their rects). all lengths are logical px on the output.
 */

/** the finger's depth at which the drop tears off. */
export const dropTravel = 100;
/** torn off, it is taken back above this position: under 1, so it can't flicker at the threshold. */
export const dropBack = 0.75;
/** the panel's travel per position past 1: about 1:1 with the finger right after the tear (edge.ts edgePosition slows it by .55). */
const floatRate = 177;
/** and the furthest it goes. */
const floatMax = 72;

function dropSmooth(t: number): number {
  const u = Math.min(Math.max(t, 0), 1);
  return u * u * (3 - 2 * u);
}

/** whether the drop is off the bezel. `held`: a finger has it; let go, it goes where the shell wants it. */
export function dropTorn(torn: boolean, open: boolean, held: boolean, position: number): boolean {
  if (!open || !held) return open;
  return position >= (torn ? dropBack : 1);
}

/** the position a release must reach, projected, to open. */
export function dropOpenFrom(torn: boolean): number {
  return torn ? dropBack : 1;
}

/** how far the panel hangs from its place on its way home or back into the drop, px. 0 at position 1. under a finger past that it stretches instead (Launcher.qml `hangs`). */
export function dropFloat(position: number): number {
  const x = (position - 1) * floatRate;
  const over = Math.abs(x);
  return Math.sign(x) * (1 - 1 / (over / floatMax + 1)) * floatMax;
}

/** the drop's radius: what grows is how much of it is out. */
const dropRadius = 51;

/** how far the waist has formed, 0..1: none until the drop's centre is 62px down. */
function dropWaist(down: number): number {
  const t = Math.min(Math.max((down - 62) / (dropTravel - 62), 0), 1);
  return t * t;
}

/** the drop with the finger `d` px deep: centre y and radius. at 0 it is wholly behind the bezel; its centre is under the finger as it tears off, and the finger is on it all along. */
export function dropBlob(d: number): { readonly y: number; readonly r: number } {
  const behind = 1 - Math.min(d / dropTravel, 1);
  const y = d - (dropRadius + 2) * behind * behind;
  // the neck joining it swells it by about that much.
  return { y, r: dropRadius - 4.5 * dropWaist(y) };
}

/** what liquidglass.frag draws with the panel (LiquidGlass.qml `pour`). */
export type Drop = {
  /** where the neck meets the bezel. */
  readonly root: number;
  /** the drop, or the top of the panel it is turning into. */
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** the neck's half width; -1, it is gone: a line of none would still draw a hair. */
  readonly neck: number;
  /** how far the neck has gone back to both ends, 0..1. */
  readonly tear: number;
  /** smooth-min k where they meet the bezel, and the neck the drop. */
  readonly foot: number;
  readonly shoulder: number;
  /** px its foot trails it along the bezel, signed the way it goes: only an edge's bead has one (../primitives/NavigationBlob.qml). */
  readonly lean?: number;
};

/**
 * the drawing for a finger `d` px deep, with the morph at `m` and the panel's
 * top cap at (x, y, r). the neck is as wide as the drop, so there is none to
 * see, until the drop's centre is 62px down; it lets go while still over half
 * as wide, and held past that (no capture yet) it thins no further.
 */
export function dropShape(d: number, m: number, root: number, x: number, y: number, r: number): Drop {
  const down = dropBlob(d).y;
  const out = Math.min(Math.max((down + dropRadius + 2) / 105, 0), 1);
  const waist = dropWaist(down);
  // as its ends draw away from the middle they no longer widen it.
  const past = dropSmooth((d - dropTravel) / 30);
  const tear = dropSmooth(m / 0.45);
  return {
    root, x, y, r, tear,
    neck: (Math.min(dropRadius, dropRadius + down) - 31 * waist + 9.5 * past + 1) * (1 - tear) - 1,
    foot: 57 * out * (2 - out) * (1 - tear),
    shoulder: (60 * waist - 14 * past) * (1 - tear),
  };
}

/** the finger's depth at which the drop is `tip` px tall: past where the launcher's lets go, as much deeper. */
function dropFor(tip: number): number {
  const last = dropBlob(dropTravel);
  if (tip >= last.y + last.r) return dropTravel + tip - last.y - last.r;
  let lo = -60;
  let hi = dropTravel;
  for (let i = 0; i < 40; i++) {
    const d = (lo + hi) / 2;
    const b = dropBlob(d);
    if (b.y + b.r < tip) lo = d;
    else hi = d;
  }
  return lo;
}

/** the drop hanging at `x`, `tip` px tall, for what has its own rule for how tall. */
export function dropTall(tip: number, x: number): Drop {
  const d = dropFor(tip);
  const b = dropBlob(d);
  return dropShape(d, 0, x, x, b.y, b.r);
}

/** the share of its lean a layer `y` px from the bezel has: all of it there, none at the drop's far end. */
export function dropLay(y: number, s: Drop): number {
  // not held at the bezel: dropField's slope, measured across it, would jump there.
  const lay = 1 - Math.min(y / Math.max(s.y + s.r, 1), 1);
  return lay * lay;
}

function dropMin(a: number, b: number, k: number): number {
  if (!(k > 0)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.min(a, b) - (h * h) / (4 * k);
}

function dropSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-6 ? Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / len2, 0), 1) : 0;
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

/** the neck and the drop. */
function dropBody(px: number, py: number, s: Drop): number {
  const half = (1 - s.tear) / 2;
  const mx = (s.x - s.root) * half;
  const my = s.y * half;
  const neck = Math.min(dropSegment(px, py, s.root, 0, s.root + mx, my), dropSegment(px, py, s.x, s.y, s.x - mx, s.y - my)) - s.neck;
  return dropMin(neck, Math.hypot(px - s.x, py - s.y) - s.r, s.shoulder);
}

/**
 * the same, leaning: behind the wall that leads, each layer is drawn out towards
 * the foot; ahead of it the flare is pressed against the wall, to
 * flare / (flare + tail) of its width, or it would spread as the back does. the
 * smooth minimum with the bezel takes that back: as drawn, the front hardly moves.
 * one turns into the other over 8px: a corner there is a notch in the outline.
 */
function dropLeant(px: number, py: number, s: Drop, lean: number): number {
  const way = lean < 0 ? -1 : 1;
  const tail = Math.abs(lean) * dropLay(py, s);
  const flare = Math.max(s.foot / 2, 1);
  const wide = 2 * (s.r + s.foot / 2);
  const past = (px - s.x) * way - s.r;
  const back = wide / (wide + tail);
  return dropBody(s.x + way * (s.r + back * past - ((flare + tail) / flare - back) * dropMin(-past, 0, 8)), py, s);
}

/**
 * signed distance to the black, negative inside: the neck, the drop, and the
 * bezel (from 1px off screen, so its edge isn't drawn).
 */
export function dropField(px: number, py: number, s: Drop): number {
  const lean = s.lean ?? 0;
  if (Math.abs(lean) <= 0.01) return dropMin(py + 1, dropBody(px, py, s), s.foot);
  // drawn out it is no distance any more: back to px by its own slope, so rim and bevel keep their width.
  // along the edge it is measured over 12px: wherever the slope jumps, the outline would.
  const slope = Math.hypot((dropLeant(px + 6, py, s, lean) - dropLeant(px - 6, py, s, lean)) / 12, dropLeant(px, py + 0.5, s, lean) - dropLeant(px, py - 0.5, s, lean));
  // at rest the field isn't divided: it comes in over the first 2px of lean, or the foot jumps as it settles.
  const by = dropSmooth((Math.abs(lean) - 0.01) / 1.99);
  return dropMin(py + 1, dropLeant(px, py, s, lean) / (1 + (Math.max(dropMin(slope, 3, 1), 0.4) - 1) * by), s.foot);
}

/** the veil at the lower edge of one out of the bar's icon: black as it leaves the bar, the panel's own once it is that. */
export function dropVeil(m: number): number {
  return 1 + (dropClear - 1) * dropSmooth(m);
}

/**
 * what is left of the black at the panel's lower edge. .1 at a
 * hanging drop's end, where nothing is written; white ink over a white window
 * needs this much for 4.5:1 on the lowest row, and its muted ink 3:1.
 */
export const dropClear = 0.47;

/**
 * the drop's veil down the output: black as far as `from`, then to `end` over
 * `length` px, the bezel bleed of ../primitives/glass.ts (t^2.5). black at the
 * bezel and see-through below, over the same px however deep it hangs; the
 * waist takes the black further down with it. `seen` 0..1, how much of the
 * capture has come: before it, black. the morph at `m` stretches it over the
 * panel, from `top` down its `height`: the same glass, whatever it holds.
 */
export function dropFade(d: number, m: number, seen: number, top: number, height: number): { readonly from: number; readonly length: number; readonly end: number } {
  const down = Math.min(Math.max((dropBlob(d).y - 60) / 35, 0), 1);
  const s = dropSmooth(m);
  const from = 32 * down;
  const length = 97 + 13 * down;
  const end = 1 - 0.9 * Math.min(Math.max(seen, 0), 1);
  return { from: from + (top - from) * s, length: length + (height - length) * s, end: end + (dropClear - end) * s };
}

/** a dismissed panel leaves on this: 5% left after 60ms, 1% after 85, still at 135. */
export const dropExit = { omega: 80, zeta: 1 };

/** the panel's shadow: none until the neck has gone, or the bezel would cast one. */
export function dropShadow(m: number): number {
  return dropSmooth((m - 0.45) / 0.55);
}

/** the panel's ink: none before the outline has room for it. it follows the morph, so it never runs ahead of it. */
export function dropInk(m: number): number {
  return dropSmooth((m - 0.4) / 0.5);
}

export type Place = { readonly x: number; readonly y: number; readonly maxHeight: number };

/** the panel's place out of the drop that tore off at `x`: around it and down from its top, `gap` px off the output's edges. */
export function dropPlace(x: number, screenWidth: number, screenHeight: number, width: number, gap: number): Place {
  const drop = dropBlob(dropTravel);
  const y = Math.round(drop.y - drop.r);
  return {
    x: Math.round(Math.max(gap, Math.min(x - width / 2, screenWidth - width - gap))),
    y,
    maxHeight: Math.min(screenHeight - y - gap, 480),
  };
}

/** the panel's place when a control in the bar opened it: from its left edge, `top` px down, `gap` px off the output's edges. */
export function iconPlace(from: number, top: number, screenWidth: number, screenHeight: number, width: number, gap: number): Place {
  return {
    x: Math.max(gap, Math.min(from, screenWidth - width - gap)),
    y: top + gap,
    maxHeight: Math.min(screenHeight - top - gap * 2, 480),
  };
}
