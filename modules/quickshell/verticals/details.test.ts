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
import { emptyBook, expire, type Availability } from "./vertical.ts";
import { deviceId } from "./bluetooth.ts";
import { sinkId, wpctlVolume } from "./sound.ts";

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
  assert.equal((statusIn(observeIn(v.book, "sound", at("sound", snd({ volume: 0.3, confirmed: { "sound-1": { node: 41, muted: false, volume: 0.3, final: false } } }))), "sound-1") as { phase: string }).phase, "applied");
  const m = invokeIn(emptyBook, "sound", "setMuted", true, a, 0);
  assert.deepEqual(m.dispatch?.target, { id: speakers, node: 41, muted: true });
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

const phase = (book: Parameters<typeof statusIn>[0], id: string) => (statusIn(book, id) as { phase: string; reason?: string });

test("sound: mute and volume settle only on the request's own wpctl readback (S2)", () => {
  const speakers = sinkId(41, "alsa.speakers");
  const m = invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd()), 0);
  assert.deepEqual(m.dispatch?.target, { id: speakers, node: 41, muted: true });
  // Quickshell's cache already says muted; no confirmation yet → pending.
  let book = observeIn(m.book, "sound", at("sound", snd({ muted: true })));
  assert.equal(phase(book, "sound-1").phase, "pending");
  // confirmation disagrees, not final → still pending.
  const c = (muted: boolean, final: boolean) => ({ "sound-1": { node: 41, muted, volume: 0.5, final } });
  book = observeIn(book, "sound", at("sound", snd({ muted: true, confirmed: c(false, false) })));
  assert.equal(phase(book, "sound-1").phase, "pending");
  // last retry still disagrees → failed.
  const failedBook = observeIn(book, "sound", at("sound", snd({ muted: true, confirmed: c(false, true) })));
  assert.deepEqual([phase(failedBook, "sound-1").phase, phase(failedBook, "sound-1").reason], ["failed", "driver"]);
  // no confirmation at all until the deadline → timeout.
  assert.deepEqual(phase(expire(book, 10_000), "sound-1").reason, "timeout");
  // a matching confirmation of another node doesn't count; of this node applies.
  book = observeIn(book, "sound", at("sound", snd({ confirmed: { "sound-1": { node: 52, muted: true, volume: 0.5, final: false } } })));
  assert.equal(phase(book, "sound-1").phase, "pending");
  book = observeIn(book, "sound", at("sound", snd({ confirmed: c(true, false) })));
  assert.equal(phase(book, "sound-1").phase, "applied");
  assert.deepEqual(wpctlVolume("Volume: 0.42 [MUTED]\n"), { muted: true, volume: 0.42 });
  assert.deepEqual(wpctlVolume("Volume: 1.40"), { muted: false, volume: 1.4 });
  assert.equal(wpctlVolume("garbage"), null);
});

test("sound: a 140% sink still dispatches 100%; views clamp (S7)", () => {
  const speakers = sinkId(41, "alsa.speakers");
  const a = at("sound", snd({ volume: 1.4 }));
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 100 }, a, 0);
  assert.ok(v.dispatch, "not a noop");
  assert.deepEqual(v.dispatch?.target, { id: speakers, node: 41, percent: 100 });
  assert.equal((readOut(emptyBook, "sound", a) as { state: { volume: number } }).state.volume, 100);
  assert.deepEqual(faceOf("sound", a), { symbol: "speaker.wave.3.fill", value: 1, summary: "100%", on: true });
  const book = observeIn(v.book, "sound", at("sound", snd({ volume: 1, confirmed: { "sound-1": { node: 41, muted: false, volume: 1, final: false } } })));
  assert.equal(phase(book, "sound-1").phase, "applied");
});

test("sound: a replacement sink with the same node id but another name fails a pending mute (S8)", () => {
  const m = invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd()), 0);
  const swapped = snd({ sinks: [{ node: 41, name: "alsa.hdmi", label: "HDMI" }], muted: true, confirmed: { "sound-1": { node: 41, muted: true, volume: 0.5, final: false } } });
  const book = observeIn(m.book, "sound", at("sound", swapped));
  assert.deepEqual([phase(book, "sound-1").phase, phase(book, "sound-1").reason], ["failed", "disappeared"]);
});

test("bluetooth: two connected devices both show connected; setConnected targets are absolute (S4)", () => {
  const two = bt({ devices: [
    { address: "AA:BB:CC:00:11:22", name: "buds", connected: true, battery: 80 },
    { address: "AA:BB:CC:00:11:33", name: "pad", connected: true, battery: null },
  ] });
  const a = at("bluetooth", two);
  const s = (a as { state: { devices: { name: string; connected: boolean; battery: number | null }[] } }).state;
  assert.deepEqual(s.devices.map((d) => [d.name, d.connected, d.battery]), [["buds", true, 80], ["pad", true, null]]);
  const pad = deviceId("AA:BB:CC:00:11:33");
  assert.equal(invokeIn(emptyBook, "bluetooth", "setConnected", { id: pad, connected: true }, a, 0).dispatch, undefined, "connecting a connected device is a noop");
  const off = invokeIn(emptyBook, "bluetooth", "setConnected", { id: pad, connected: false }, a, 0);
  assert.deepEqual(off.dispatch?.target, { address: "AA:BB:CC:00:11:33", connected: false });
});

test("detailOf: a pending range op marks its row busy; a failed one lands on it (S13)", () => {
  const speakers = sinkId(41, "alsa.speakers");
  const a = at("sound", snd());
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 30 }, a, 0);
  let d = detailOf(v.book, "sound", a, null, "");
  const row = d.sections[0]!.rows[0]!;
  assert.deepEqual([row.key, row.busy, row.range?.op], ["volume", true, "setVolume"]);
  d = detailOf(expire(v.book, 10_000), "sound", a, null, "");
  assert.deepEqual([d.sections[0]!.rows[0]!.error, d.sections[0]!.rows[0]!.detail, d.note], [true, "timed out · tap to retry", ""]);
  const b = invokeIn(emptyBook, "display", "setBrightness", 40, at("display", { backend: true, percent: 60 }), 0);
  assert.equal(detailOf(b.book, "display", at("display", { backend: true, percent: 60 }), null, "").sections[0]!.rows[0]!.busy, true);
});

test("bluetooth: an address-shaped alias is replaced before publishing (S14)", () => {
  const a = at("bluetooth", bt({ devices: [
    { address: "AA:BB:CC:00:11:22", name: "AA:BB:CC:00:11:22", connected: false },
    { address: "AA:BB:CC:00:11:33", name: "aa-bb-cc-00-11-44", connected: false },
  ] }));
  const out = JSON.stringify(readOut(emptyBook, "bluetooth", a));
  assert.ok(!/AA:BB|aa-bb/i.test(out), out);
  assert.deepEqual((a as { state: { devices: { name: string }[] } }).state.devices.map((d) => d.name), ["Bluetooth device", "Bluetooth device"]);
});
