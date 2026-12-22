/**
 * controls.json's one reader/writer: read once, patches merge per vertical,
 * one write at a time and only of changes, a failed write retried by the next
 * save. Registry.qml's half (setting a broken file aside, the flush when the
 * shell goes) needs a real shell.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/store.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SavedBook } from "./store.ts";
import { savedEmpty, savedNext, savedParse, savedPatch, savedRead, savedWritten } from "./store.ts";

const night = { night: { on: true, warmth: 40 } };
const read = savedRead(savedEmpty, night);

/** writes until there's nothing left to; the texts written. */
function drain(book: SavedBook): { book: SavedBook; texts: string[] } {
  const texts: string[] = [];
  for (let step = savedNext(book); ; step = savedNext(book)) {
    if (step.text === "") return { book, texts };
    assert.ok(texts.push(step.text) < 9, "never settles");
    book = savedWritten(step.book, true);
  }
}

test("a patch changes its own keys only", () => {
  const b = savedPatch(savedPatch(read, "night", { warmth: 60 }), "dnd", { on: true });
  assert.deepEqual(b.all, { night: { on: true, warmth: 60 }, dnd: { on: true } });
  assert.deepEqual(drain(b).texts.map((t) => JSON.parse(t)), [b.all]);
  assert.deepEqual(read.all, night);
});

test("an unchanged book writes nothing", () => {
  assert.equal(savedNext(read).text, "");
  assert.equal(savedNext(savedPatch(read, "night", { on: true })).text, "");
  assert.equal(savedNext(savedRead(savedEmpty, {})).text, "", "nor a fresh profile");
});

test("before the read nothing is written; early patches go over what it finds", () => {
  const early = savedPatch(savedPatch(savedEmpty, "night", { warmth: 70 }), "dnd", { on: true });
  assert.equal(savedNext(early).text, "");
  assert.deepEqual(early.all, { night: { warmth: 70 }, dnd: { on: true } });
  const b = savedRead(early, { night: { on: true, warmth: 40 }, awake: { on: false } });
  assert.deepEqual(b.all, { night: { on: true, warmth: 70 }, awake: { on: false }, dnd: { on: true } });
  assert.deepEqual(JSON.parse(savedNext(b).text), b.all);
});

test("one write at a time; patches made meanwhile share the next", () => {
  let b = savedNext(savedPatch(read, "dnd", { n: 0 })).book;
  for (let n = 1; n < 50; n++) b = savedPatch(b, "dnd", { n });
  assert.equal(savedNext(b).text, "");
  assert.deepEqual(drain(savedWritten(b, true)).texts.map((t) => JSON.parse(t).dnd), [{ n: 49 }]);
});

test("A, B, A settles, wherever the first A's write is", () => {
  const start = savedPatch(savedRead(savedEmpty, { x: { v: 0 } }), "x", { v: "A" });
  const back = (b: SavedBook) => savedPatch(savedPatch(b, "x", { v: "B" }), "x", { v: "A" });
  assert.equal(drain(back(start)).texts.length, 1);
  const during = drain(savedWritten(back(savedNext(start).book), true));
  assert.deepEqual(during.texts, []);
  assert.deepEqual(drain(back(during.book)).texts, []);
  assert.deepEqual(drain(savedPatch(during.book, "x", { v: "C" })).texts.map((t) => JSON.parse(t)), [{ x: { v: "C" } }]);
});

test("a failed write keeps its patches; the next save retries, with a text FileView takes", () => {
  let b = savedPatch(read, "dnd", { on: true });
  let last = "";
  for (let i = 0; i < 3; i++) {
    const step = savedNext(b);
    assert.notEqual(step.text, last);
    assert.deepEqual(JSON.parse(step.text), { night: night.night, dnd: { on: true } });
    last = step.text;
    // the same save again
    b = savedPatch(savedWritten(step.book, false), "dnd", { on: true });
  }
  b = savedPatch(b, "night", { warmth: 9 });
  assert.deepEqual(JSON.parse(drain(b).texts[0]!), { night: { on: true, warmth: 9 }, dnd: { on: true } });
});

test("what doesn't parse says why; a blank file is an empty one", () => {
  for (const text of ['{"night":', "[1]", "null", '{"night":3}']) assert.ok("error" in savedParse(text), text);
  assert.deepEqual(savedParse('{"a":{"x":1},"b":[2]}'), { error: '"b" isn\'t an object' });
  assert.deepEqual(savedParse('{"c":{"on":true}}'), { all: { c: { on: true } } });
  for (const text of ["", "\n"]) assert.deepEqual(savedParse(text), { all: {} });
});
