/**
 * grid.ts's placement, and the GridLogic.js bundle ControlCenter.qml loads.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/grid.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { batchShapes, crossfade, expandRect, mix, morphRect, detailTile, detailView, fullWidth, guestsOf, layoutPanel, packSlots, padding, panelWidth, shapesPerDraw, shownVerticals, slotBands, tileAt, tileOfKey, unplacedRect, type PackSlot, type PanelGrid, type Rect, type SlotGrid } from "./grid.ts";
import { renderLogic } from "./build.ts";
import { parseLayoutText, verticalIds, type Slot, type VerticalId } from "./layout.ts";

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("the panel is 420 wide, or all of a narrower screen", () => {
  assert.equal(fullWidth, 420);
  assert.equal(panelWidth(1280), 420);
  assert.equal(panelWidth(360), 360);
});

test("GridLogic.js is the current bundle", () => {
  assert.equal(readFileSync(new URL("GridLogic.js", import.meta.url), "utf8"), renderLogic());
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

/** where the five tiles sat before layout.json placed them, at top 8. */
const before = {
  links: { x: 16, y: 8, width: 188, height: 188 },
  output: { x: 216, y: 8, width: 188, height: 88 },
  power: { x: 216, y: 108, width: 188, height: 88 },
  screen: { x: 16, y: 208, width: 388, height: 88 },
  volume: { x: 16, y: 308, width: 388, height: 88 },
};

