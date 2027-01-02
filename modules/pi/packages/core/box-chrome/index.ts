/**
 * box-chrome — shared box-drawing primitives for open and closed frames.
 *
 * "open" (tool output style):   ╭─[header] / │ content / ╰────
 * "closed" (overlay style):     ╭─[header]──╮ / │content│ / ╰──footer──╯
 *
 * only concern is layout chrome. callers own content rendering,
 * truncation, and interactivity. styling is injected via BoxChromeStyle
 * so both raw ANSI (box-format) and theme functions (palette) work.
 */

export type BoxChromeVariant = "open" | "closed";

export type BoxChromeStyle = { dim: (s: string) => string };

export type MeasuredText = { text: string; width: number };

export function boxRow(args: {
  variant: BoxChromeVariant;
  style: BoxChromeStyle;
  inner: string;
}): string {
  const { variant, style, inner } = args;
  return variant === "closed"
    ? style.dim("│") + inner + style.dim("│")
    : style.dim("│ ") + inner;
}

/**
 * Border line with left AND right labels, separated by ─ fill.
 * Used by the editor for: ╭─ left ──── right ─╮ / ╰─ left ──── right ─╯
 *
 * Always renders a ─ after the left corner and before the right corner
 * (the "edge dashes"), so labels never touch the corners directly.
 * innerWidth is the space between the two corner characters.
 */
export function boxBorderLR(args: {
  corner: { left: string; right: string };
  style: BoxChromeStyle;
  innerWidth: number;
  left?: MeasuredText;
  right?: MeasuredText;
}): string {
  const { corner, style, innerWidth, left, right } = args;
  const leftW = left?.width ?? 0;
  const rightW = right?.width ?? 0;

  // budget: innerWidth minus 2 edge dashes minus label widths
  const fill = innerWidth - 2 - leftW - rightW;
  if (fill < 0) {
    // overflow — plain dashed line
    return style.dim(
      corner.left + "─".repeat(Math.max(0, innerWidth)) + corner.right,
    );
  }

  return (
    style.dim(corner.left + "─") +
    (left ? left.text : "") +
    style.dim("─".repeat(fill)) +
    (right ? right.text : "") +
    style.dim("─" + corner.right)
  );
}

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  // identity style for testing raw output
  const identity = { dim: (s: string) => s };

  describe("boxRow", () => {
    it("open variant", () => {
      expect(boxRow({ variant: "open", style: identity, inner: "text" })).toBe(
        "│ text",
      );
    });

    it("closed variant", () => {
      expect(
        boxRow({ variant: "closed", style: identity, inner: "text" }),
      ).toBe("│text│");
    });
  });

  describe("boxBorderLR", () => {
    it("no labels", () => {
      expect(
        boxBorderLR({
          corner: { left: "╭", right: "╮" },
          style: identity,
          innerWidth: 6,
        }),
      ).toBe("╭──────╮");
    });

    it("left label only", () => {
      expect(
        boxBorderLR({
          corner: { left: "╭", right: "╮" },
          style: identity,
          innerWidth: 10,
          left: { text: "L", width: 1 },
        }),
      ).toBe("╭─L────────╮");
    });

    it("right label only", () => {
      expect(
        boxBorderLR({
          corner: { left: "╭", right: "╮" },
          style: identity,
          innerWidth: 10,
          right: { text: "R", width: 1 },
        }),
      ).toBe("╭────────R─╮");
    });

    it("both labels", () => {
      expect(
        boxBorderLR({
          corner: { left: "╭", right: "╮" },
          style: identity,
          innerWidth: 12,
          left: { text: "L", width: 1 },
          right: { text: "R", width: 1 },
        }),
      ).toBe("╭─L────────R─╮");
    });

    it("overflow falls back to plain dashed line", () => {
      expect(
        boxBorderLR({
          corner: { left: "╭", right: "╮" },
          style: identity,
          innerWidth: 4,
          left: { text: "LONG", width: 4 },
          right: { text: "X", width: 1 },
        }),
      ).toBe("╭────╮");
    });
  });
}
