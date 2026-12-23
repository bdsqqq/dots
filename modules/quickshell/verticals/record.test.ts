/**
 * the record vertical: what a readback means, what a press asks for, and what
 * the tile and card say.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/record.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptRecord, record, recordClock, recordLine, type RecordReadback } from "./record.ts";
import { detailOf, failText, invokeIn, invokeJson, observeIn, readOut, slotOf } from "./registry.ts";
import { adoptWith, emptyBook, failRequest } from "./vertical.ts";

const at = new Date(2026, 11, 22, 14, 2, 30).getTime();
const back = (over: Partial<RecordReadback> = {}): RecordReadback => ({ backend: true, live: null, output: "eDP-1", sound: true, last: "", broke: false, ...over });
const live = { since: at, path: "/shots/2026-12-22 Game.mp4", sound: "sound" };
const avail = (over: Partial<RecordReadback> = {}, generation = 1) => adoptWith(record, back(over), generation);
const start = (over: Partial<RecordReadback> = {}, input: unknown = true) => invokeIn(emptyBook, "record", "setRecording", input, avail(over), 0);

test("loading, not installed, off, on", () => {
  assert.equal(adoptRecord(null), undefined);
  assert.deepEqual(adoptRecord(back({ backend: false })), { unavailable: "Not installed" });
  const off = slotOf(emptyBook, "record", avail())!;
  assert.deepEqual([off.symbol, off.summary, off.toggle!.on], ["record.circle", "off", false]);
  const on = slotOf(emptyBook, "record", avail({ live }))!;
  assert.deepEqual([on.symbol, on.summary, on.toggle!.on], ["stop.circle.fill", "since 14:02", true]);
});

test("the keybind's recording is on too, its sound unknown", () => {
  const a = avail({ live: { ...live, sound: "" } });
  const out = readOut(emptyBook, "record", a) as { state: { on: boolean; hears: string; file: string } };
  assert.deepEqual([out.state.on, out.state.hears, out.state.file], [true, "", "2026-12-22 Game.mp4"]);
  assert.equal(detailOf(emptyBook, "record", a, null, "").sections[0]!.rows[0]!.detail, "");
});

test("a start names the output and sound of the press, and applies on a live encoder", () => {
  const b = start({ sound: false });
  assert.deepEqual(b.dispatch!.target, { on: true, output: "eDP-1", sound: false });
  const still = observeIn(b.book, "record", avail({ output: "DP-1" }, 2));
  assert.equal(still.requests[0]!.phase, "pending");
  assert.equal(observeIn(still, "record", avail({ live }, 3)).requests[0]!.phase, "applied");
});

test("a stop applies once nothing records", () => {
  const b = start({ live }, false);
  assert.equal(observeIn(b.book, "record", avail({ live }, 2)).requests[0]!.phase, "pending");
  assert.equal(observeIn(b.book, "record", avail({ last: live.path }, 3)).requests[0]!.phase, "applied");
});

test("already there is applied without a dispatch", () => {
  assert.equal(start({}, false).dispatch, undefined);
  assert.equal(start({ live }).dispatch, undefined);
});

test("refusals: no display, not a boolean, not installed", () => {
  assert.deepEqual(start({ output: "" }).start, { error: "unavailable" });
  assert.equal(failText("record", "setRecording", "unavailable", { output: "" }), "no display to record");
  assert.ok("accepted" in start({ output: "", live }, false).start, "a stop needs no display");
  for (const text of ['"true"', "1", "", "{"]) assert.deepEqual(invokeJson(emptyBook, "record", "setRecording", text, avail(), 0).start, { error: "invalid" });
  assert.deepEqual(start({ backend: false }).start, { error: "unavailable" });
});

test("a failed start says so on the card", () => {
  const b = start();
  const id = (b.start as { accepted: string }).accepted;
  assert.equal(detailOf(failRequest(b.book, id, "driver"), "record", avail({}, 2), null, "").note, "couldn't record");
  assert.equal(failText("record", "setRecording", "driver", { on: true }), "couldn't stop");
});

test("an encoder that died reads as off, and as stopped early until the next one", () => {
  const a = avail({ broke: true, last: live.path });
  assert.equal(slotOf(emptyBook, "record", a)!.summary, "stopped early");
  assert.equal(slotOf(emptyBook, "record", a)!.toggle!.on, false);
  assert.equal(slotOf(emptyBook, "record", avail({ broke: true, live }))!.summary, "since 14:02");
});

test("the card: sound switch, what isn't recorded, the last file", () => {
  const d = detailOf(emptyBook, "record", avail({ last: live.path }), null, "");
  assert.equal(d.toggle!.on, false);
  assert.deepEqual(d.sections.map((s) => s.rows.map((r) => r.key)), [["sound", "hidden"], ["last"]]);
  assert.deepEqual(d.sections[0]!.rows[0]!.action, { op: "setSound", input: false });
  assert.equal(d.sections[1]!.rows[0]!.detail, "2026-12-22 Game.mp4");
});

test("the watcher's line", () => {
  assert.deepEqual(recordLine("412\t1798000000\tsilent\t/a b/c\td.mp4"), { pid: "412", since: 1798000000000, sound: "silent", path: "/a b/c\td.mp4" });
  assert.deepEqual(recordLine("412\t1798000000\t\t/a.mp4")!.sound, "");
  for (const bad of ["", "x\t1\t\t/a", "412"]) assert.equal(recordLine(bad), null);
  assert.equal(recordClock(new Date(2026, 0, 1, 9, 5).getTime()), "09:05");
});
