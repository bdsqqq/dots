/**
 * reads an SF Symbol as Apple stores it (see extract.swift): an SVG with one
 * <path> per layer, and css rules carrying each layer's hierarchy level,
 * variable-value threshold and knockout flag. Symbol.qml draws the result
 * with QtQuick Shapes, so it stays vector and each layer can move on its own.
 *
 * pure, so qml runs the same code the tests do: build.ts bundles this file as
 * SymbolLogic.js. keep to syntax qml's engine runs (no object spread, no
 * named regex groups, no matchAll).
 */

export type Box = { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };

export type Layer = {
  /** svg path data, in the template's units (y grows down, baseline at 0). */
  readonly d: string;
  /** 0 primary, 1 secondary, 2 tertiary. */
  readonly level: number;
  /** variable value from which the layer lights up; null when it isn't variable. */
  readonly threshold: number | null;
  /** 0 for shapes that only cut (the gap around a slash). */
  readonly opacity: number;
  /**
   * cuts everything painted before it, then paints itself (unless its opacity
   * is 0): the gap around a slash, or a battery outline over its fill.
   */
  readonly clearBehind: boolean;
  readonly tags: readonly string[];
  readonly box: Box;
};

export type SymbolData = {
  /** ink size at the template's 13pt small scale, in pt. */
  readonly width: number;
  readonly height: number;
  /** path units to pt, then offset: the template's matrix(scale 0 0 scale tx ty). */
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
  /** in paint order. */
  readonly layers: readonly Layer[];
};

/** the template's size: its viewBox is the ink at 13pt, small scale. */
export const templatePointSize = 13;

/**
 * how much bigger each optical scale draws than the small template, measured
 * from AppKit's outlines on macOS 27 (wifi, speaker, sun agree to 3 digits).
 * the real medium/large masters also differ slightly in shape; scaling the
 * small master is the approximation.
 */
export function scaleFactor(scale: string): number {
  if (scale === "small") return 1;
  if (scale === "large") return 1.6289;
  return 1.2691;
}

/** AppKit's hierarchical opacities, measured on macOS 27: primary, secondary, tertiary. */
export const levelOpacity: readonly number[] = [1, 0.5, 0.3];
/** variable layers the value hasn't reached yet (measured the same way). */
export const unlitOpacity = 0.3;

const levelNames: Readonly<Record<string, number>> = { primary: 0, secondary: 1, tertiary: 2 };

function fail(message: string): never {
  throw new Error(`sf symbol: ${message}`);
}

function numbers(text: string): number[] {
  return text.trim().split(/[\s,]+/).map(Number);
}

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  const pattern = /([\w:-]+)="([^"]*)"/g;
  for (let match = pattern.exec(tag); match; match = pattern.exec(tag)) found[match[1] ?? ""] = match[2] ?? "";
  return found;
}

