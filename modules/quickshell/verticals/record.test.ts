/**
 * the record vertical: what a readback means, what a press asks for, and what
 * the tile and card say. the script and the encoder: ../tests/record-vm.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/record.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptRecord, record, recordClock, recordSeen, type RecordReadback, type RecordSeen } from "./record.ts";
import { detailOf, failText, invokeIn, invokeJson, observeIn, readOut, slotOf } from "./registry.ts";
import { adoptWith, begin, emptyBook, expire, failRequest, pendingOf, statusOf, type Book } from "./vertical.ts";

const at = new Date(2026, 11, 22, 14, 2, 30).getTime();
const path = "/shots/2026-12-22 Game.mp4";
const none: RecordSeen = { phase: "off", since: 0, path: "", output: "", sound: "", last: null };
const live: RecordSeen = { phase: "on", since: at, path, output: "eDP-1", sound: "sound", last: null };
const back = (seen: Partial<RecordSeen> = {}, over: Partial<RecordReadback> = {}): RecordReadback => ({ backend: true, seen: { ...none, ...seen }, asked: "", output: "eDP-1", labels: { "eDP-1": "Built-in" }, sound: true, panels: "", ...over });
const avail = (seen: Partial<RecordSeen> = {}, over: Partial<RecordReadback> = {}, generation = 1) => adoptWith(record, back(seen, over), generation);
const press = (book: Book, input: unknown, a = avail()) => invokeIn(book, "record", "setRecording", input, a, 0);
const idOf = (b: { start: unknown }): string => (b.start as { accepted: string }).accepted;

test("loading until systemd was asked, not installed, off, on", () => {
  assert.equal(adoptRecord(null), undefined);
  assert.equal(adoptRecord({ ...back(), seen: null }), undefined);
  assert.deepEqual(adoptRecord(back({}, { backend: false })), { unavailable: "Not installed" });
  const off = slotOf(emptyBook, "record", avail())!;
  assert.deepEqual([off.symbol, off.summary, off.toggle!.on], ["record.circle", "off", false]);
  const on = slotOf(emptyBook, "record", avail(live))!;
  assert.deepEqual([on.symbol, on.summary, on.toggle!.on], ["stop.circle.fill", "since 14:02", true]);
});

test("a start shows as starting, a stop as on until it's over", () => {
  const starting = slotOf(emptyBook, "record", avail({}, { asked: "start" }))!;
  assert.deepEqual([starting.summary, starting.toggle!.on], ["starting…", false]);
  assert.equal(slotOf(emptyBook, "record", avail({ phase: "starting" }))!.summary, "starting…");
  const stopping = slotOf(emptyBook, "record", avail(live, { asked: "stop" }))!;
  assert.deepEqual([stopping.summary, stopping.toggle!.on], ["saving…", true]);
  assert.equal(slotOf(emptyBook, "record", avail({ ...live, phase: "stopping" }))!.toggle!.on, true);
});

test("the keybind's area is on too", () => {
  const a = avail({ ...live, output: "", sound: "silent" });
  const out = readOut(emptyBook, "record", a) as { state: { on: boolean; hears: string; file: string; picture: string } };
  assert.deepEqual([out.state.on, out.state.hears, out.state.file, out.state.picture], [true, "silent", "2026-12-22 Game.mp4", "Part of the screen"]);
});

test("a start takes the focused output and the sound of the press, and applies once it records", () => {
  const b = press(emptyBook, true, avail({}, { sound: false, output: "DP-1" }));
  assert.deepEqual(b.dispatch!.target, { on: true, output: "DP-1", sound: false });
  const still = observeIn(b.book, "record", avail({ phase: "starting" }, { asked: "start" }, 2));
  assert.equal(still.requests[0]!.phase, "pending");
  assert.equal(observeIn(still, "record", avail({ ...live, output: "DP-1" }, {}, 3)).requests[0]!.phase, "applied");
});

test("a press to start is for the output shown, a press to stop for the recording", () => {
  const target = (seen: object, output: string): string => slotOf(emptyBook, "record", avail(seen, { output }))!.toggle!.target;
  assert.notEqual(target({}, "eDP-1"), target({}, "DP-1"));
  assert.equal(target(live, "eDP-1"), target(live, "DP-1"));
});

test("a stop applies once nothing records", () => {
  const b = press(emptyBook, false, avail(live));
  assert.equal(observeIn(b.book, "record", avail(live, { asked: "stop" }, 2)).requests[0]!.phase, "pending");
  assert.equal(observeIn(b.book, "record", avail({ ...live, phase: "stopping" }, {}, 3)).requests[0]!.phase, "pending");
  assert.equal(observeIn(b.book, "record", avail({}, {}, 4)).requests[0]!.phase, "applied");
});

test("a stop during a start replaces it, and is always sent", () => {
  const b = press(emptyBook, true);
  // even before a readback shows the start.
  for (const a of [avail(), avail({}, { asked: "start" }, 2)]) {
    const s = press(b.book, false, a);
    assert.deepEqual(s.dispatch!.target, { on: false, output: "eDP-1", sound: true });
    assert.deepEqual(statusOf(s.book, idOf(b)), { request: "record-1", vertical: "record", op: "setRecording", phase: "failed", reason: "replaced" });
    assert.equal(pendingOf(s.book, "record")!.id, idOf(s));
  }
  // the tile's own press: another op, or it would draw the start's spinner and take none.
  const tile = slotOf(b.book, "record", avail({}, { asked: "start" }, 2))!.toggle!;
  assert.deepEqual([tile.busy, tile.action], [false, { op: "stopRecording", input: null }]);
  const t = invokeIn(b.book, "record", tile.action.op, tile.action.input, avail({}, { asked: "start" }, 2), 0);
  assert.deepEqual(t.dispatch!.target, { on: false });
  assert.equal(failText("record", "setRecording", "replaced", {}), "stopped");
});

test("only a stop replaces, and only a start", () => {
  const starting = press(emptyBook, true).book;
  assert.deepEqual(press(starting, true).start, { error: "busy" });
  const stopping = press(emptyBook, false, avail(live)).book;
  for (const on of [true, false]) assert.deepEqual(press(stopping, on, avail(live)).start, { error: "busy" });
  assert.deepEqual(invokeIn(starting, "record", "setSound", false, avail(), 0).start, { error: "busy" });
  // a vertical that says nothing about it refuses, as before.
  const plain = { ...record, ops: { setRecording: { ...record.ops.setRecording, replaces: undefined } } };
  assert.deepEqual(begin(starting, plain as never, "setRecording", false, avail(), 0).start, { error: "busy" });
});

test("a start while something else records is refused, and says what", () => {
  for (const [seen, says] of [[{ output: "" }, "already recording part of the screen"], [{ output: "eDP-1" }, "already recording Built-in"]] as const) {
    const a = avail({ ...live, ...seen }, { output: "DP-1" });
    assert.deepEqual(press(emptyBook, true, a).start, { error: "busy" });
    assert.equal(failText("record", "setRecording", "busy", (a as { state: unknown }).state), says);
    assert.ok(press(emptyBook, false, a).dispatch, "a stop is of whatever records");
  }
  // one that came first doesn't settle ours: the script says ours didn't start.
  const ours = press(emptyBook, true).book;
  assert.equal(observeIn(ours, "record", avail({ ...live, output: "" }, {}, 2)).requests[0]!.phase, "pending");
});

test("already there is applied without a dispatch", () => {
  assert.equal(press(emptyBook, false).dispatch, undefined);
  assert.equal(press(emptyBook, true, avail(live)).dispatch, undefined);
  assert.ok(press(emptyBook, false, avail({ phase: "starting" })).dispatch, "another caller's start can be stopped");
});

test("bad input, no display, not installed", () => {
  assert.deepEqual(press(emptyBook, true, avail({}, { output: "" })).start, { error: "unavailable" });
  assert.equal(failText("record", "setRecording", "unavailable", { output: "" }), "no display to record");
  assert.ok("accepted" in press(emptyBook, false, avail(live, { output: "" })).start, "a stop needs no display");
  for (const text of ['"true"', "1", "", "{"]) assert.deepEqual(invokeJson(emptyBook, "record", "setRecording", text, avail(), 0).start, { error: "invalid" });
  assert.deepEqual(invokeJson(emptyBook, "record", "stopRecording", "true", avail(live), 0).start, { error: "invalid" });
  assert.deepEqual(press(emptyBook, true, avail({}, { backend: false })).start, { error: "unavailable" });
});

test("a failed start says so on the card; a slow stop isn't given up on early", () => {
  const b = press(emptyBook, true);
  assert.equal(detailOf(failRequest(b.book, idOf(b), "driver"), "record", avail({}, {}, 2), null, "").note, "couldn't record");
  assert.equal(failText("record", "setRecording", "driver", { phase: "on" }), "couldn't stop");
  const s = press(emptyBook, false, avail(live));
  assert.equal(expire(s.book, 95000).requests[0]!.phase, "pending");
});

test("one that ended by itself reads as off, and says whether it plays", () => {
  const early = avail({ last: { path, outcome: "early" } });
  assert.deepEqual([slotOf(emptyBook, "record", early)!.summary, slotOf(emptyBook, "record", early)!.toggle!.on], ["stopped early", false]);
  const last = (outcome: string) => (readOut(emptyBook, "record", avail({ last: { path, outcome } })) as { state: { last: string; broke: string } }).state;
  assert.deepEqual([last("early").last, last("early").broke], ["2026-12-22 Game.mp4", "early"]);
  // never offered as a file.
  assert.deepEqual([last("broken").last, last("broken").broke], ["", "broken"]);
  assert.deepEqual([last("saved").last, last("saved").broke], ["2026-12-22 Game.mp4", ""]);
  assert.equal(slotOf(emptyBook, "record", avail({ ...live, last: { path, outcome: "early" } }))!.summary, "since 14:02");
});

test("the card: which screen, sound switch, what isn't recorded, the last file", () => {
  const d = detailOf(emptyBook, "record", avail({ last: { path, outcome: "saved" } }), null, "");
  assert.equal(d.toggle!.on, false);
  assert.deepEqual(d.sections.map((s) => s.rows.map((r) => r.key)), [["screen", "sound", "panels"], ["last"]]);
  // Mixed rules and incomplete probes must not suppress the privacy warning.
  const panels = (p: string) => detailOf(emptyBook, "record", avail({}, { panels: p }), null, "").sections[0]!.rows.filter((r) => r.key === "panels").map((r) => r.detail);
  assert.deepEqual(panels("shown"), ["Includes panels and notifications"]);
  assert.deepEqual(panels("hidden"), ["Panels like this one aren't recorded"]);
  for (const p of ["", "either"]) assert.deepEqual(panels(p), ["May include panels and notifications"]);
  assert.equal(d.sections[0]!.rows[0]!.detail, "Built-in");
  assert.deepEqual(d.sections[0]!.rows[1]!.action, { op: "setSound", input: false });
  assert.equal(d.sections[1]!.rows[0]!.detail, "2026-12-22 Game.mp4");
  // recording one screen while another has the focus: the recorded one.
  const on = detailOf(emptyBook, "record", avail(live, { output: "DP-1" }), null, "");
  assert.deepEqual(on.sections[0]!.rows.map((r) => [r.key, r.detail]).slice(0, 2), [["since", "with sound"], ["screen", "Built-in"]]);
});

test("record-state's line", () => {
  const line = JSON.stringify({ path, output: "eDP-1", sound: "sound", encoder: "vaapi", phase: "on", since: at, last: null });
  assert.deepEqual(recordSeen(line), live);
  assert.deepEqual(recordSeen('{"phase":"off","since":0,"last":{"id":"x","path":"/a.mp4","outcome":"saved"}}'), { ...none, last: { path: "/a.mp4", outcome: "saved" } });
  for (const bad of ["", "{", "[]", "null", "{}", '{"phase":"maybe"}']) assert.equal(recordSeen(bad), null);
  assert.equal(recordClock(new Date(2026, 0, 1, 9, 5).getTime()), "09:05");
});
