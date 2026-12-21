/**
 * grid.ts's placement, and the GridLogic.js bundle ControlCenter.qml loads.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/grid.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { batchShapes, crossfade, expandRect, mix, morphRect, columnsFor, fullWidth, gap, layoutGrid, packSlots, padding, panelWidth, shapesPerDraw, slotBands, spanHeight, type GridLayout, type PackSlot, type Rect, type SlotGrid } from "./grid.ts";
import { renderLogic } from "./build.ts";

const rest = { top: 8, connectivity: 0, output: 0, battery: 0, display: 0, sound: 0 };
const tiles = (l: GridLayout): Rect[] => [l.connectivity, l.output, l.battery, l.display, l.sound];

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("four 88px columns, 12px gaps, 16px padding: 420", () => {
  assert.equal(fullWidth, 420);
  assert.equal(panelWidth(1280), 420);
  assert.equal(panelWidth(360), 360);
  assert.equal(columnsFor(420), 4);
  assert.equal(columnsFor(419), 2);
});

test("at rest: 2×2 tile left, two 2×1 pills right, two 4×1 cards below", () => {
  const l = layoutGrid({ ...rest, width: 420 });
  assert.equal(l.columns, 4);
  assert.deepEqual(l.connectivity, { x: 16, y: 8, width: 188, height: 188 });
  assert.deepEqual(l.output, { x: 216, y: 8, width: 188, height: 88 });
  assert.deepEqual(l.battery, { x: 216, y: 108, width: 188, height: 88 });
  assert.deepEqual(l.display, { x: 16, y: 208, width: 388, height: 88 });
  assert.deepEqual(l.sound, { x: 16, y: 308, width: 388, height: 88 });
  assert.equal(l.height, 308 + 88 + padding);
  // the right column's two pills end level with the 2×2 tile.
  assert.equal(l.battery.y + l.battery.height, l.connectivity.y + l.connectivity.height);
  assert.equal(l.displays, null);
});

test("the displays card appears as its own last row: nothing above it moves", () => {
  for (const width of [420, 360]) {
    const without = layoutGrid({ ...rest, width });
    const withIt = layoutGrid({ ...rest, width, displays: true });
    for (const k of ["connectivity", "output", "battery", "display", "sound"] as const) assert.deepEqual(withIt[k], without[k], `${width} ${k}`);
    assert.deepEqual(withIt.displays, { x: 16, y: without.sound.y + without.sound.height + gap, width: width - 32, height: 88 });
    assert.equal(withIt.height, withIt.displays!.y + 88 + padding);
  }
});

test("every gap stays open and every tile fits inside the padding", () => {
  for (const width of [420, 360, 300]) {
    for (const grow of [0, 300]) {
      const l = layoutGrid({ ...rest, width, connectivity: grow, output: grow / 2 });
      const all = tiles(l);
      for (const t of all) {
        assert.ok(t.x >= padding && t.x + t.width <= width - padding + 1e-9, `${width}: ${JSON.stringify(t)}`);
      }
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          assert.ok(!overlaps(all[i]!, all[j]!), `${width}/${grow}: ${i} overlaps ${j}`);
        }
      }
    }
  }
});

test("inline detail grows a tile down and pushes only what's below it", () => {
  const base = layoutGrid({ ...rest, width: 420 });
  const conn = layoutGrid({ ...rest, width: 420, connectivity: 400 });
  assert.equal(conn.connectivity.height, 400);
  assert.deepEqual(conn.output, base.output);
  assert.deepEqual(conn.battery, base.battery);
  assert.equal(conn.display.y, 8 + 400 + gap);

  const out = layoutGrid({ ...rest, width: 420, output: 220 });
  assert.equal(out.battery.y, 8 + 220 + gap);
  assert.equal(out.display.y, out.battery.y + 88 + gap);
  assert.deepEqual(out.connectivity, base.connectivity);
});

test("narrow: two columns, every tile spans both, stacked in order", () => {
  const l = layoutGrid({ ...rest, width: 360 });
  assert.equal(l.columns, 2);
  const all = tiles(l);
  for (const t of all) assert.equal(t.width, 360 - padding * 2);
  for (let i = 1; i < all.length; i++) assert.equal(all[i]!.y, all[i - 1]!.y + all[i - 1]!.height + gap);
  assert.equal(l.connectivity.height, spanHeight(2));
});

test("GridLogic.js is the current bundle and loads as qml would", () => {
  const committed = readFileSync(new URL("GridLogic.js", import.meta.url), "utf8");
  assert.equal(committed, renderLogic());
  const context: Record<string, unknown> = {};
  vm.runInNewContext(committed.replace(/^\.pragma library$/m, ""), context);
  const qml = context["layoutGrid"] as typeof layoutGrid;
  assert.deepEqual(JSON.parse(JSON.stringify(qml({ ...rest, width: 420 }))), JSON.parse(JSON.stringify(layoutGrid({ ...rest, width: 420 }))));
});

// --- packSlots: layout.json's ordered packing.

const defaults = [
  { key: "links", size: "2x2" },
  { key: "output", size: "2x1" },
  { key: "power", size: "2x1" },
  { key: "screen", size: "4x1" },
  { key: "volume", size: "4x1" },
] as const;
const rects = (g: SlotGrid): Record<string, Rect> => Object.fromEntries(g.placements.map((p) => [p.key, p.rect]));

function assertClear(g: SlotGrid, width: number): void {
  const all = g.placements;
  for (const p of all) assert.ok(p.rect.x >= padding && p.rect.x + p.rect.width <= width - padding + 1e-9, `${width}: ${p.key}`);
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) assert.ok(!overlaps(all[i]!.rect, all[j]!.rect), `${width}: ${all[i]!.key} overlaps ${all[j]!.key}`);
}

test("packSlots: the default layout lands where the old grid put it", () => {
  const g = packSlots({ width: 420, top: 8, slots: defaults });
  const old = layoutGrid({ ...rest, width: 420 });
  assert.equal(g.columns, 4);
  assert.deepEqual(rects(g), { links: old.connectivity, output: old.output, power: old.battery, screen: old.display, volume: old.sound });
  assert.equal(g.height, old.height);
});

test("packSlots: ordered, first free footprint after the previous origin, no backfill", () => {
  // a 4x1 after a disc can't fit row 0, so it drops; the next disc follows it, not the hole.
  const g = packSlots({ width: 420, top: 0, slots: [{ key: "a", size: "1x1" }, { key: "b", size: "4x1" }, { key: "c", size: "1x1" }] });
  assert.deepEqual([g.byKey["a"]!.row, g.byKey["b"]!.row, g.byKey["c"]!.row], [0, 1, 2]);
  assert.equal(g.byKey["c"]!.col, 0);
  // discs fill a row left to right, then wrap.
  const discs = packSlots({ width: 420, top: 0, slots: Array.from({ length: 6 }, (_, i) => ({ key: `d${i}`, size: "1x1" as const })) });
  assert.deepEqual(discs.placements.map((p) => [p.row, p.col]), [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [1, 1]]);
  // a pill beside a group, next to its top row, not after it.
  const beside = packSlots({ width: 420, top: 0, slots: [{ key: "g", size: "2x2" }, { key: "d", size: "1x1" }, { key: "e", size: "1x1" }, { key: "f", size: "2x1" }] });
  assert.deepEqual(beside.placements.map((p) => [p.key, p.row, p.col]), [["g", 0, 0], ["d", 0, 2], ["e", 0, 3], ["f", 1, 2]]);
  assertClear(beside, 420);
});

test("packSlots: discs center at ≤88 inside their cell", () => {
  const wide = packSlots({ width: 360, top: 0, slots: [{ key: "a", size: "1x1" }] });
  const p = wide.byKey["a"]!;
  assert.equal(p.shape.width, 88);
  assert.equal(p.shape.x + 44, p.rect.x + p.rect.width / 2);
  assert.ok(p.rect.width > 88);
});

test("packSlots: 4 → 2 columns caps spans at two, and one column below 220", () => {
  for (const width of [420, 400, 360, 220, 219, 180]) {
    const g = packSlots({ width, top: 8, slots: [...defaults, { key: "d1", size: "1x1" }, { key: "d2", size: "1x1" }] });
    assert.equal(g.columns, width >= 420 ? 4 : width >= 220 ? 2 : 1, `${width}`);
    for (const p of g.placements) assert.ok(p.cols <= g.columns);
    assertClear(g, width);
  }
  const two = packSlots({ width: 360, top: 8, slots: defaults });
  assert.deepEqual(two.placements.map((p) => [p.key, p.row, p.cols]), [["links", 0, 2], ["output", 2, 2], ["power", 3, 2], ["screen", 4, 2], ["volume", 5, 2]]);
  assert.equal(two.byKey["screen"]!.rect.width, 360 - padding * 2);
});

test("expansion never reflows: packing has no expansion input, the source keeps its rect", () => {
  const base = packSlots({ width: 420, top: 8, slots: defaults });
  const again = packSlots({ ...{ width: 420, top: 8, slots: defaults }, ...({ expanded: "output" } as object) });
  assert.deepEqual(again, base);
});

test("expandRect: keeps the outer edge and the top, grows toward the center and down", () => {
  const panel = { x: 16, y: 8, width: 388, height: 600 };
  const g = packSlots({ width: 420, top: 8, slots: defaults });
  const want = { width: 300, height: 250 };
  // top-left group grows right and down from its top-left corner.
  const links = expandRect(g.byKey["links"]!.rect, want, panel);
  assert.deepEqual(links, { x: 16, y: 8, ...want });
  // top-right pill grows left and down: pinned at its top-right corner.
  const out = g.byKey["output"]!.rect;
  assert.deepEqual(expandRect(out, want, panel), { x: out.x + out.width - 300, y: out.y, ...want });
  // a low right-hand source grows left; down would overrun, so it slides up to fit.
  const corner = { x: 304, y: 500, width: 100, height: 88 };
  assert.deepEqual(expandRect(corner, want, panel), { x: 104, y: 358, ...want });
  // ref 16: a right-hand tile below the middle keeps its top-right corner, opens left and down.
  const bt = { x: 216, y: 300, width: 188, height: 188 };
  assert.deepEqual(expandRect(bt, { width: 300, height: 260 }, panel), { x: 104, y: 300, width: 300, height: 260 });
  // an interior source left of the center keeps its left edge and top, grows right and down.
  const inner = { x: 116, y: 108, width: 88, height: 88 };
  assert.deepEqual(expandRect(inner, { width: 144, height: 144 }, { x: 16, y: 8, width: 388, height: 600 }), { x: 116, y: 108, width: 144, height: 144 });
  // never smaller than the source.
  assert.deepEqual(expandRect(g.byKey["screen"]!.rect, { width: 10, height: 10 }, panel), g.byKey["screen"]!.rect);
});

test("expandRect: clamps inside the panel, and caps a preferred size larger than it", () => {
  const panel = { x: 16, y: 8, width: 388, height: 400 };
  // a wide card from a left-of-center source would overrun the right edge: it slides left.
  const left = expandRect({ x: 116, y: 8, width: 88, height: 88 }, { width: 388, height: 200 }, panel);
  assert.deepEqual(left, { x: 16, y: 8, width: 388, height: 200 });
  // bigger than the panel on both axes: exactly the panel.
  assert.deepEqual(expandRect({ x: 216, y: 208, width: 188, height: 88 }, { width: 900, height: 900 }, panel), panel);
  // a tall card from a low source slides up to fit, never above the panel.
  const low = expandRect({ x: 16, y: 320, width: 188, height: 88 }, { width: 188, height: 350 }, panel);
  assert.ok(low.y >= panel.y && low.y + low.height <= panel.y + panel.height);
  assert.equal(low.height, 350);
});

test(">5 glass shapes split into draws of at most five, by whole bands", () => {
  const slots = [...defaults, ...Array.from({ length: 4 }, (_, i) => ({ key: `d${i}`, size: "1x1" as const }))];
  const g = packSlots({ width: 420, top: 8, slots });
  assert.deepEqual(slotBands(g), [["links", "output", "power"], ["screen"], ["volume"], ["d0", "d1", "d2", "d3"]]);
  const draws = batchShapes(g);
  assert.deepEqual(draws, [["links", "output", "power", "screen", "volume"], ["d0", "d1", "d2", "d3"]]);
  for (const d of draws) assert.ok(d.length <= shapesPerDraw);
  const discs = packSlots({ width: 420, top: 0, slots: Array.from({ length: 12 }, (_, i) => ({ key: `d${i}`, size: "1x1" as const })) });
  assert.deepEqual(batchShapes(discs).map((d) => d.length), [4, 4, 4]);
  assert.equal(batchShapes(packSlots({ width: 420, top: 0, slots: defaults })).length, 1);
});

test("GridLogic.js packs the tracked layout.json the same as grid.ts", () => {
  const context: Record<string, unknown> = {};
  vm.runInNewContext(readFileSync(new URL("GridLogic.js", import.meta.url), "utf8").replace(/^\.pragma library$/m, ""), context);
  const read = context["readLayout"] as (t: string, g: null) => { layout: { slots: PackSlot[] }; error: string };
  const pack = context["packSlots"] as typeof packSlots;
  const r = read(readFileSync(new URL("layout.json", import.meta.url), "utf8"), null);
  assert.equal(r.error, "");
  const input = { width: 420, top: 8, slots: r.layout.slots };
  assert.deepEqual(JSON.parse(JSON.stringify(pack(input))), JSON.parse(JSON.stringify(packSlots(input))));
});

test("a slot keyed __proto__ is an ordinary placement", () => {
  const g = packSlots({ width: 420, top: 8, slots: [{ key: "__proto__", size: "1x1" }] });
  assert.ok(Object.keys(g.byKey).includes("__proto__"));
  assert.equal(Object.getPrototypeOf(g.byKey), null);
});

test("morphRect: the source at 0, the expandRect at 1, linear between, clamped outside", () => {
  const from = { x: 216, y: 8, width: 188, height: 88 };
  const to = expandRect(from, { width: 288, height: 260 }, { x: 16, y: 8, width: 388, height: 776 });
  assert.deepEqual(to, { x: 116, y: 8, width: 288, height: 260 });
  assert.deepEqual(morphRect(from, to, 0), from);
  assert.deepEqual(morphRect(from, to, 1), to);
  assert.deepEqual(morphRect(from, to, 0.5), { x: 166, y: 8, width: 238, height: 174 });
  assert.deepEqual(morphRect(from, to, -0.2), from);
  assert.deepEqual(morphRect(from, to, 1.3), to);
  // the morph keeps the source's anchor corner (here top-right) fixed throughout.
  for (const m of [0.1, 0.37, 0.8]) {
    const r = morphRect(from, to, m);
    assert.equal(r.x + r.width, from.x + from.width);
    assert.equal(r.y, from.y);
  }
  assert.equal(mix(32, 44, 0.25), 35);
});

test("crossfade: ink swaps between m .25 and .75 on the smoothstep", () => {
  assert.deepEqual(crossfade(0), { from: { opacity: 1, scale: 1, y: -0 }, to: { opacity: 0, scale: 0.96, y: 4 } });
  assert.deepEqual(crossfade(0.25), crossfade(0));
  assert.deepEqual(crossfade(1), { from: { opacity: 0, scale: 0.96, y: -4 }, to: { opacity: 1, scale: 1, y: 0 } });
  assert.deepEqual(crossfade(0.75), crossfade(1));
  const mid = crossfade(0.5);
  assert.equal(mid.from.opacity, 0.5);
  assert.equal(mid.to.opacity, 0.5);
  // monotonic: the new ink never dips.
  let last = -1;
  for (let m = 0; m <= 1; m += 0.05) {
    const a = crossfade(m).to.opacity;
    assert.ok(a >= last);
    last = a;
  }
});