/** `.class{prop:value;...}` rules. Apple's class names contain a colon (`hierarchical-0:primary`). */
function cssRules(svg: string): Record<string, Record<string, string>> {
  const style = /<style>([\s\S]*?)<\/style>/.exec(svg);
  const rules: Record<string, Record<string, string>> = {};
  const pattern = /\.([^{\s]+)\{([^}]*)\}/g;
  const css = style ? (style[1] ?? "") : "";
  for (let match = pattern.exec(css); match; match = pattern.exec(css)) {
    const props: Record<string, string> = {};
    for (const declaration of (match[2] ?? "").split(";")) {
      const colon = declaration.indexOf(":");
      if (colon > 0) props[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
    rules[match[1] ?? ""] = props;
  }
  return rules;
}

const argCounts: Readonly<Record<string, number>> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, z: 0 };

/**
 * bounds of every point a path passes through, control points included: a
 * box that's never too small, which is all the draw-on reveal needs.
 */
export function pathBox(d: string): Box {
  const tokens = d.match(/[a-df-zA-DF-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const visit = (px: number, py: number): void => {
    x0 = Math.min(x0, px);
    y0 = Math.min(y0, py);
    x1 = Math.max(x1, px);
    y1 = Math.max(y1, py);
  };
  let command = "";
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i] ?? "";
    if (/[a-zA-Z]/.test(token)) {
      command = token;
      i++;
    }
    const kind = command.toLowerCase();
    const count = argCounts[kind];
    if (count === undefined) fail(`path command "${command}" isn't supported`);
    if (kind === "z") {
      x = startX;
      y = startY;
      continue;
    }
    const args = tokens.slice(i, i + count).map(Number);
    if (args.length < count) fail("path ends mid-command");
    i += count;
    const relative = command === kind;
    if (kind === "h") x = (relative ? x : 0) + (args[0] ?? 0);
    else if (kind === "v") y = (relative ? y : 0) + (args[0] ?? 0);
    else {
      for (let k = 0; k + 1 < args.length; k += 2) {
        visit((relative ? x : 0) + (args[k] ?? 0), (relative ? y : 0) + (args[k + 1] ?? 0));
      }
      x = (relative ? x : 0) + (args[count - 2] ?? 0);
      y = (relative ? y : 0) + (args[count - 1] ?? 0);
    }
    visit(x, y);
    if (kind === "m") {
      startX = x;
      startY = y;
      // coordinates after a moveto are implicit linetos.
      command = relative ? "l" : "L";
    }
  }
  if (x0 === Infinity) fail("empty path");
  return { x0, y0, x1, y1 };
}

export function parseSymbol(svg: string): SymbolData {
  const viewBox = /viewBox="([^"]+)"/.exec(svg);
  if (!viewBox) fail("no viewBox");
  const [, , width, height] = numbers(viewBox[1] ?? "");
  const group = /<g id="s" transform="matrix\(([^)]+)\)"/.exec(svg);
  if (!group) fail('no <g id="s"> layer group');
  const [scale, skewY, skewX, scaleY, tx, ty] = numbers(group[1] ?? "");
  if (skewY !== 0 || skewX !== 0 || scale !== scaleY) fail("the layer group isn't a plain uniform scale");

  const rules = cssRules(svg);
  const layers: Layer[] = [];
  const pathPattern = /<path\b[^>]*>/g;
  for (let match = pathPattern.exec(svg); match; match = pathPattern.exec(svg)) {
    const attrs = attributes(match[0]);
    // unannotated paths (battery's body) are plain primary shapes, as AppKit draws them.
    const hierarchical = (attrs["class"] ?? "").split(/\s+/).find((name) => name.indexOf("hierarchical-") === 0) ?? "";
    const rule = rules[hierarchical] ?? {};
    const level = hierarchical ? levelNames[hierarchical.slice(hierarchical.indexOf(":") + 1)] : 0;
    if (level === undefined) fail(`unknown hierarchy level in ${hierarchical}`);
    const threshold = rule["-sfsymbols-variable-threshold"];
    // only the hierarchical rule counts: a path's own opacity attribute is for
    // monochrome, where power.circle.fill's glyph is a hole in the circle.
    const opacity = rule["opacity"];
    const d = attrs["d"] ?? "";
    layers.push({
      d,
      level,
      threshold: threshold === undefined ? null : Number(threshold),
      opacity: opacity === undefined ? 1 : Number(opacity),
      clearBehind: rule["-sfsymbols-clear-behind"] === "true",
      tags: (rule["-sfsymbols-layer-tags"] ?? "").split(/\s+/).filter((tag) => tag.length > 0),
      box: pathBox(d),
    });
  }
  if (layers.length === 0) fail("no layers");
  const parsed: SymbolData = {
    width: width ?? 0,
    height: height ?? 0,
    scale: scale ?? 1,
    tx: tx ?? 0,
    ty: ty ?? 0,
    layers,
  };
  return parsed;
}

/**
 * opacity of a layer before the colour: its hierarchy level, or for variable
 * layers whether the value reached them. matches AppKit: lit layers draw at
 * full strength whatever their level, and a value of 0 lights nothing.
 * a negative value means the symbol isn't showing a value.
 */
export function layerOpacity(layer: Layer, value: number): number {
  if (value >= 0 && layer.threshold !== null) return value > 0 && value >= layer.threshold ? 1 : unlitOpacity;
  return levelOpacity[layer.level] ?? 1;
}

/** a shape the renderer paints: not a pure cutout. */
export function painted(layer: Layer): boolean {
  return layer.opacity > 0;
}


const parsed: Record<string, SymbolData> = {};

/** parses each symbol once per shell: every Symbol.qml shares this library's state. */
export function loadSymbol(name: string, read: () => string): SymbolData {
  const hit = parsed[name];
  if (hit) return hit;
  const symbol = parseSymbol(read());
  parsed[name] = symbol;
  return symbol;
}

