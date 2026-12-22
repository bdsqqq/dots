/**
 * controls.json's one shared reader/writer: patches merge per vertical,
 * nothing goes out before the first read, one read or write at a time, a hand
 * edit is adopted and a broken file is never written over.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/store.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SavedBook } from "./store.ts";
import { savedEmpty, savedNext, savedParse, savedPatch, savedRead, savedTouched, savedUnread, savedWritten } from "./store.ts";

const read = savedRead(savedEmpty, '{"night":{"on":true,"warmth":40}}');

/** a file under a book: does what savedNext says until it says nothing. */
function run(book: SavedBook, disk: { text: string | null; writes: string[] }): SavedBook {
  for (let i = 0; i < 20; i++) {
    const step = savedNext(book);
    book = step.book;
    if (step.read) book = savedRead(book, disk.text);
    else if (step.text !== "") {
      disk.writes.push(step.text);
      disk.text = step.text;
      book = savedWritten(book, true);
    } else return book;
  }
  throw new Error("never settles");
}
const file = (text: string | null) => ({ text, writes: [] as string[] });

test("a patch changes its own keys only", () => {
  const b = savedPatch(savedPatch(read, "night", { warmth: 60 }), "dnd", { on: true });
  assert.deepEqual(b.all, { night: { on: true, warmth: 60 }, dnd: { on: true } });
  assert.deepEqual(JSON.parse(savedNext(b).text), b.all);
  assert.deepEqual(read.all, { night: { on: true, warmth: 40 } });
});

test("a patch that changes nothing writes nothing", () => {
  assert.equal(savedPatch(read, "night", { on: true }), read);
  assert.deepEqual([savedNext(read).read, savedNext(read).text], [false, ""]);
});

test("before the first read nothing is written; early patches go over the file", () => {
  const early = savedPatch(savedPatch(savedEmpty, "night", { warmth: 70 }), "dnd", { on: true });
  assert.deepEqual([savedNext(early).read, savedNext(early).text], [false, ""]);
  const b = savedRead(early, '{"night":{"on":true,"warmth":40},"awake":{"on":false}}');
  assert.deepEqual(b.all, { night: { on: true, warmth: 70 }, awake: { on: false }, dnd: { on: true } });
  assert.deepEqual(JSON.parse(savedNext(b).text), b.all);
});

test("one write at a time, then a read; patches made meanwhile go out in the next", () => {
  const first = savedNext(savedPatch(read, "dnd", { on: true }));
  const more = savedPatch(savedPatch(first.book, "dnd", { on: false }), "awake", { on: true });
  assert.equal(savedNext(more).text, "");
  const reread = savedNext(savedWritten(more, true));
  assert.equal(reread.read, true);
  assert.equal(savedNext(reread.book).read, false, "and nothing over a running read");
  const second = savedNext(savedRead(reread.book, first.text));
  assert.deepEqual(JSON.parse(second.text), { night: { on: true, warmth: 40 }, dnd: { on: false }, awake: { on: true } });
});

test("A, B, A while A is written writes A once, and later patches still go out (S13)", () => {
  const disk = file('{"x":{"v":0}}');
  const sending = savedNext(savedPatch(savedRead(savedEmpty, disk.text), "x", { v: "A" }));
  disk.text = sending.text;
  let b = savedPatch(savedPatch(sending.book, "x", { v: "B" }), "x", { v: "A" });
  b = run(savedWritten(b, true), disk);
  assert.deepEqual(disk.writes, []);
  b = run(savedPatch(b, "x", { v: "C" }), disk);
  assert.deepEqual(disk.writes.map((t) => JSON.parse(t)), [{ x: { v: "C" } }]);
});

test("a failed write waits for the next patch, the same one too, and rereads first", () => {
  const failed = savedWritten(savedNext(savedPatch(read, "dnd", { on: true })).book, false);
  assert.deepEqual([savedNext(failed).read, savedNext(failed).text], [false, ""]);
  assert.deepEqual(failed.all["dnd"], { on: true });
  for (const [id, patch] of [["dnd", { on: true }], ["night", { warmth: 9 }]] as const) {
    const disk = file('{"night":{"on":true,"warmth":40}}');
    const again = savedPatch(failed, id, patch);
    assert.equal(savedNext(again).read, true);
    run(again, disk);
    assert.deepEqual(JSON.parse(disk.text!).dnd, { on: true });
  }
});

test("a hand edit is adopted, with only unwritten patches over it (S20)", () => {
  const disk = file('{"night":{"on":false,"warmth":40},"mine":{"k":1}}');
  let b = run(savedTouched(read), disk);
  assert.deepEqual(b.all, { night: { on: false, warmth: 40 }, mine: { k: 1 } });
  assert.deepEqual(disk.writes, [], "adopting writes nothing");
  // a patch between the edit and its read
  disk.text = '{"night":{"on":true,"warmth":55}}';
  b = run(savedPatch(savedTouched(b), "dnd", { on: true }), disk);
  assert.deepEqual(JSON.parse(disk.text), { night: { on: true, warmth: 55 }, dnd: { on: true } });
  assert.equal(run(savedTouched(b), disk).all, b.all, "our own write read back changes nothing");
});

test("a file that doesn't parse is never written over, at the start or later (S20)", () => {
  for (const text of ['{"night":', "[1]", "null", '{"night":3}']) {
    for (const from of [savedEmpty, savedTouched(read)]) {
      const disk = file(text);
      let b = from.reading ? savedRead(from, text) : run(from, disk);
      assert.notEqual(b.broken, "", text);
      assert.ok(b.ready);
      assert.deepEqual(b.all, from.all, "the last good values stay");
      b = run(savedPatch(b, "dnd", { on: true }), disk);
      assert.deepEqual(b.all["dnd"], { on: true });
      assert.equal(disk.text, text);
      disk.text = '{"night":{"on":false}}';
      b = run(savedTouched(b), disk);
      assert.equal(b.broken, "");
      assert.deepEqual(JSON.parse(disk.text), { night: { on: false }, dnd: { on: true } });
    }
  }
  assert.equal(savedNext(savedPatch(savedUnread(savedEmpty, "denied"), "dnd", { on: true })).text, "");
});

test("a missing or blank file: values stay, the next patch writes them all", () => {
  for (const text of [null, "", "\n"]) {
    const disk = file(text);
    let b = run(savedTouched(read), disk);
    assert.deepEqual([b.all, disk.writes.length], [read.all, 0]);
    b = run(savedPatch(b, "dnd", { on: true }), disk);
    assert.deepEqual(JSON.parse(disk.text!), { night: { on: true, warmth: 40 }, dnd: { on: true } });
  }
});

test("an entry that isn't an object fails the file and is named", () => {
  assert.deepEqual(savedParse('{"a":{"x":1},"b":[2]}'), { error: '"b" isn\'t an object' });
  assert.deepEqual(savedParse('{"c":{"on":true}}'), { all: { c: { on: true } } });
});
