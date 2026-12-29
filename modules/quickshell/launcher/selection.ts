/**
 * what happens to the selection and the scroll position when the launcher's
 * rows are recomputed. the qml only measures (is the selection sharp, is the
 * list moving) and performs the plan.
 *
 * only something the user did scrolls: a new query, reopening, entering or
 * leaving a step, keyboard navigation. a passive refresh (a provider like
 * audio-sinks or the app list changing) never interrupts a flick (it waits for
 * the movement to end) or moves a list the user scrolled away from the
 * selection: it keeps contentY, and only keeps the selection in view if it
 * already was. identical rows keep the model, so delegates aren't rebuilt.
 */
import type { Result } from "./results.ts";

/** why the rows are being settled. */
export type Change = "query" | "reopen" | "step" | "navigate" | "refresh";

export type Settle = {
  readonly change: Change;
  /** the rows on screen now. */
  readonly shown: readonly Result[];
  /** the rows just computed. */
  readonly next: readonly Result[];
  /** the selection, an index into `shown`. */
  readonly index: number;
  /** "navigate" only: rows to move the selection by, applied in `next`. */
  readonly delta?: number;
  /** the selected row was wholly in the sharp area before this change. */
  readonly selectionInView: boolean;
  /** a flick or drag is in progress. */
  readonly moving: boolean;
};

export type Settled = {
  readonly index: number;
  /** replace the list's model; false keeps delegates and contentY untouched. */
  readonly replace: boolean;
  /** "reveal" scrolls the selection into the sharp area; "keep" leaves contentY. */
  readonly scroll: "reveal" | "keep";
  /** a refresh mid-flick waits for the movement to end; nothing else changes. */
  readonly defer: boolean;
};

/** same rows, same order, same content: nothing on screen would change. */
export function sameRows(a: readonly Result[], b: readonly Result[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    // a catalog hands out the same objects; most others differ by key.
    if (x !== y && (x.key !== y.key || JSON.stringify(x) !== JSON.stringify(y))) return false;
  }
  return true;
}

function clampIndex(index: number, count: number): number {
  return Math.max(0, Math.min(index, count - 1));
}

export function settle(s: Settle): Settled {
  const replace = !sameRows(s.shown, s.next);
  switch (s.change) {
    case "query":
    case "reopen":
    case "step":
      return { index: 0, replace, scroll: "reveal", defer: false };
    case "navigate": {
      // a pending refresh may have moved the selected row: find it in the new
      // rows first, then step from there.
      const key = s.shown[s.index]?.key;
      const at = key === undefined ? -1 : s.next.findIndex((row) => row.key === key);
      const from = at >= 0 ? at : clampIndex(s.index, s.next.length);
      return { index: clampIndex(from + (s.delta ?? 0), s.next.length), replace, scroll: "reveal", defer: false };
    }
    case "refresh": {
      if (!replace) return { index: clampIndex(s.index, s.next.length), replace, scroll: "keep", defer: false };
      if (s.moving) return { index: s.index, replace: false, scroll: "keep", defer: true };
      // follow the selected row if it survived, else clamp where it was.
      const key = s.shown[s.index]?.key;
      const moved = key === undefined ? -1 : s.next.findIndex((row) => row.key === key);
      const index = moved >= 0 ? moved : clampIndex(s.index, s.next.length);
      return { index, replace, scroll: s.selectionInView ? "reveal" : "keep", defer: false };
    }
  }
}