/** css cubic-bezier(x1, y1, x2, y2) at progress x in [0, 1]. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const at = (a: number, b: number, t: number): number => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
  // x(t) is monotonic for 0 <= x1, x2 <= 1: bisect for the t that gives x.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 30; step++) {
    const mid = (low + high) / 2;
    if (at(x1, x2, mid) < x) low = mid;
    else high = mid;
  }
  return at(y1, y2, (low + high) / 2);
}

function span(seconds: number, start: number, length: number): number {
  return Math.min(1, Math.max(0, (seconds - start) / length));
}

/**
 * replacing one symbol with another, in seconds. apple's replace recipe (as
 * read out of the SF Symbols app by
 * https://github.com/cosmictaserdev-creator/Jetpack_SF_Symbols/blob/main/ANIMATION.md):
 * the old layers shrink to 0.5x and fade over 0.25 s on (0.75, 0, 0.8, 1), the
 * new ones grow in from 0.5x over 0.25 s on (0.2, 0, 0.25, 1). layers both
 * symbols share slide to their new place over the whole change instead.
 */
export const replaceSeconds = 0.45;

export function outgoing(seconds: number): number {
  return 1 - cubicBezier(0.75, 0, 0.8, 1, span(seconds, 0, 0.25));
}

export function incoming(seconds: number): number {
  return cubicBezier(0.2, 0, 0.25, 1, span(seconds, 0.15, 0.3));
}

export function sliding(seconds: number): number {
  return cubicBezier(0.2, 0, 0.25, 1, span(seconds, 0, replaceSeconds));
}

/** one layer placed in a Symbol.qml frame, in px. */
export type LayerPlan = {
  readonly layer: Layer;
  /** where the path's origin goes, and the path-units-to-px scale. */
  readonly x: number;
  readonly y: number;
  readonly pathScale: number;
  readonly box: Box;
  readonly cx: number;
  readonly cy: number;
  /** the previous symbol's matching layer this one slides from, or null. */
  readonly from: { readonly layer: Layer; readonly cx: number; readonly cy: number } | null;
};

export type Plan = { readonly incoming: readonly LayerPlan[]; readonly outgoing: readonly LayerPlan[] };

/** where `symbol`'s paths go, all of them, centred in a frame of `width` x `height` px at `unit` px per pt. */
export function placePaths(symbol: SymbolData | null, unit: number, width: number, height: number): { readonly x: number; readonly y: number; readonly pathScale: number } {
  if (!symbol) return { x: 0, y: 0, pathScale: 1 };
  return {
    x: (width - symbol.width * unit) / 2 + symbol.tx * unit,
    y: (height - symbol.height * unit) / 2 + symbol.ty * unit,
    pathScale: symbol.scale * unit,
  };
}

/** every layer of `symbol`, centred in a frame of `width` x `height` px at `unit` px per pt. */
export function placeLayers(symbol: SymbolData, unit: number, width: number, height: number): LayerPlan[] {
  const originX = (width - symbol.width * unit) / 2;
  const originY = (height - symbol.height * unit) / 2;
  const { x, y, pathScale } = placePaths(symbol, unit, width, height);
  return symbol.layers.map((layer) => {
    const pt = layerBox(symbol, layer);
    const box = {
      x0: originX + pt.x0 * unit,
      y0: originY + pt.y0 * unit,
      x1: originX + pt.x1 * unit,
      y1: originY + pt.y1 * unit,
    };
    return {
      layer,
      x,
      y,
      pathScale,
      box,
      cx: (box.x0 + box.x1) / 2,
      cy: (box.y0 + box.y1) / 2,
      from: null,
    };
  });
}

/**
 * what Symbol.qml draws: the current symbol's layers, and while replacing,
 * the previous symbol's layers that have no partner in the new one.
 */
export function plan(current: SymbolData | null, previous: SymbolData | null, unit: number, width: number, height: number): Plan {
  if (!current) return { incoming: [], outgoing: [] };
  const incoming = placeLayers(current, unit, width, height);
  if (!previous) return { incoming, outgoing: [] };
  const old = placeLayers(previous, unit, width, height);
  const pairs = partners(previous, current);
  return {
    incoming: incoming.map((placed, index) => {
      const source = old[pairs[index] ?? -1];
      if (!source) return placed;
      return {
        layer: placed.layer,
        x: placed.x,
        y: placed.y,
        pathScale: placed.pathScale,
        box: placed.box,
        cx: placed.cx,
        cy: placed.cy,
        from: { layer: source.layer, cx: source.cx, cy: source.cy },
      };
    }),
    outgoing: old.filter((placed, index) => painted(placed.layer) && pairs.indexOf(index) < 0),
  };
}

