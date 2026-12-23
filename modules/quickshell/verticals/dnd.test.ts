/**
 * do not disturb: the gate, the switch's request path, and its tile.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/dnd.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dnd, dndGate } from "./dnd.ts";
import { verticalCommands } from "./commands.ts";
import { detailOf, invokeIn, invokeJson, observeIn, slotOf, statusIn } from "./registry.ts";
import { adoptWith, emptyBook } from "./vertical.ts";

const at = (on: boolean, generation = 1) => adoptWith(dnd, { on }, generation);

test("the gate: critical always pops, an unread switch holds the rest", () => {
  assert.equal(dndGate(false, false), "pop");
  assert.equal(dndGate(true, false), "hush");
  for (const on of [true, false, null, undefined]) assert.equal(dndGate(on, true), "pop");
  for (const on of [null, undefined]) assert.equal(dndGate(on, false), "hold");
});

test("loading until the saved switch is read; anything else is not a state", () => {
  for (const raw of [null, undefined, {}, { on: "true" }]) assert.equal(adoptWith(dnd, raw, 1).status, "loading");
  assert.deepEqual(at(true), { status: "ready", state: { on: true }, generation: 1 });
});

test("setEnabled takes a boolean, applies on the readback, and is a no-op when already so", () => {
  for (const bad of ["true", 1, null, undefined, {}]) assert.deepEqual(invokeIn(emptyBook, "dnd", "setEnabled", bad, at(false), 0).start, { error: "invalid" });
  const begun = invokeJson(emptyBook, "dnd", "setEnabled", "true", at(false), 0);
  assert.ok("accepted" in begun.start && begun.dispatch);
  assert.equal(begun.dispatch.target, true);
  const id = begun.start.accepted;
  const phase = (b: typeof begun.book) => (statusIn(b, id) as { phase: string }).phase;
  assert.equal(phase(begun.book), "pending");
  assert.equal(phase(observeIn(begun.book, "dnd", at(false, 2))), "pending");
  assert.equal(phase(observeIn(begun.book, "dnd", at(true, 3))), "applied");
  assert.equal(invokeIn(emptyBook, "dnd", "setEnabled", true, at(true), 0).dispatch, undefined);
  assert.ok("error" in invokeIn(emptyBook, "dnd", "setEnabled", true, { status: "loading" }, 0).start);
});

test("the tile asks for the other state, and its detail says what still shows", () => {
  const off = slotOf(emptyBook, "dnd", at(false))!;
  assert.deepEqual([off.title, off.summary, off.symbol, off.toggle!.on, off.toggle!.action], ["Quiet", "off", "moon", false, { op: "setEnabled", input: true }]);
  const on = slotOf(emptyBook, "dnd", at(true))!;
  assert.deepEqual([on.summary, on.symbol, on.toggle!.on, on.toggle!.action], ["on", "moon.fill", true, { op: "setEnabled", input: false }]);
  const detail = detailOf(emptyBook, "dnd", at(true), null, "");
  assert.deepEqual([detail.title, detail.empty], ["Do Not Disturb", ""]);
  assert.deepEqual(detail.sections[0]!.rows.map((r) => r.key), ["critical"]);
});

test("the launcher's on and off send the same op", () => {
  const c = verticalCommands.find((x) => x.id === "do-not-disturb")!;
  assert.ok(c.kind === "choose" && "options" in c.source);
  assert.deepEqual(c.source.options.map((o) => [o.title, dnd.ops.setEnabled.parse(JSON.parse(o.id))]), [["on", true], ["off", false]]);
});
