/**
 * controls.json's one shared reader/writer: patches merge per vertical,
 * nothing goes out before the first read, one write at a time.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/store.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { savedEmpty, savedLoaded, savedParse, savedPatch, savedWrite, savedWritten } from "./store.ts";

const read = savedLoaded(savedEmpty, '{"night":{"on":true,"warmth":40}}');

test("a patch changes its own keys only", () => {
  const b = savedPatch(savedPatch(read, "night", { warmth: 60 }), "dnd", { on: true });
  assert.deepEqual(b.all, { night: { on: true, warmth: 60 }, dnd: { on: true } });
  assert.deepEqual(JSON.parse(savedWrite(b).text), b.all);
  assert.deepEqual(read.all, { night: { on: true, warmth: 40 } });
});

test("a patch that changes nothing writes nothing", () => {
  assert.equal(savedPatch(read, "night", { on: true }), read);
  assert.equal(savedWrite(read).text, "");
});

test("before the first read nothing is written; early patches go over the file", () => {
  const early = savedPatch(savedPatch(savedEmpty, "night", { warmth: 70 }), "dnd", { on: true });
  assert.equal(savedWrite(early).text, "");
  const b = savedLoaded(early, '{"night":{"on":true,"warmth":40},"awake":{"on":false}}');
  assert.deepEqual(b.all, { night: { on: true, warmth: 70 }, awake: { on: false }, dnd: { on: true } });
  assert.notEqual(savedWrite(b).text, "");
  assert.equal(savedLoaded(b, "{}"), b);
});

test("one write at a time; patches made meanwhile go out in the next", () => {
  const first = savedWrite(savedPatch(read, "dnd", { on: true }));
  const more = savedPatch(savedPatch(first.book, "dnd", { on: false }), "awake", { on: true });
  assert.equal(savedWrite(more).text, "");
  const second = savedWrite(savedWritten(more, true));
  assert.deepEqual(JSON.parse(second.text), { night: { on: true, warmth: 40 }, dnd: { on: false }, awake: { on: true } });
  assert.equal(savedWrite(savedWritten(second.book, true)).text, "");
});

test("a failed write's values go out with the next one", () => {
  const failed = savedWritten(savedWrite(savedPatch(read, "dnd", { on: true })).book, false);
  assert.deepEqual(JSON.parse(savedWrite(failed).text).dnd, { on: true });
});

test("garbage counts as absent, per entry", () => {
  for (const text of ["", "{", "[1]", "null"]) assert.deepEqual(savedParse(text), {});
  assert.deepEqual(savedParse('{"a":1,"b":[2],"c":{"on":true}}'), { c: { on: true } });
});
