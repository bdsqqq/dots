/**
 * parse.ts against small hand-written symbols in Apple's format, and against
 * the real extracted ones when a private-assets checkout is available
 * (SF_SYMBOLS_DIR, or ~/.local/share/sf-symbols where nix links them).
 *
 *   node --experimental-strip-types --test modules/quickshell/symbols/symbols.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  cubicBezier,
  incoming,
  layerOpacity,
  drawGroups,
  outgoing,
  parseSymbol,
  partners,
  pathBox,
  placedOpacity,
  plan,
  replaceSeconds,
  stillGroups,
  valueShows,
  type SymbolData,
} from "./parse.ts";
import { symbolNames } from "./names.ts";
import { renderLogic } from "./build.ts";

/** a symbol in the shape extract.swift writes: css annotations, one path per layer. */
function svg(layers: readonly { readonly css: string; readonly d: string; readonly extra?: string }[], transform = "matrix(0.01 0 0 0.01 1 9)"): string {
  const style = layers.map((layer, i) => `.hierarchical-${i}:${layer.css}`).join("");
  const paths = layers
    .map((layer, i) => {
      const level = /^(\w+)/.exec(layer.css)?.[1] ?? "primary";
      return `<path class="monochrome-${i} multicolor-${i}:tintColor hierarchical-${i}:${level}" d="${layer.d}"${layer.extra ?? ""}/>`;
    })
    .join("\n");
  return `<svg viewBox="0 0 12 10"><defs><style>.defaults{-sfsymbols-variable-value-mode:color;}${style}</style></defs><g id="s" transform="${transform}">${paths}</g></svg>`;
}

const square = (x: number, size: number): string => `m${x}-${size}h${size}v${size}h-${size}Z`;

const speaker = parseSymbol(
  svg([
    { css: "secondary{-sfsymbols-layer-tags:speaker;-sfsymbols-variable-threshold:0.68;}", d: square(900, 300) },
    { css: "secondary{-sfsymbols-layer-tags:speaker;-sfsymbols-variable-threshold:0.0;}", d: square(500, 300) },
    { css: "primary{-sfsymbols-layer-tags:speaker;}", d: square(0, 400) },
  ]),
);

const muted = parseSymbol(
  svg(
    [
      { css: "secondary{-sfsymbols-layer-tags:speaker;}", d: "m0 0l400 0 0-400-400 0Z" },
      { css: "primary{opacity:0.0;-sfsymbols-clear-behind:true;-sfsymbols-layer-tags:_slash;}", d: square(0, 600), extra: ' opacity="0.0"' },
      { css: "primary{-sfsymbols-layer-tags:_slash;}", d: square(50, 500) },
    ],
    "matrix(0.01 0 0 0.01 3 9)",
  ),
);

test("layers keep their hierarchy level, threshold, cut flags and tags", () => {
  assert.deepEqual(
    speaker.layers.map((layer) => [layer.level, layer.threshold, layer.clearBehind, layer.tags]),
    [
      [1, 0.68, false, ["speaker"]],
      [1, 0, false, ["speaker"]],
      [0, null, false, ["speaker"]],
    ],
  );
  assert.deepEqual([muted.layers[1]?.clearBehind, muted.layers[1]?.opacity], [true, 0]);
  assert.deepEqual([speaker.width, speaker.height, speaker.scale, speaker.tx, speaker.ty], [12, 10, 0.01, 1, 9]);
});

