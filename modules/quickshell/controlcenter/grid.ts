/**
 * the control center's grid: where its five tiles sit, from the panel's width
 * and each tile's content height. see ../docs/MATERIAL.md, "control center ·
 * 1280×800 landscape".
 *
 * four 88px columns, 12px gaps, 16px outer padding: 420 wide, right-aligned
 * by the window. top left a 2×2 connectivity tile; top right two 2×1 pills
 * (output, battery) stacked; below, 4×1 display and sound slider cards. a
 * screen narrower than 420 gets two columns of whatever width fits, and every
 * tile spans both (all five are at least two columns wide).
 *
 * a tile is at least its span in rows; inline detail (an open accordion)
 * grows it downward, and whatever sits below moves down with it. the gaps
 * stay open: no slab joins the tiles.
 */

export const column = 88;
export const row = 88;
export const gap = 12;
export const padding = 16;
/** four columns and their gaps, plus the padding on both sides: 420. */
export const fullWidth = column * 4 + gap * 3 + padding * 2;

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** content heights; 0 (or anything under the span) rests at the span. */
export type GridInput = {
  readonly width: number;
  readonly top: number;
  readonly connectivity: number;
  readonly output: number;
  readonly battery: number;
  readonly display: number;
  readonly sound: number;
};

export type GridLayout = {
  readonly columns: 4 | 2;
  readonly connectivity: Rect;
  readonly output: Rect;
  readonly battery: Rect;
  readonly display: Rect;
  readonly sound: Rect;
  /** bottom edge of the last tile plus the bottom padding. */
  readonly height: number;
};

/** the panel's width on a screen: 420, or all of a narrower one. */
export function panelWidth(screenWidth: number): number {
  return Math.max(0, Math.min(screenWidth, fullWidth));
}

/** four columns when the full grid fits, otherwise two. */
export function columnsFor(width: number): 4 | 2 {
  return width >= fullWidth ? 4 : 2;
}

/** a tile spanning `rows` rows: rows × row + the gaps between them. */
export function spanHeight(rows: number): number {
  return rows * row + Math.max(0, rows - 1) * gap;
}

function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

export function layoutGrid(input: GridInput): GridLayout {
  const columns = columnsFor(input.width);
  const inner = Math.max(0, input.width - padding * 2);
  const conn = Math.max(spanHeight(2), input.connectivity);
  const out = Math.max(spanHeight(1), input.output);
  const batt = Math.max(spanHeight(1), input.battery);
  const disp = Math.max(spanHeight(1), input.display);
  const sound = Math.max(spanHeight(1), input.sound);

  if (columns === 4) {
    const half = column * 2 + gap;
    const right = padding + half + gap;
    const connectivity = rect(padding, input.top, half, conn);
    const output = rect(right, input.top, half, out);
    const battery = rect(right, output.y + out + gap, half, batt);
    const below = Math.max(connectivity.y + conn, battery.y + batt) + gap;
    const display = rect(padding, below, inner, disp);
    const soundRect = rect(padding, below + disp + gap, inner, sound);
    return { columns, connectivity, output, battery, display, sound: soundRect, height: soundRect.y + sound + padding };
  }

  // two columns: every tile is at least two wide, so each takes a full row.
  let y = input.top;
  const stack = (height: number): Rect => {
    const r = rect(padding, y, inner, height);
    y += height + gap;
    return r;
  };
  const connectivity = stack(conn);
  const output = stack(out);
  const battery = stack(batt);
  const display = stack(disp);
  const soundRect = stack(sound);
  return { columns, connectivity, output, battery, display, sound: soundRect, height: soundRect.y + sound + padding };
}