/**
 * how Symbol.qml paints a symbol: runs of painted layers, each drawn through
 * one mask made of the clear-behind layers after it. a slash's invisible
 * cutter makes the gap around the slash; a battery's outline cuts its fill so
 * the two never overlap.
 */
export type DrawGroup = { readonly painted: readonly LayerPlan[]; readonly cutters: readonly LayerPlan[] };

export function drawGroups(placed: readonly LayerPlan[]): DrawGroup[] {
  const groups: { painted: LayerPlan[]; cutters: LayerPlan[] }[] = [];
  placed.forEach((item, index) => {
    if (!painted(item.layer)) return;
    const cutters = placed.filter((later, laterIndex) => laterIndex > index && later.layer.clearBehind);
    const last = groups[groups.length - 1];
    const same = last && last.cutters.length === cutters.length && last.cutters.every((cutter, i) => cutter === cutters[i]);
    if (last && same) last.painted.push(item);
    else groups.push({ painted: [item], cutters });
  });
  return groups;
}

const resting: { symbol: SymbolData; groups: { painted: Layer[]; cutters: Layer[] }[] }[] = [];

/** `drawGroups` of a symbol at rest: the same at any size, so worked out once. */
export function stillGroups(symbol: SymbolData): { readonly painted: readonly Layer[]; readonly cutters: readonly Layer[] }[] {
  const hit = resting.find((entry) => entry.symbol === symbol);
  if (hit) return hit.groups;
  const layers = (placed: readonly LayerPlan[]): Layer[] => placed.map((item) => item.layer);
  const groups = drawGroups(placeLayers(symbol, 1, 0, 0)).map((group) => ({ painted: layers(group.painted), cutters: layers(group.cutters) }));
  resting.push({ symbol, groups });
  return groups;
}

/** a change of value that lights or dims a layer. */
export function valueShows(symbol: SymbolData, from: number, to: number): boolean {
  return symbol.layers.some((layer) => painted(layer) && layerOpacity(layer, from) !== layerOpacity(layer, to));
}

/**
 * a layer's opacity mid-replace: a layer that slides over from the previous
 * symbol eases from its old level (the speaker is secondary under a slash,
 * primary beside the waves) instead of jumping.
 */
export function placedOpacity(placed: LayerPlan, value: number, slide: number): number {
  const target = layerOpacity(placed.layer, value);
  if (!placed.from) return target;
  const start = layerOpacity(placed.from.layer, value);
  return start + (target - start) * slide;
}

/** slashes draw along their length when they appear (apple's Draw On); other layers scale and fade. */
export function drawsOn(layer: Layer): boolean {
  return layer.tags.indexOf("_slash") >= 0;
}

/** a layer's box in pt, at the template size. */
export function layerBox(symbol: SymbolData, layer: Layer): Box {
  return {
    x0: layer.box.x0 * symbol.scale + symbol.tx,
    y0: layer.box.y0 * symbol.scale + symbol.ty,
    x1: layer.box.x1 * symbol.scale + symbol.tx,
    y1: layer.box.y1 * symbol.scale + symbol.ty,
  };
}

function sameSize(a: Box, b: Box): boolean {
  const close = (x: number, y: number): boolean => Math.abs(x - y) <= 0.03 * Math.max(Math.abs(x), Math.abs(y), 1);
  return close(a.x1 - a.x0, b.x1 - b.x0) && close(a.y1 - a.y0, b.y1 - b.y0);
}

/**
 * for each layer of `to`, the index of the matching layer in `from`, or -1.
 * the speaker in speaker.wave.3.fill and speaker.slash.fill is the same
 * shape at a different spot, so it slides across a change instead of being
 * replaced: what apple calls magic replace. apple writes those paths
 * differently, so layers match by size (within 3%), not by path data.
 */
export function partners(from: SymbolData, to: SymbolData): number[] {
  const taken: boolean[] = [];
  return to.layers.map((layer) => {
    if (!painted(layer)) return -1;
    const box = layerBox(to, layer);
    const index = from.layers.findIndex(
      (candidate, i) => !taken[i] && painted(candidate) && sameSize(layerBox(from, candidate), box),
    );
    if (index >= 0) taken[index] = true;
    return index;
  });
}