test("packSlots: the default layout lands where the old grid put it", () => {
  const g = packSlots({ width: 420, top: 8, slots: defaults });
  assert.equal(g.columns, 4);
  assert.deepEqual(rects(g), before);
  assert.equal(g.height, 412);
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

test("crossfade: the face is gone as the content comes, which is whole before it has arrived", () => {
  assert.deepEqual(crossfade(0), { from: { opacity: 1, blur: 0 }, to: { opacity: 0, blur: 1 } });
  assert.deepEqual(crossfade(1), { from: { opacity: 0, blur: 1 }, to: { opacity: 1, blur: 0 } });
  assert.deepEqual(crossfade(0.85), crossfade(1));
  assert.equal(crossfade(0.75).to.opacity, 1);
  let last = crossfade(0);
  for (let m = 0; m <= 1; m += 0.01) {
    const c = crossfade(m);
    assert.ok(c.from.opacity * c.to.opacity < 0.01, `never both, at ${m}`);
    assert.ok(c.from.opacity <= last.from.opacity && c.to.opacity >= last.to.opacity && c.to.blur <= last.to.blur);
    last = c;
  }
});

// --- layoutPanel: layout.json + the registry's ids → tiles.

const trackedLayout = parseLayoutText(readFileSync(new URL("layout.json", import.meta.url), "utf8"));
assert.ok(trackedLayout.ok);
const tracked: readonly Slot[] = trackedLayout.layout.slots;
/** the registry before any of docs/CONTROLS-2.md's verticals is built. */
const first = ["wifi", "bluetooth", "sound", "display", "battery", "displays"];
/** the five tiles with their own qml, in the places `before` lists. */
const five: readonly Slot[] = [
  { key: "links", size: "2x2", group: "connectivity", ids: ["wifi", "bluetooth", "network", "tailscale", "syncthing"] },
  { key: "output", size: "2x1", id: "sound" },
  { key: "power", size: "2x1", id: "battery" },
  { key: "screen", size: "4x1", id: "display" },
  { key: "volume", size: "4x1", id: "sound" },
];
const panel = (built: readonly string[], slots: readonly Slot[] = tracked, width = 420): PanelGrid => layoutPanel({ width, top: 8, slots, built });

test("layoutPanel: the five tiles with their own qml", () => {
  const p = panel(first, five);
  assert.deepEqual(p.tiles.map((t) => t.key), ["connectivity", "output", "battery", "display", "sound"]);
  assert.deepEqual(p.slots, []);
  assert.deepEqual(p.tiles.map((t) => t.rect), Object.values(before));
  assert.deepEqual(p.tiles.map((t) => t.radius), [32, 44, 44, 28, 28]);
  assert.equal(p.height, 412);
  // wi-fi first, as the group card has always listed them; the rest join behind.
  assert.deepEqual(p.own.connectivity!.ids, ["wifi", "bluetooth"]);
  // one glass pass over the same strip as before.
  assert.deepEqual(p.draws, [{ y: 8, height: 388, keys: ["connectivity", "output", "battery", "display", "sound"] }]);
});

test("layoutPanel: narrow stacks the five, each across both columns", () => {
  const all = panel(first, five, 360).tiles.map((t) => t.rect);
  assert.deepEqual(all.map((r) => [r.y, r.width, r.height]), [[8, 328, 188], [208, 328, 88], [308, 328, 88], [408, 328, 88], [508, 328, 88]]);
});

test("the default layout: every tile's place, full rows, no taller than before", () => {
  const all = panel(verticalIds);
  assert.deepEqual(
    all.tiles.map((t) => [t.key, t.id, t.family, t.rect.x, t.rect.y, t.rect.width]),
    [
      ["connectivity", "", "member", 16, 8, 188],
      ["slot:tailnet", "tailscale", "pill", 216, 8, 188],
      ["slot:sync", "syncthing", "pill", 216, 108, 188],
      ["display", "display", "card", 16, 208, 388],
      ["sound", "sound", "card", 16, 308, 388],
      ["slot:playing", "media", "card", 16, 408, 388],
      ["battery", "battery", "pill", 16, 508, 188],
      ["slot:rotate", "rotate", "disc", 216, 508, 88],
      ["slot:awake", "awake", "disc", 316, 508, 88],
      ["slot:focus", "dnd", "pill", 16, 608, 188],
      ["slot:record", "record", "pill", 216, 608, 188],
    ],
  );
  assert.equal(all.own.output, null);
  // every tile is painted once, five at most per pass, inside its strip.
  assert.deepEqual(all.draws.reduce<string[]>((a, d) => a.concat(d.keys), []), all.tiles.map((t) => t.key));
  for (const d of all.draws) {
    assert.ok(d.keys.length <= shapesPerDraw);
    for (const key of d.keys) {
      const r = tileOfKey(all, key)!.rect;
      assert.ok(r.y >= d.y && r.y + r.height <= d.y + d.height, key);
    }
  }
});

/** the cells a grid leaves empty above its lowest edge. */
function holes(width: number): number {
  const p = packSlots({ width, top: 8, slots: tracked.map((s) => ({ key: s.key, size: s.size })) });
  const rows = Math.max(...p.placements.map((x) => x.row + x.rows));
  return rows * p.columns - p.placements.reduce((n, x) => n + x.cols * x.rows, 0);
}

test("the default layout has no holes and fits without scrolling, landscape and portrait", () => {
  // logical screens; 56: more than the bar takes. the padding below the last tile is part of the height.
  for (const [w, h] of [[1280, 800], [800, 1280]] as const) {
    const width = panelWidth(w);
    assert.equal(width, 420);
    assert.equal(holes(width), 0);
    const p = panel(verticalIds, tracked, width);
    assert.ok(p.height <= h - 56, `${w}x${h}: ${p.height}`);
    assert.ok(p.tiles.every((t) => t.rect.x >= padding && t.rect.x + t.rect.width <= width - padding));
  }
  // two columns: also full.
  assert.equal(holes(360), 0);
});

test("a hosted vertical opens its host's card, which lists it; its own tile comes first", () => {
  const p = panel(verticalIds);
  for (const [id, key, view] of [["mic", "sound", "sound"], ["night", "display", "displays"]] as const) {
    assert.equal(detailTile(p, id, ""), key);
    assert.equal(detailView(p, key, id), view);
    assert.deepEqual(guestsOf(p, key, view), [id]);
  }
  // the plain brightness card too; not one display's page, nor a card no tile holds.
  assert.deepEqual(guestsOf(p, "display", "display"), ["night"]);
  assert.deepEqual(guestsOf(p, "display", "displays:eDP-1"), []);
  assert.deepEqual(guestsOf(p, "unplaced", "mic"), []);
  assert.deepEqual(guestsOf(p, "connectivity", "group"), []);
  assert.equal(detailView(p, "sound", "sound"), "sound");
  // both: its own tile, and then its own card.
  const both = panel(verticalIds, [...tracked, { key: "mic", size: "1x1", id: "mic" }]);
  assert.equal(detailTile(both, "mic", ""), "slot:mic");
  assert.equal(detailTile(both, "mic", "sound"), "slot:mic", "also while its host is out");
  assert.equal(detailView(both, "slot:mic", "mic"), "mic");
  // neither: a card of its own, from the panel's corner.
  const none = panel(verticalIds, five);
  assert.equal(detailTile(none, "mic", ""), "");
  assert.equal(detailView(none, "unplaced", "mic"), "mic");
  // one that isn't built isn't hosted.
  assert.deepEqual(panel(first).own.sound!.with, []);
});

test("layoutPanel: a slot the registry doesn't know is dropped, leaving no hole", () => {
  const slots: Slot[] = [{ key: "a", size: "1x1", id: "mic" }, { key: "b", size: "1x1", id: "wifi" }];
  assert.deepEqual(panel(["wifi"], slots).tiles.map((t) => [t.key, t.rect.x]), [["slot:b", 16]]);
  assert.deepEqual(panel([], slots).tiles, []);
  // a group keeps the members that are built; a second group has no drawing.
  const group = (key: string): Slot => ({ key, size: "2x2", group: "x", ids: ["wifi", "bluetooth", "tailscale"] });
  assert.deepEqual(panel(["wifi", "bluetooth"], [group("links")]).own.connectivity!.ids, ["wifi", "bluetooth"]);
  assert.deepEqual(panel(["wifi", "bluetooth"], [group("other")]).tiles, []);
});

test("layoutPanel: the group's tile switches wi-fi and bluetooth, so it needs both", () => {
  const links = (...ids: VerticalId[]): Slot => ({ key: "links", size: "2x2", group: "x", ids });
  assert.equal(panel(verticalIds, [links("sound", "battery")]).own.connectivity, null);
  assert.equal(panel(["wifi"], [links("wifi", "bluetooth")]).own.connectivity, null);
  assert.ok(panel(verticalIds, [links("battery", "bluetooth", "wifi")]).own.connectivity);
});

test("tileAt: the tile under a point; a gap is none", () => {
  const p = panel(first, five);
  assert.equal(tileAt(p, 16, 8)!.key, "connectivity");
  assert.equal(tileAt(p, 210, 20), null);
  assert.equal(tileAt(p, 216, 20)!.key, "output");
});

test("a detail no tile shows grows from inside the panel, on any width", () => {
  for (const width of [420, 300, 200]) {
    const inner = { x: padding, y: 8, width: width - padding * 2, height: 700 };
    const drop = unplacedRect(width, 8);
    assert.ok(drop.x >= inner.x && drop.x + drop.width <= inner.x + inner.width);
    const card = expandRect(drop, { width: inner.width, height: 300 }, inner);
    assert.deepEqual(card, { x: padding, y: 8, width: inner.width, height: 300 });
    // clear of the card's rounded corners, so nothing sticks out of it.
    assert.ok(drop.x >= card.x + 32 && drop.x + drop.width <= card.x + card.width - 32);
  }
});

test("shownVerticals: each once, group members only while its card lists them, none closed", () => {
  const p = panel(verticalIds);
  const rest = shownVerticals(p, true, "");
  assert.deepEqual(rest, ["tailscale", "syncthing", "display", "displays", "night", "sound", "mic", "media", "battery", "rotate", "awake", "dnd", "record"]);
  assert.deepEqual(shownVerticals(p, true, "group").slice(0, 3), ["wifi", "bluetooth", "network"]);
  assert.deepEqual(shownVerticals(p, true, "wifi"), rest);
  assert.deepEqual(shownVerticals(p, false, "group"), []);
});

test("layoutPanel: the five keep their own qml only at their own size and target", () => {
  const p = panel(first, [{ key: "output", size: "1x1", id: "sound" }, { key: "sound", size: "2x1", id: "sound" }, { key: "power", size: "2x1", id: "wifi" }]);
  assert.deepEqual(Object.values(p.own), [null, null, null, null, null]);
  assert.deepEqual(p.slots.map((t) => t.key), ["slot:output", "slot:sound", "slot:power"]);
});

test("detailTile: the tile already out, else the first placed, else none", () => {
  const p = panel(verticalIds, [...five, { key: "mic", size: "1x1", id: "mic" }]);
  assert.equal(detailTile(p, "wifi", ""), "connectivity");
  assert.equal(detailTile(p, "tailscale", ""), "connectivity");
  assert.equal(detailTile(p, "sound", ""), "output");
  assert.equal(detailTile(p, "sound", "sound"), "sound");
  assert.equal(detailTile(p, "displays", ""), "display");
  assert.equal(detailTile(p, "mic", ""), "slot:mic");
  assert.equal(detailTile(panel(first, five), "mic", ""), "");
});
