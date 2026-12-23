/**
 *   node --experimental-strip-types --test modules/quickshell/verticals/awake.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { awake, awakeClock, type AwakeReadback } from "./awake.ts";
import { detailOf, failText, invokeIn, observeIn, readOut, slotOf } from "./registry.ts";
import { commandsOf } from "./commands.ts";
import { adoptWith, emptyBook, failRequest, statusOf, type Book } from "./vertical.ts";

const off: AwakeReadback = { on: false, holding: false, minutes: 0, until: 0, by: "", lost: false };
const always: AwakeReadback = { on: true, holding: true, minutes: 0, until: 0, by: "awake-1", lost: false };
const end = new Date(2026, 11, 22, 15, 4).getTime();
const hour: AwakeReadback = { on: true, holding: true, minutes: 60, until: end, by: "awake-1", lost: false };
const ready = (s: AwakeReadback, generation = 1) => adoptWith(awake, s, generation);
const phase = (book: Book, id: string) => (statusOf(book, id) as { phase: string }).phase;

test("input is checked: a boolean, or whole minutes up to a day", () => {
  const start = (op: string, input: unknown) => invokeIn(emptyBook, "awake", op, input, ready(off), 0).start;
  for (const bad of [-1, 1.5, 1441, NaN, "15", null, true]) assert.deepEqual(start("setFor", bad), { error: "invalid" }, String(bad));
  for (const bad of [1, "true", null]) assert.deepEqual(start("setEnabled", bad), { error: "invalid" }, String(bad));
  for (const good of [0, 1440]) assert.ok("accepted" in start("setFor", good));
});

test("on is applied only once both locks are held for this request", () => {
  const b = invokeIn(emptyBook, "awake", "setEnabled", true, ready(off), 0);
  assert.deepEqual(b.dispatch?.target, true);
  const starting = observeIn(b.book, "awake", ready({ ...off, holding: true, by: "awake-1" }, 2));
  assert.equal(phase(starting, "awake-1"), "pending");
  assert.equal(phase(observeIn(starting, "awake", ready(always, 3)), "awake-1"), "applied");
  assert.equal(phase(observeIn(starting, "awake", ready({ ...always, by: "awake-0" }, 3)), "awake-1"), "pending");
});

test("off is applied only once the helper is gone", () => {
  const b = invokeIn(emptyBook, "awake", "setEnabled", false, ready(always), 0);
  const ending = observeIn(b.book, "awake", ready({ ...off, holding: true }, 2));
  assert.equal(phase(ending, "awake-1"), "pending");
  assert.equal(phase(observeIn(ending, "awake", ready(off, 3)), "awake-1"), "applied");
});

test("what already holds isn't sent again, but the same hour restarts", () => {
  const sent = (op: string, input: unknown, s: AwakeReadback) => invokeIn(emptyBook, "awake", op, input, ready(s), 0).dispatch !== undefined;
  assert.equal(sent("setEnabled", true, always), false);
  assert.equal(sent("setEnabled", false, off), false);
  assert.equal(sent("setFor", 0, always), false);
  assert.equal(sent("setEnabled", true, hour), true);
  assert.equal(sent("setFor", 0, hour), true);
  assert.equal(sent("setFor", 60, hour), true);
});

test("the tile: glyph and words for off, on, a limit and a lost lock", () => {
  const seen = (s: AwakeReadback) => {
    const m = slotOf(emptyBook, "awake", ready(s))!;
    return [m.symbol, m.summary, m.toggle!.on, m.toggle!.action];
  };
  const turn = (input: boolean) => ({ op: "setEnabled", input });
  assert.deepEqual(seen(off), ["cup.and.saucer", "off", false, turn(true)]);
  assert.deepEqual(seen(always), ["cup.and.saucer.fill", "on", true, turn(false)]);
  assert.deepEqual(seen(hour), ["cup.and.saucer.fill", "until 15:04", true, turn(false)]);
  assert.deepEqual(seen({ ...off, lost: true }), ["cup.and.saucer", "stopped", false, turn(true)]);
  assert.equal(awakeClock(new Date(2026, 0, 1, 9, 5).getTime()), "09:05");
});

test("the card: a header switch, one checked choice, what it stops", () => {
  const checked = (s: AwakeReadback) => {
    const d = detailOf(emptyBook, "awake", ready(s), null, "");
    assert.notEqual(d.toggle, null);
    return d.sections[0]!.rows.filter((r) => r.checked).map((r) => [r.key, r.detail]);
  };
  assert.deepEqual(checked(off), []);
  assert.deepEqual(checked(always), [["always", ""]]);
  assert.deepEqual(checked(hour), [["for-60", "until 15:04"]]);
  assert.deepEqual(detailOf(emptyBook, "awake", ready(off), null, "").sections[1]!.rows.map((r) => [r.label, r.detail]), [["The power button and Sleep still work", ""]]);
});

test("a lock that can't be taken says so and stays off", () => {
  const b = invokeIn(emptyBook, "awake", "setFor", 15, ready(off), 0);
  const book = failRequest(b.book, "awake-1", "driver");
  const out = readOut(book, "awake", ready({ ...off, lost: true }, 2)) as { state: unknown; failure: unknown };
  assert.deepEqual(out.state, { enabled: false, until: null });
  assert.deepEqual(out.failure, { request: "awake-1", reason: "driver" });
  assert.equal(failText("awake", "setFor", "driver", off), "didn't work · retry");
});

test("every launcher choice is input its op takes", () => {
  for (const c of commandsOf([awake])) {
    assert.ok(c.kind === "choose" && "options" in c.source);
    const [op, input] = c.steps[0]!.slice(6);
    for (const o of c.source.options) {
      const value: unknown = JSON.parse(input!.replace("{id}", o.id));
      assert.notEqual(awake.ops[op as "setFor"].parse(value), undefined, `${c.id} ${o.id}`);
    }
  }
});

test("a failure is said once: at the top for the switch, on its row for a choice", () => {
  const said = (op: string, input: unknown) => {
    const { book } = invokeIn(emptyBook, "awake", op, input, ready(off), 0);
    const d = detailOf(failRequest(book, "awake-1", "driver"), "awake", ready({ ...off, lost: true }, 2), null, "");
    return [d.note, ...d.sections[0]!.rows.map((r) => (r.error ? r.key : ""))].filter((x) => x !== "");
  };
  assert.deepEqual(said("setEnabled", true), ["didn't work · retry"]);
  assert.deepEqual(said("setFor", 0), ["always"]);
  assert.deepEqual(said("setFor", 60), ["for-60"]);
});

test("the helper holds logind's idle lock only: a sleep lock would refuse an asked-for suspend", () => {
  const c = readFileSync(new URL("awake-hold.c", import.meta.url), "utf8");
  assert.deepEqual(c.match(/"(idle|sleep|shutdown|handle-)[^"]*"/g), ['"idle"']);
});
