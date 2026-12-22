/**
 * the mic vertical: what counts as muted, which microphone a mute lands on,
 * and the launcher's input chooser.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/mic.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { commands } from "../launcher/commands.ts";
import { providersFor, results } from "../launcher/results.ts";
import { mic, sourceId, type MicReadback } from "./mic.ts";
import { adoptIn, choicesOf, detailOf, invokeIn, invokeJson, observeIn, readOut, slotOf, statusIn } from "./registry.ts";
import { emptyBook, expire, type Availability } from "./vertical.ts";

const built = sourceId(56, "alsa.mic", 1);
const headset = sourceId(70, "bluez.headset", 2);
const raw = (over: Partial<MicReadback> = {}): MicReadback => ({
  backend: true,
  sources: [{ node: 56, name: "alsa.mic", gen: 1, label: "Digital Microphone" }, { node: 70, name: "bluez.headset", gen: 2, label: "Headset" }],
  current: 56,
  heard: { node: 56, muted: false },
  unread: false,
  confirmed: {},
  ...over,
});
let gen = 0;
const at = (over: Partial<MicReadback> = {}): Availability<unknown> => adoptIn("mic", raw(over), ++gen);
const tile = (a: Availability<unknown>) => slotOf(emptyBook, "mic", a)!;
const phase = (book: Parameters<typeof statusIn>[0], id = "mic-1") => {
  const s = statusIn(book, id) as { phase: string; reason?: string };
  return s.reason ? `${s.phase}: ${s.reason}` : s.phase;
};

test("blue is live, and the words say which", () => {
  const live = tile(at());
  assert.deepEqual([live.symbol, live.summary, live.toggle?.on], ["microphone.fill", "On", true]);
  const muted = tile(at({ heard: { node: 56, muted: true } }));
  assert.deepEqual([muted.symbol, muted.summary, muted.toggle?.on], ["microphone.slash.fill", "Muted", false]);
});

test("never muted without a reading of this very input", () => {
  const cases: [Partial<MicReadback>, string, string][] = [
    [{ backend: false, heard: { node: 56, muted: true } }, "unavailable", "Sound isn't running"],
    [{ sources: [], current: -1 }, "unavailable", "No microphone"],
    [{ current: 99 }, "unavailable", "No microphone"],
    [{ heard: null }, "loading", "…"],
    [{ heard: { node: 70, muted: true } }, "loading", "…"],
    [{ heard: null, unread: true }, "unavailable", "Can't read the microphone"],
  ];
  for (const [over, status, words] of cases) {
    const a = at(over);
    const t = tile(a);
    assert.deepEqual([a.status, t.summary, t.symbol, t.toggle], [status, words, "microphone.fill", null]);
    assert.deepEqual(invokeIn(emptyBook, "mic", "setMuted", true, a, 0).start, { error: "unavailable" });
  }
  assert.equal(adoptIn("mic", null, 1).status, "loading");
});

test("a mute applies only on its own readback of the node it was sent to", () => {
  const b = invokeJson(emptyBook, "mic", "setMuted", "true", at(), 0);
  assert.deepEqual(b.dispatch?.target, { id: built, node: 56, muted: true });
  const see = (over: Partial<MicReadback>) => phase(observeIn(b.book, "mic", at(over)));
  const muted = { heard: { node: 56, muted: true } };
  assert.equal(see(muted), "pending", "someone else's mute isn't this request's proof");
  assert.equal(see({ ...muted, confirmed: { "mic-1": { node: 56, muted: true, final: false } } }), "applied");
  assert.equal(see({ confirmed: { "mic-1": { node: 70, muted: true, final: true } } }), "pending");
  assert.equal(see({ confirmed: { "mic-1": { node: 56, muted: false, final: false } } }), "pending");
  assert.equal(see({ confirmed: { "mic-1": { node: 56, muted: false, final: true } } }), "failed: driver");
  assert.equal(phase(expire(b.book, 4000)), "failed: timeout");
});

test("muting what already reads as muted is still written and confirmed", () => {
  assert.ok(invokeIn(emptyBook, "mic", "setMuted", true, at({ heard: { node: 56, muted: true } }), 0).dispatch);
});

test("a press lands on the microphone it was on, or nowhere", () => {
  const press = tile(at()).toggle!.action;
  assert.deepEqual(press, { op: "setMuted", input: { id: built, muted: true } });
  const swapped = at({ current: 70, heard: { node: 70, muted: false } });
  assert.deepEqual(invokeIn(emptyBook, "mic", press.op, press.input, swapped, 0).start, { error: "stale" });
  // same node id, another microphone; and the same one, unplugged and back.
  for (const again of [{ node: 56, name: "usb.mic", gen: 3, label: "USB" }, { node: 56, name: "alsa.mic", gen: 3, label: "Digital Microphone" }]) {
    const recycled = at({ sources: [again] });
    assert.deepEqual(invokeIn(emptyBook, "mic", press.op, press.input, recycled, 0).start, { error: "stale" });
    assert.deepEqual(invokeIn(emptyBook, "mic", "selectInput", built, recycled, 0).start, { error: "stale" });
  }
  // the default changes once it's under way: never "applied" on the new one.
  const b = invokeIn(emptyBook, "mic", press.op, press.input, at(), 0);
  const after = observeIn(b.book, "mic", at({ current: 70, heard: { node: 70, muted: true }, confirmed: { "mic-1": { node: 56, muted: true, final: false } } }));
  assert.equal(phase(after), "failed: disappeared");
});

test("only a boolean, or a handle with one", () => {
  for (const bad of [null, 0, 1, "true", {}, { id: built }, { muted: true }, { id: 56, muted: true }, { id: "56", muted: true }, [true]])
    assert.deepEqual(invokeIn(emptyBook, "mic", "setMuted", bad, at(), 0).start, { error: "invalid" }, JSON.stringify(bad));
  for (const bad of [null, 56, "56", ""]) assert.deepEqual(invokeIn(emptyBook, "mic", "selectInput", bad, at(), 0).start, { error: "invalid" });
});

test("choosing an input: named node, applied once it's the default, gone if it goes", () => {
  const b = invokeIn(emptyBook, "mic", "selectInput", headset, at(), 0);
  assert.deepEqual(b.dispatch?.target, { id: headset, node: 70 });
  assert.equal(phase(observeIn(b.book, "mic", at())), "pending");
  assert.equal(phase(observeIn(b.book, "mic", at({ current: 70, heard: { node: 70, muted: false } }))), "applied");
  assert.equal(phase(observeIn(b.book, "mic", at({ sources: [raw().sources[0]!] }))), "failed: disappeared");
  assert.equal(invokeIn(emptyBook, "mic", "selectInput", built, at(), 0).dispatch, undefined, "already the default");
});

test("the detail card: one switch, the inputs, the state in words on the one in use", () => {
  const d = detailOf(emptyBook, "mic", at({ heard: { node: 56, muted: true } }), null, "");
  assert.equal(d.toggle?.on, false);
  assert.deepEqual(d.sections.map((s) => [s.title, s.rows.map((r) => [r.label, r.detail, r.checked])]), [["Input", [["Digital Microphone", "Muted", true], ["Headset", "", false]]]]);
  const refused = detailOf(emptyBook, "mic", at(), { op: "setMuted", input: { id: headset, muted: true }, reason: "stale" }, "");
  assert.equal(refused.note, "The microphone changed, try again");
});

test("read out: handles, no node ids or names", () => {
  assert.deepEqual((readOut(emptyBook, "mic", at()) as { state: unknown }).state, {
    muted: false,
    current: built,
    inputs: [{ id: built, label: "Digital Microphone" }, { id: headset, label: "Headset" }],
  });
});

test("the launcher's rows run exactly these checked ops", () => {
  const scope = (commandId: string) => ({ kind: "command", commandId }) as const;
  assert.deepEqual(providersFor(scope("mic-input"), commands), ["vertical:mic"]);
  const rows = (id: string) => results({ query: "", scope: scope(id), apps: [], commands, providers: { "vertical:mic": choicesOf("mic", at()) } });
  assert.deepEqual(rows("mic-input").map((r) => [r.title, r.subtitle]), [["Digital Microphone", "current"], ["Headset", ""]]);
  const run = (id: string, i: number) => {
    const a = rows(id)[i]!.action;
    assert.equal(a.kind, "exec");
    const argv = (a as { steps: readonly (readonly string[])[] }).steps[0]!;
    assert.deepEqual(argv.slice(0, 6), ["qs", "ipc", "call", "controls", "invoke", "mic"]);
    return invokeJson(emptyBook, "mic", argv[6]!, argv[7]!, at(), 0).dispatch?.target;
  };
  assert.deepEqual(run("mic-input", 1), { id: headset, node: 70 });
  assert.deepEqual([run("mic-mute", 0), run("mic-mute", 1)], [true, false].map((muted) => ({ id: built, node: 56, muted })));
  assert.equal(mic.commands.length, 2);
});
