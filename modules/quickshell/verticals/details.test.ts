/**
 * the bluetooth, sound, display and battery verticals, and the detail view
 * model every card renders (registry.ts detailOf).
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/details.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { adoptIn, detailOf, faceOf, invokeIn, invokeJson, observeIn, rangeCall, readOut, statusIn } from "./registry.ts";
import { emptyBook, type Availability } from "./vertical.ts";
import { deviceId } from "./bluetooth.ts";
import { sinkId } from "./sound.ts";

let gen = 0;
const at = (id: string, raw: unknown): Availability<unknown> => adoptIn(id, raw, ++gen);

const bt = (over: object = {}) => ({
  backend: true, powered: true, scanning: false,
  devices: [
    { address: "AA:BB:CC:00:11:22", name: "buds", connected: false, battery: 80 },
    { address: "AA:BB:CC:00:11:33", name: "pad", connected: true },
  ],
  ...over,
});
const snd = (over: object = {}) => ({
  backend: true, current: 41,
  sinks: [{ node: 41, name: "alsa.speakers", label: "Speakers" }, { node: 52, name: "bluez.buds", label: "buds" }],
  muted: false, volume: 0.5, ...over,
});

test("bluetooth: connected first, opaque ids, no addresses published", () => {
  const a = at("bluetooth", bt());
  const out = JSON.stringify(readOut(emptyBook, "bluetooth", a));
  assert.ok(!out.includes("AA:BB"), "addresses never leave");
  const s = (a as { state: { devices: { name: string; id: string }[] } }).state;
  assert.deepEqual(s.devices.map((d) => d.name), ["pad", "buds"]);
  assert.equal(s.devices[1]!.id, deviceId("aa:bb:cc:00:11:22"));
  assert.deepEqual(adoptIn("bluetooth", { backend: false }, 1), { status: "unavailable", reason: "no bluetooth adapter" });
});

test("bluetooth: setConnected checks membership, resolves the address, settles on readback", () => {
  const id = deviceId("AA:BB:CC:00:11:22");
  assert.deepEqual(invokeIn(emptyBook, "bluetooth", "setConnected", { id: "bzzzz", connected: true }, at("bluetooth", bt()), 0).start, { error: "stale" });
  assert.deepEqual(invokeIn(emptyBook, "bluetooth", "setConnected", { id, connected: "yes" }, at("bluetooth", bt()), 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "bluetooth", "setConnected", { id, connected: true }, at("bluetooth", bt({ powered: false })), 0).start, { error: "unavailable" });
  const b = invokeJson(emptyBook, "bluetooth", "setConnected", JSON.stringify({ id, connected: true }), at("bluetooth", bt()), 0);
  assert.deepEqual(b.start, { accepted: "bluetooth-1" });
  assert.deepEqual(b.dispatch?.target, { address: "AA:BB:CC:00:11:22", connected: true });
  // an older readback doesn't settle it; a fresh unchanged one keeps it pending; a matching one applies.
  let book = observeIn(b.book, "bluetooth", at("bluetooth", bt()));
  assert.equal((statusIn(book, "bluetooth-1") as { phase: string }).phase, "pending");
  const on = bt({ devices: [{ address: "AA:BB:CC:00:11:22", name: "buds", connected: true }] });
  book = observeIn(book, "bluetooth", at("bluetooth", on));
  assert.equal((statusIn(book, "bluetooth-1") as { phase: string }).phase, "applied");
});

test("bluetooth: scan and power", () => {
  const b = invokeIn(emptyBook, "bluetooth", "setScanning", true, at("bluetooth", bt()), 0);
  assert.ok(b.dispatch);
  const book = observeIn(b.book, "bluetooth", at("bluetooth", bt({ scanning: true })));
  assert.equal((statusIn(book, "bluetooth-1") as { phase: string }).phase, "applied");
  assert.equal(invokeIn(emptyBook, "bluetooth", "setEnabled", true, at("bluetooth", bt()), 0).dispatch, undefined, "noop: already on");
  assert.deepEqual(invokeIn(emptyBook, "bluetooth", "setScanning", true, at("bluetooth", bt({ powered: false })), 0).start, { error: "unavailable" });
});

test("sound: recycled node ids are stale, volume bounds, mute targets the sink it was sent to", () => {
  const speakers = sinkId(41, "alsa.speakers");
  const buds = sinkId(52, "bluez.buds");
  const a = at("sound", snd());
  assert.deepEqual(invokeIn(emptyBook, "sound", "selectOutput", sinkId(52, "something.else"), a, 0).start, { error: "stale" });
  const sel = invokeIn(emptyBook, "sound", "selectOutput", buds, a, 0);
  assert.deepEqual(sel.dispatch?.target, { node: 52 });
  assert.equal((statusIn(observeIn(sel.book, "sound", at("sound", snd({ current: 52 }))), "sound-1") as { phase: string }).phase, "applied");
  for (const bad of [-1, 101, Number.NaN, "50"]) assert.deepEqual(invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: bad }, a, 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "setVolume", { id: buds, percent: 30 }, a, 0).start, { error: "unavailable" }, "only the default sink");
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 30 }, a, 0);
  assert.equal((statusIn(observeIn(v.book, "sound", at("sound", snd({ volume: 0.3 }))), "sound-1") as { phase: string }).phase, "applied");
  const m = invokeIn(emptyBook, "sound", "setMuted", true, a, 0);
  assert.deepEqual(m.dispatch?.target, { node: 41, muted: true });
  const moved = observeIn(m.book, "sound", at("sound", snd({ current: 52, muted: true })));
  assert.deepEqual(statusIn(moved, "sound-1"), { request: "sound-1", vertical: "sound", op: "setMuted", phase: "failed", reason: "disappeared" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd({ muted: null, volume: null })), 0).start, { error: "unavailable" });
});

test("display: 3–100, ±1 applies", () => {
  const a = at("display", { backend: true, percent: 60 });
  assert.deepEqual(invokeIn(emptyBook, "display", "setBrightness", 2, a, 0).start, { error: "invalid" });
  const b = invokeIn(emptyBook, "display", "setBrightness", 40, a, 0);
  assert.equal((statusIn(observeIn(b.book, "display", at("display", { backend: true, percent: 41 })), "display-1") as { phase: string }).phase, "applied");
  assert.deepEqual(rangeCall("display", "brightness", a, 0), { op: "setBrightness", input: 3 });
  assert.deepEqual(rangeCall("display", "brightness", a, 1), { op: "setBrightness", input: 100 });
  assert.equal(adoptIn("display", { backend: true, percent: null }, 1).status, "loading");
});

test("battery: modes, custom means none checked", () => {
  const a = at("battery", { backend: true, percent: 72, status: "Charging", watts: 12.345, profile: "custom" });
  assert.deepEqual(invokeIn(emptyBook, "battery", "setMode", "turbo", a, 0).start, { error: "invalid" });
  const b = invokeIn(emptyBook, "battery", "setMode", "performance", a, 0);
  assert.equal((statusIn(observeIn(b.book, "battery", at("battery", { backend: true, percent: 72, status: "Charging", watts: 12, profile: "performance" })), "battery-1") as { phase: string }).phase, "applied");
  const d = detailOf(emptyBook, "battery", a, null, "");
  assert.equal(d.toggle, null);
  assert.deepEqual(d.sections.map((s) => s.title), ["Battery", "Power Mode"]);
  assert.equal(d.sections[0]!.rows[0]!.detail, "charging · 12.3 W");
  assert.ok(d.sections[1]!.rows.every((r) => !r.checked));
  assert.equal(d.sections[1]!.rows[0]!.symbol, "leaf.fill");
  assert.equal(adoptIn("battery", { backend: true, percent: 0, status: "unknown", watts: 0, profile: "custom" }, 1).status, "loading");
});

test("detailOf: header toggle replaces the power section; pending, failure and refusal text land on their row", () => {
  const id = deviceId("AA:BB:CC:00:11:22");
  const a = at("bluetooth", bt());
  let d = detailOf(emptyBook, "bluetooth", a, null, "");
  assert.deepEqual(d.toggle, { on: true, busy: false, action: { op: "setEnabled", input: false } });
  assert.deepEqual(d.sections.map((s) => s.title), ["Devices", ""]);
  assert.equal(d.sections[0]!.rows[1]!.detail, "80%");
  const b = invokeIn(emptyBook, "bluetooth", "setConnected", { id, connected: true }, a, 0);
  d = detailOf(b.book, "bluetooth", a, null, "");
  assert.equal(d.sections[0]!.rows[1]!.busy, true);
  d = detailOf(emptyBook, "bluetooth", a, { op: "setConnected", input: { id, connected: true }, reason: "busy" }, "");
  assert.equal(d.sections[0]!.rows[1]!.detail, "busy");
  assert.equal(d.note, "");
  // off: toggle only, no "empty".
  d = detailOf(emptyBook, "bluetooth", at("bluetooth", bt({ powered: false })), null, "");
  assert.deepEqual([d.toggle?.on, d.sections.length, d.empty], [false, 0, ""]);
  // states stay distinct.
  assert.equal(detailOf(emptyBook, "bluetooth", { status: "loading" }, null, "").status, "loading");
  assert.deepEqual([detailOf(emptyBook, "sound", at("sound", { backend: false }), null, "").status, detailOf(emptyBook, "sound", at("sound", { backend: false }), null, "").reason], ["unavailable", "no pipewire"]);
  assert.equal(detailOf(emptyBook, "bluetooth", at("bluetooth", bt({ devices: [] })), null, "").empty, "", "the scan row still lists");
  assert.equal(detailOf(emptyBook, "sound", at("sound", snd({ sinks: [], current: -1 })), null, "").empty, "empty");
});

test("detailOf: wifi — current first, lock text, toggle note, password refusal", () => {
  const net = { name: "home", signal: 0.8, security: "Wpa2Psk", known: true, connected: true, connecting: false };
  const locked = { name: "neighbour", signal: 0.6, security: "Wpa2Psk", known: false, connected: false, connecting: false };
  const a = at("wifi", { backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [locked, net] });
  const d = detailOf(emptyBook, "wifi", a, null, "");
  assert.deepEqual(d.sections[0]!.rows.map((r) => [r.label, r.checked, r.detail, r.symbol]), [["home", true, "", "wifi"], ["neighbour", false, "password", "wifi"]]);
  const lockedId = d.sections[0]!.rows[1]!.key;
  const r = invokeIn(emptyBook, "wifi", "connect", lockedId, a, 0);
  assert.deepEqual(r.start, { error: "denied" });
  assert.equal(detailOf(emptyBook, "wifi", a, { op: "connect", input: lockedId, reason: "denied" }, "").sections[0]!.rows[1]!.detail, "needs a password");
  assert.equal(detailOf(emptyBook, "wifi", a, { op: "setEnabled", input: false, reason: "busy" }, "").note, "busy");
});

test("faceOf: summary and toggle state for member cells", () => {
  assert.deepEqual(faceOf("bluetooth", at("bluetooth", bt())), { symbol: "bluetooth", value: -1, summary: "pad", on: true });
  assert.deepEqual(faceOf("sound", at("sound", snd())), { symbol: "speaker.wave.3.fill", value: 0.5, summary: "50%", on: true });
  assert.equal(faceOf("display", { status: "loading" }), null);
});

test("Logic.js runs detailOf the same (Qt engine subset)", () => {
  const committed = readFileSync(new URL("Logic.js", import.meta.url), "utf8");
  const context: Record<string, unknown> = {};
  vm.runInNewContext(`${committed.replace(/^\.pragma library$/m, "")}\nthis.detailOf = detailOf; this.adoptIn = adoptIn; this.emptyBook = emptyBook;`, context);
  const adopt = context["adoptIn"] as typeof adoptIn;
  const d = (context["detailOf"] as typeof detailOf)(context["emptyBook"] as typeof emptyBook, "sound", adopt("sound", snd(), 1), null, "");
  assert.deepEqual(JSON.parse(JSON.stringify(d.sections.map((s) => s.title))), ["Volume", "Output"]);
});
