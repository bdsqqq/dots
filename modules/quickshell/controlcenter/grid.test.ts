/**
 * grid.ts's placement, and the GridLogic.js bundle ControlCenter.qml loads.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/grid.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { columnsFor, fullWidth, gap, layoutGrid, padding, panelWidth, spanHeight, type GridLayout, type Rect } from "./grid.ts";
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