test("path boxes follow relative and absolute commands, h/v and implicit linetos", () => {
  assert.deepEqual(pathBox("m10-20h30v40h-30Z"), { x0: 10, y0: -20, x1: 40, y1: 20 });
  assert.deepEqual(pathBox("M0 0 10 5L-3 2"), { x0: -3, y0: 0, x1: 10, y1: 5 });
  assert.deepEqual(pathBox("m0 0c10 0 10 10 0 10s-10-10 0-10"), { x0: -10, y0: 0, x1: 10, y1: 10 });
  assert.throws(() => pathBox("m0 0a5 5 0 0 1 10 0"), /isn't supported/);
});

test("opacity: hierarchy levels, and variable layers light from their threshold", () => {
  // no value: hierarchy only (AppKit: primary 1, secondary 0.5, tertiary 0.3).
  assert.deepEqual(speaker.layers.map((layer) => layerOpacity(layer, -1)), [0.5, 0.5, 1]);
  // a value: lit layers at full strength, unlit at 0.3; 0 lights nothing.
  assert.deepEqual(speaker.layers.map((layer) => layerOpacity(layer, 0)), [0.3, 0.3, 1]);
  assert.deepEqual(speaker.layers.map((layer) => layerOpacity(layer, 0.5)), [0.3, 1, 1]);
  assert.deepEqual(speaker.layers.map((layer) => layerOpacity(layer, 0.68)), [1, 1, 1]);
});

test("each painted run is cut by the clear-behind layers after it", () => {
  const groups = (symbol: SymbolData): number[][][] =>
    drawGroups(plan(symbol, null, 1, 20, 20).incoming).map((group) => [
      group.painted.map((placed) => symbol.layers.indexOf(placed.layer)),
      group.cutters.map((placed) => symbol.layers.indexOf(placed.layer)),
    ]);
  assert.deepEqual(groups(speaker), [[[0, 1, 2], []]]);
  // the slash's invisible cutter cuts the speaker; the slash itself isn't cut.
  assert.deepEqual(groups(muted), [[[0], [1]], [[2], []]]);
  // a battery: the fill is cut by the outline, which is cut by nothing and paints.
  const battery = parseSymbol(
    svg([
      { css: "secondary{-sfsymbols-clear-behind:true;}", d: square(100, 200) },
      { css: "primary{-sfsymbols-clear-behind:true;}", d: square(0, 400) },
    ]),
  );
  assert.deepEqual(groups(battery), [[[0], [1]], [[1], []]]);
});

test("at rest: the same runs, worked out once, and at most one that nothing cuts, the last", () => {
  for (const symbol of [speaker, muted]) {
    const drawn = drawGroups(plan(symbol, null, 1, 20, 20).incoming);
    const still = stillGroups(symbol);
    assert.deepEqual(still.map((g) => [g.painted, g.cutters]), drawn.map((g) => [g.painted.map((p) => p.layer), g.cutters.map((p) => p.layer)]));
    assert.equal(stillGroups(symbol), still);
    assert.ok(still.every((g, i) => g.cutters.length > 0 || i === still.length - 1));
  }
});

test("a value shows only where it lights or dims a layer", () => {
  assert.equal(valueShows(speaker, 0.5, 0.6), false);
  assert.equal(valueShows(speaker, 0.5, 0.7), true);
  assert.equal(valueShows(speaker, -1, 0.5), true);
  assert.equal(valueShows(muted, 0.1, 0.9), false);
});

test("replace: same-size layers slide across, the rest are replaced", () => {
  // the 400-unit speaker matches across symbols even at another position.
  assert.deepEqual(partners(speaker, muted), [2, -1, -1]);
  const change = plan(muted, speaker, 2, 40, 30);
  assert.deepEqual(
    change.outgoing.map((placed) => placed.layer.threshold),
    [0.68, 0],
  );
  const [body] = change.incoming;
  assert.ok(body?.from, "the speaker body slides");
  assert.notEqual(body.from.cx, body.cx);
  // its opacity eases from primary (beside the waves) to secondary (under a slash).
  assert.equal(placedOpacity(body, -1, 0), 1);
  assert.equal(placedOpacity(body, -1, 1), 0.5);
});

test("replace timing follows apple's curves and ends settled", () => {
  assert.equal(outgoing(0), 1);
  assert.equal(outgoing(0.25), 0);
  assert.equal(incoming(0), 0);
  assert.equal(incoming(replaceSeconds), 1);
  assert.equal(cubicBezier(0.25, 0.1, 0.25, 1, 0.5).toFixed(3), "0.802");
});

test("placement centres the symbol and scales path units to px", () => {
  const [first] = plan(speaker, null, 2, 40, 30).incoming;
  assert.ok(first);
  // 12x10 pt at 2 px/pt in a 40x30 frame: origin (8, 5); path origin adds tx/ty.
  assert.deepEqual([first.x, first.y, first.pathScale], [8 + 2, 5 + 18, 0.02]);
});

test("the committed qml library is the current build, and runs as qml runs it", () => {
  const bundle = readFileSync(new URL("SymbolLogic.js", import.meta.url), "utf8");
  assert.equal(bundle, renderLogic(), "SymbolLogic.js is stale: run build.ts");
  const context: { parseSymbol?: (svg: string) => SymbolData } = {};
  vm.runInNewContext(`${bundle.replace(".pragma library", "")}\nthis.parseSymbol = parseSymbol;`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.parseSymbol!(svg([{ css: "primary{}", d: square(0, 10) }])))),
    JSON.parse(JSON.stringify(parseSymbol(svg([{ css: "primary{}", d: square(0, 10) }])))));
});

const extracted = process.env["SF_SYMBOLS_DIR"] ?? join(homedir(), ".local/share/sf-symbols");

test("every extracted symbol parses", { skip: !existsSync(extracted) && `no symbols at ${extracted}` }, () => {
  for (const name of symbolNames) {
    const symbol = parseSymbol(readFileSync(join(extracted, `${name}.svg`), "utf8"));
    assert.ok(symbol.layers.length > 0, name);
    assert.ok(stillGroups(symbol).every((g, i, all) => g.cutters.length > 0 || i === all.length - 1), name);
  }
  const wave = parseSymbol(readFileSync(join(extracted, "speaker.wave.3.fill.svg"), "utf8"));
  const slash = parseSymbol(readFileSync(join(extracted, "speaker.slash.fill.svg"), "utf8"));
  assert.ok(partners(wave, slash).some((index) => index >= 0), "the speaker slides into the mute symbol");
  // facing symbols also ship a mirrored right-to-left copy; extracting that
  // one flipped the muted speaker. the same speaker must be the same outline.
  const body = wave.layers.find((layer) => layer.level === 0);
  assert.ok(slash.layers.some((layer) => layer.d === body?.d), "speaker.slash.fill is the left-to-right copy");
  // power.circle.fill's glyph has opacity="0.0" for monochrome only; it paints here.
  const power = parseSymbol(readFileSync(join(extracted, "power.circle.fill.svg"), "utf8"));
  assert.deepEqual(power.layers.map((layer) => layer.opacity), [1, 1]);
});
