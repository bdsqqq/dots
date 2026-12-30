/**
 * selection.ts: which changes scroll the launcher and where the selection
 * lands, plus providersFor's scoping and the qml bundle carrying both.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { providersFor, results, type Result } from "./results.ts";
import { commands } from "./commands.ts";
import { sameRows, settle, type Settle } from "./selection.ts";

const row = (key: string, subtitle = ""): Result => ({
  key,
  title: key,
  subtitle,
  icon: { kind: "symbol", name: "gearshape.fill" },
  action: { kind: "launch", appId: key },
});
const rows = (n: number, prefix = "r"): Result[] => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`));
const base = (over: Partial<Settle>): Settle => ({
  change: "refresh",
  shown: rows(40),
  next: rows(40),
  index: 28,
  selectionInView: true,
  moving: false,
  ...over,
});

test("a query change selects the first row and reveals it", () => {
  assert.deepEqual(settle(base({ change: "query", next: rows(5, "q") })), { index: 0, replace: true, scroll: "reveal", defer: false });
});

test("reopening and stepping in or out start at the first row, revealed", () => {
  for (const change of ["reopen", "step"] as const) {
    assert.deepEqual(settle(base({ change, selectionInView: false })), { index: 0, replace: false, scroll: "reveal", defer: false }, change);
    assert.equal(settle(base({ change, next: rows(3, "s") })).replace, true, change);
  }
});

test("keyboard navigation clamps to the rows and reveals", () => {
  assert.deepEqual(settle(base({ change: "navigate", index: 28, delta: 1, selectionInView: false })), { index: 29, replace: false, scroll: "reveal", defer: false });
  assert.equal(settle(base({ change: "navigate", index: 39, delta: 1 })).index, 39);
  assert.equal(settle(base({ change: "navigate", index: 0, delta: -1 })).index, 0);
});

test("a passive refresh with identical rows keeps the model and the scroll", () => {
  for (const selectionInView of [true, false]) {
    for (const moving of [true, false]) {
      assert.deepEqual(
        settle(base({ next: rows(40), selectionInView, moving })),
        { index: 28, replace: false, scroll: "keep", defer: false },
        `${selectionInView} ${moving}`,
      );
    }
  }
});

test("a passive refresh that changes rows follows the selected row by key", () => {
  // the default sink changed: same rows, a subtitle moved.
  const next = rows(40).map((r, i) => (i === 3 ? row(r.key, "current") : r));
  assert.deepEqual(settle(base({ next })), { index: 28, replace: true, scroll: "reveal", defer: false });
  // a row above it left: the selection moves with its row.
  const shorter = rows(40).filter((_, i) => i !== 0);
  assert.deepEqual(settle(base({ next: shorter })), { index: 27, replace: true, scroll: "reveal", defer: false });
  // scrolled away from the selection: don't move the list.
  assert.equal(settle(base({ next, selectionInView: false })).scroll, "keep");
});

test("a passive refresh that removes the selected row clamps in place", () => {
  const without = rows(40).filter((_, i) => i !== 28);
  assert.deepEqual(settle(base({ next: without })), { index: 28, replace: true, scroll: "reveal", defer: false });
  assert.deepEqual(settle(base({ next: rows(10) .map((r) => row(`x${r.key}`)) })).index, 9);
  assert.equal(settle(base({ next: [] })).index, 0);
});

test("a passive refresh mid-flick waits for the movement to end", () => {
  const next = rows(41);
  assert.deepEqual(settle(base({ next, moving: true })), { index: 28, replace: false, scroll: "keep", defer: true });
});

test("sameRows compares content, not identity", () => {
  assert.ok(sameRows(rows(3), rows(3)));
  assert.ok(!sameRows(rows(3), rows(4)));
  assert.ok(!sameRows([row("a")], [row("a", "current")]));
});

test("only a choose step with a provider reads it", () => {
  assert.deepEqual(providersFor({ kind: "root" }, commands), []);
  assert.deepEqual(providersFor({ kind: "tag", tag: "sound" }, commands), []);
  assert.deepEqual(providersFor({ kind: "command", commandId: "output-device" }, commands), ["vertical:sound"]);
  assert.deepEqual(providersFor({ kind: "command", commandId: "wifi" }, commands), []);
  // and no other step's rows depend on providers.
  const sinks = { "vertical:sound": [{ id: "1", title: "a" }] };
  for (const scope of [{ kind: "root" }, { kind: "tag", tag: "sound" }] as const) {
    assert.deepEqual(results({ query: "", scope, apps: [], commands, providers: sinks }), results({ query: "", scope, apps: [], commands, providers: {} }));
  }
});

test("the qml library carries settle and providersFor", () => {
  const script = readFileSync(new URL("./LauncherLogic.js", import.meta.url), "utf8").replace(".pragma library", "");
  const ctx: { settle?: typeof settle; providersFor?: typeof providersFor } = {};
  vm.runInNewContext(`${script}\nthis.settle = settle; this.providersFor = providersFor;`, ctx);
  const s = base({ next: rows(40).filter((_, i) => i !== 0) });
  assert.deepEqual(JSON.stringify(ctx.settle!(s)), JSON.stringify(settle(s)));
  assert.deepEqual([...ctx.providersFor!({ kind: "command", commandId: "output-device" }, commands)], ["vertical:sound"]);
});

test("navigating during a pending refresh steps from the selected row in the new rows", () => {
  const shown = rows(40);
  // a row lands above the selection (r28) while the list was moving.
  const next = [...shown.slice(0, 10), row("new"), ...shown.slice(10)];
  const down = settle({ change: "navigate", shown, next, index: 28, delta: 1, selectionInView: true, moving: false });
  assert.equal(next[down.index]!.key, "r29", "one row past r28, not r28 again");
  const up = settle({ change: "navigate", shown, next, index: 28, delta: -1, selectionInView: true, moving: false });
  assert.equal(next[up.index]!.key, "r27");
});
