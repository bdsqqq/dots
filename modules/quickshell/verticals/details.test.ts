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
import { adoptIn, allVerticals, detailOf, faceOf, invokeIn, invokeJson, observeIn, rangeCall, readOut, resumeIn, slotOf, statusIn } from "./registry.ts";
import { emptyBook, expire, failRequest, failureOf, pendingOf, type Availability } from "./vertical.ts";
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
/** `muted`/`volume` become wpctl's `heard` reading of the default node; null → none yet. */
const snd = (over: Record<string, unknown> = {}) => {
  const { muted = false, volume = 0.5, ...rest } = over;
  const r: Record<string, unknown> = {
    backend: true, current: 41, configured: rest["current"] ?? 41,
    sinks: [{ node: 41, name: "alsa.speakers", gen: 1, label: "Speakers" }, { node: 52, name: "bluez.buds", gen: 2, label: "buds" }],
    ...rest,
  };
  return "heard" in rest ? r : { ...r, heard: muted === null || volume === null ? null : { node: r["current"], muted, volume } };
};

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
  const speakers = sinkId(41, "alsa.speakers", 1);
  const buds = sinkId(52, "bluez.buds", 2);
  const a = at("sound", snd());
  assert.deepEqual(invokeIn(emptyBook, "sound", "selectOutput", sinkId(52, "something.else", 2), a, 0).start, { error: "stale" });
  const sel = invokeIn(emptyBook, "sound", "selectOutput", buds, a, 0);
  assert.deepEqual(sel.dispatch?.target, { node: 52 });
  assert.equal((statusIn(observeIn(sel.book, "sound", at("sound", snd({ current: 52 }))), "sound-1") as { phase: string }).phase, "applied");
  for (const bad of [-1, 101, Number.NaN, "50"]) assert.deepEqual(invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: bad }, a, 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "setVolume", { id: buds, percent: 30 }, a, 0).start, { error: "unavailable" }, "only the default sink");
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 30 }, a, 0);
  const later = invokeIn(v.book, "sound", "setVolume", { id: speakers, percent: 60 }, a, 0);
  assert.deepEqual(later.dispatch?.input, { id: speakers, percent: 60 }, "the latest volume replaces one not confirmed yet");
  assert.equal((statusIn(observeIn(v.book, "sound", at("sound", snd({ volume: 0.3, confirmed: { "sound-1": { node: 41, muted: false, volume: 0.3, final: false } } }))), "sound-1") as { phase: string }).phase, "applied");
  const m = invokeIn(emptyBook, "sound", "setMuted", true, a, 0);
  assert.deepEqual(m.dispatch?.target, { id: speakers, node: 41, muted: true });
  const moved = observeIn(m.book, "sound", at("sound", snd({ current: 52, muted: true })));
  assert.deepEqual(statusIn(moved, "sound-1"), { request: "sound-1", vertical: "sound", op: "setMuted", phase: "failed", reason: "disappeared" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd({ muted: null, volume: null })), 0).start, { error: "unavailable" });
});

const speakersId = sinkId(41, "alsa.speakers", 1), budsId = sinkId(52, "bluez.buds", 2);

test("sound: a mute waits for the volume in flight, then goes through the checks anew", () => {
  const a = at("sound", snd());
  const v = invokeIn(emptyBook, "sound", "setVolume", { percent: 30 }, a, 0);
  const m = invokeIn(v.book, "sound", "setMuted", true, a, 10);
  assert.deepEqual([m.start, m.dispatch], [{ accepted: "sound-2" }, undefined]);
  assert.equal(pendingOf(m.book, "sound")!.id, "sound-1", "the volume is still the one in flight");
  assert.equal(resumeIn(m.book, "sound", a, 20), null);
  // the latest waits, alone. a volume from a drag still going leaves it there.
  const t = invokeIn(m.book, "sound", "setMuted", "toggle", a, 20);
  assert.equal(phase(t.book, "sound-2").reason, "replaced");
  const drag = invokeIn(t.book, "sound", "setVolume", { percent: 35 }, a, 30);
  assert.deepEqual([phase(drag.book, "sound-1").reason, phase(drag.book, "sound-3").phase], ["replaced", "pending"]);
  // however the volume ends. its time runs from then.
  const late = expire(drag.book, 60_000);
  assert.deepEqual([phase(late, "sound-4").reason, phase(late, "sound-3").phase], ["timeout", "pending"]);
  const sent = resumeIn(late, "sound", a, 60_000)!;
  assert.deepEqual(sent.dispatch, { vertical: "sound", request: "sound-3", op: "setMuted", input: "toggle", target: { id: speakersId, node: 41, muted: true } });
  assert.equal(phase(expire(sent.book, 62_999), "sound-3").phase, "pending");
  assert.equal(phase(expire(sent.book, 63_000), "sound-3").reason, "timeout");
  assert.equal(failureOf(failRequest(sent.book, "sound-3", "driver"), "sound")?.id, "sound-3", "though asked for before the volume");
  // so already by then; the output gone; nothing known.
  const only = failRequest(m.book, "sound-1", "driver");
  const done = resumeIn(only, "sound", at("sound", snd({ muted: true })), 50)!;
  assert.deepEqual([phase(done.book, "sound-2").phase, done.dispatch], ["applied", undefined]);
  for (const now of [at("sound", snd({ current: 52 })), at("sound", { backend: false }), at("sound", snd({ heard: null }))]) {
    const r = resumeIn(only, "sound", now, 50)!;
    assert.deepEqual([phase(r.book, "sound-2").reason, r.dispatch], ["disappeared", undefined]);
  }
  // everything else is refused as before.
  assert.deepEqual(invokeIn(v.book, "sound", "selectOutput", budsId, a, 1).start, { error: "busy" });
});

test("sound: volume of whatever is the output, and unmuting only when asked", () => {
  const quiet = at("sound", snd({ muted: true, volume: 0.4 })), loud = at("sound", snd({ volume: 0.4 }));
  const set = (input: unknown, a: Availability<unknown>) => invokeIn(emptyBook, "sound", "setVolume", input, a, 0);
  assert.deepEqual(set({ percent: 10, unmute: true }, quiet).dispatch?.target, { id: speakersId, node: 41, percent: 10, unmute: true });
  assert.deepEqual(set({ percent: 10 }, quiet).dispatch?.target, { id: speakersId, node: 41, percent: 10 });
  assert.ok(set({ percent: 40, unmute: true }, quiet).dispatch, "the same level, but muted");
  assert.equal(set({ percent: 40, unmute: true }, loud).dispatch, undefined);
  assert.equal(set({ percent: 40 }, quiet).dispatch, undefined);
  for (const bad of [{ percent: 10, unmute: "yes" }, { percent: 10, id: "default" }, { percent: 10, id: null }, {}]) assert.deepEqual(set(bad, loud).start, { error: "invalid" });
  const book = set({ percent: 10, unmute: true }, quiet).book;
  const read = (muted: boolean) => observeIn(book, "sound", at("sound", snd({ volume: 0.1, muted, confirmed: { "sound-1": { node: 41, muted, volume: 0.1, final: false } } })));
  assert.deepEqual([phase(read(true), "sound-1").phase, phase(read(false), "sound-1").phase], ["pending", "applied"]);
  // to be heard: over a mute from before, in flight or waiting.
  const muting = invokeIn(emptyBook, "sound", "setMuted", true, loud, 0).book;
  assert.deepEqual(invokeIn(muting, "sound", "setVolume", { percent: 10 }, loud, 0).start, { error: "busy" });
  assert.ok(invokeIn(muting, "sound", "setVolume", { percent: 10, unmute: true }, loud, 0).dispatch);
  const waiting = invokeIn(set({ percent: 10 }, loud).book, "sound", "setMuted", true, loud, 0).book;
  const over = invokeIn(waiting, "sound", "setVolume", { percent: 20, unmute: true }, loud, 0).book;
  assert.deepEqual(["sound-1", "sound-2", "sound-3"].map((id) => phase(over, id).phase), ["failed", "failed", "pending"]);
});

test("sound: mute's toggle becomes one or the other as it arrives", () => {
  for (const muted of [true, false]) assert.deepEqual(invokeIn(emptyBook, "sound", "setMuted", "toggle", at("sound", snd({ muted })), 0).dispatch?.target, { id: speakersId, node: 41, muted: !muted });
});

test("sound: an output in use only while the chosen one is away can still be chosen", () => {
  const away = at("sound", snd({ configured: 99 }));
  const b = invokeIn(emptyBook, "sound", "selectOutput", speakersId, away, 0);
  assert.ok(b.dispatch);
  assert.equal(phase(observeIn(b.book, "sound", at("sound", snd({ configured: 99 }))), "sound-1").phase, "pending");
  assert.equal(phase(observeIn(b.book, "sound", at("sound", snd())), "sound-1").phase, "applied");
  assert.equal(invokeIn(emptyBook, "sound", "selectOutput", speakersId, at("sound", snd()), 0).dispatch, undefined);
});

test("bluetooth: the switch ends a connect or a scan, not another switch", () => {
  const a = at("bluetooth", bt());
  for (const [op, input] of [["setConnected", { id: deviceId("AA:BB:CC:00:11:22"), connected: true }], ["setScanning", true]] as const) {
    const off = invokeIn(invokeIn(emptyBook, "bluetooth", op, input, a, 0).book, "bluetooth", "setEnabled", false, a, 1);
    assert.equal(off.dispatch?.target, false);
    assert.equal(phase(off.book, "bluetooth-1").reason, "replaced");
    // its row isn't blamed while the switch is on its way.
    assert.equal(failureOf(off.book, "bluetooth"), undefined);
    assert.deepEqual(invokeIn(off.book, "bluetooth", "setEnabled", true, a, 2).start, { error: "busy" });
  }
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
  const read = (profile: string, modeRead: string) => at("battery", { backend: true, percent: 72, status: "Charging", watts: 12, profile, modeRead });
  assert.deepEqual(invokeIn(emptyBook, "battery", "setMode", "turbo", a, 0).start, { error: "invalid" });
  const b = invokeIn(emptyBook, "battery", "setMode", "performance", a, 0);
  // only a reading after its own write counts, whatever the mode was said to be.
  assert.equal(phase(observeIn(b.book, "battery", read("performance", "")), "battery-1").phase, "pending");
  assert.equal(phase(observeIn(b.book, "battery", read("performance", "battery-1")), "battery-1").phase, "applied");
  assert.equal(phase(observeIn(b.book, "battery", read("balanced", "battery-1")), "battery-1").reason, "driver");
  assert.ok(invokeIn(emptyBook, "battery", "setMode", "balanced", read("balanced", ""), 0).dispatch, "others set it too: never taken as done");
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
  assert.deepEqual(d.toggle, { on: true, busy: false, target: d.toggle!.target, action: { op: "setEnabled", input: false } });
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

test("detailOf: glyph buttons are media's alone; every other header keeps its own switch", () => {
  assert.deepEqual(allVerticals.filter((v) => v.actions).map((v) => v.id), ["media"]);
  const cases: [string, unknown, unknown][] = [
    ["bluetooth", bt(), { op: "setEnabled", input: false }],
    ["wifi", { backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [] }, { op: "setEnabled", input: false }],
    ["sound", snd(), { op: "setMuted", input: true }],
    ["dnd", { on: false }, { op: "setEnabled", input: true }],
    ["display", { backend: true, percent: 60 }, null],
  ];
  for (const [id, raw, action] of cases) {
    const d = detailOf(emptyBook, id, at(id, raw), null, "");
    assert.equal(d.status, "ready", id);
    assert.deepEqual([d.toggle ? d.toggle.action : null, d.actions], [action, []], id);
  }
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
  const speakers = sinkId(41, "alsa.speakers", 1);
  const m = invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd()), 0);
  assert.deepEqual(m.dispatch?.target, { id: speakers, node: 41, muted: true });
  // wpctl already hears it muted; no confirmation of this request yet → pending.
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

test("sound: a 140% sink still dispatches 100%; clamp the track, not the label (S7)", () => {
  const speakers = sinkId(41, "alsa.speakers", 1);
  const a = at("sound", snd({ volume: 1.4 }));
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 100 }, a, 0);
  assert.ok(v.dispatch, "not a noop");
  assert.deepEqual(v.dispatch?.target, { id: speakers, node: 41, percent: 100 });
  assert.equal((readOut(emptyBook, "sound", a) as { state: { volume: number } }).state.volume, 100);
  assert.deepEqual(faceOf("sound", a), { symbol: "speaker.wave.3.fill", value: 1, summary: "140%", on: true });
  assert.equal(detailOf(emptyBook, "sound", a, null, "").sections[0]!.rows[0]!.detail, "140%");
  const book = observeIn(v.book, "sound", at("sound", snd({ volume: 1, confirmed: { "sound-1": { node: 41, muted: false, volume: 1, final: false } } })));
  assert.equal(phase(book, "sound-1").phase, "applied");
});

test("sound: a replacement sink with the same node id but another name fails a pending mute (S8)", () => {
  const m = invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd()), 0);
  const swapped = snd({ sinks: [{ node: 41, name: "alsa.hdmi", gen: 1, label: "HDMI" }], muted: true, confirmed: { "sound-1": { node: 41, muted: true, volume: 0.5, final: false } } });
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
  const speakers = sinkId(41, "alsa.speakers", 1);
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

test("sound: a rejected mute leaves state unmuted, so a retry dispatches again (S2)", () => {
  const speakers = sinkId(41, "alsa.speakers", 1);
  const m = invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd()), 0);
  // pipewire refused: wpctl reads the node back unmuted on every try.
  const refused = at("sound", snd({ muted: false, confirmed: { "sound-1": { node: 41, muted: false, volume: 0.5, final: true } } }));
  const book = observeIn(m.book, "sound", refused);
  assert.deepEqual([phase(book, "sound-1").phase, phase(book, "sound-1").reason], ["failed", "driver"]);
  assert.equal((readOut(book, "sound", refused) as { state: { muted: boolean } }).state.muted, false);
  const retry = invokeIn(book, "sound", "setMuted", true, refused, 1);
  assert.deepEqual(retry.dispatch?.target, { id: speakers, node: 41, muted: true }, "not a noop");
  // same for volume: a refused 30% leaves 50%, and 30% again dispatches.
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 30 }, at("sound", snd()), 0);
  const vRefused = at("sound", snd({ confirmed: { "sound-1": { node: 41, muted: false, volume: 0.5, final: true } } }));
  const vBook = observeIn(v.book, "sound", vRefused);
  assert.equal(phase(vBook, "sound-1").phase, "failed");
  assert.ok(invokeIn(vBook, "sound", "setVolume", { id: speakers, percent: 30 }, vRefused, 1).dispatch);
  // no wpctl reading of the default node → not bound, whatever Quickshell caches.
  assert.deepEqual(invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd({ heard: null })), 0).start, { error: "unavailable" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "setMuted", true, at("sound", snd({ heard: { node: 52, muted: false, volume: 0.5 } })), 0).start, { error: "unavailable" }, "another node's reading doesn't bind the default");
});

test("sound: volume settles only on the exact rounded percent (S5)", () => {
  const speakers = sinkId(41, "alsa.speakers", 1);
  const v = invokeIn(emptyBook, "sound", "setVolume", { id: speakers, percent: 15 }, at("sound", snd({ volume: 0.14 })), 0);
  assert.ok(v.dispatch, "14 → 15 is not a noop");
  const c = (volume: number, final: boolean) => ({ "sound-1": { node: 41, muted: false, volume, final } });
  let book = observeIn(v.book, "sound", at("sound", snd({ volume: 0.14, confirmed: c(0.14, false) })));
  assert.equal(phase(book, "sound-1").phase, "pending", "an unchanged 14% is not 15%");
  const failed = observeIn(book, "sound", at("sound", snd({ volume: 0.14, confirmed: c(0.14, true) })));
  assert.deepEqual([phase(failed, "sound-1").phase, phase(failed, "sound-1").reason], ["failed", "driver"]);
  book = observeIn(book, "sound", at("sound", snd({ volume: 0.15, confirmed: c(0.1501, false) })));
  assert.equal(phase(book, "sound-1").phase, "applied");
});

test("sound: a node removed and re-added under the same id and name retires old handles (S6)", () => {
  const speakersOnly = [{ node: 41, name: "alsa.speakers", gen: 1, label: "Speakers" }];
  const before = sinkId(52, "bluez.buds", 2);
  const gone = snd({ sinks: speakersOnly });
  const back = snd({ sinks: [...speakersOnly, { node: 52, name: "bluez.buds", gen: 3, label: "buds" }] });
  assert.ok(invokeIn(emptyBook, "sound", "selectOutput", before, at("sound", snd()), 0).dispatch);
  assert.deepEqual(invokeIn(emptyBook, "sound", "selectOutput", before, at("sound", gone), 0).start, { error: "stale" });
  assert.deepEqual(invokeIn(emptyBook, "sound", "selectOutput", before, at("sound", back), 0).start, { error: "stale" }, "the retired handle stays retired");
  assert.ok(invokeIn(emptyBook, "sound", "selectOutput", sinkId(52, "bluez.buds", 3), at("sound", back), 0).dispatch);
  // a pending select of the old appearance fails even when the new one becomes default.
  const sel = invokeIn(emptyBook, "sound", "selectOutput", before, at("sound", snd()), 0);
  const book = observeIn(sel.book, "sound", at("sound", { ...back, current: 52, configured: 52 }));
  assert.deepEqual([phase(book, "sound-1").phase, phase(book, "sound-1").reason], ["failed", "disappeared"]);
});

test("S8: a busy refusal keeps the accepted choice; a synchronous driver failure still shows", async () => {
  const { detailRun } = await import("./registry.ts");
  const pick = { op: "selectOutput", input: "sink-a" };
  const first = detailRun({ submitted: "", seen: "" }, pick, true, { accepted: "r1" }, null);
  assert.equal(first.submitted, "r1");
  const refused = detailRun(first, { op: "selectOutput", input: "sink-b" }, true, { error: "busy" }, null);
  assert.equal(refused.submitted, "r1", "a refused second choice must not drop the first");
  assert.deepEqual(refused.note, { op: "selectOutput", input: "sink-b", reason: "busy" });
  // the prior failure (f0) is what the new request replaces; f1, recorded by
  // a driver failing inside invoke, is not marked seen.
  const retry = detailRun({ submitted: "", seen: "" }, pick, true, { accepted: "r2" }, { id: "f0" });
  assert.equal(retry.seen, "f0");
  assert.notEqual(retry.seen, "f1");
  const plain = detailRun({ submitted: "", seen: "x" }, { op: "setMuted", input: true }, false, { accepted: "r3" }, null);
  assert.equal(plain.submitted, "");
  assert.equal(plain.seen, "x");
});

test("S1: an applied choice clears; only a live card navigates back", async () => {
  const { detailSettled } = await import("./registry.ts");
  assert.deepEqual(detailSettled("applied", true), { clear: true, back: true });
  // collapsing or hidden: battery applies while sound is queued → no back(), the queued route stands.
  assert.deepEqual(detailSettled("applied", false), { clear: true, back: false });
  assert.deepEqual(detailSettled("pending", true), { clear: false, back: false });
  assert.deepEqual(detailSettled("failed", true), { clear: false, back: false });
});

test("S4: a grid header's accepted write that later fails reads like a refusal", async () => {
  const { gridText, failText } = await import("./registry.ts");
  const { failRequest } = await import("./vertical.ts");
  const a = at("sound", snd());
  const mute = invokeIn(emptyBook, "sound", "setMuted", true, a, 0);
  const id = (mute.start as { accepted: string }).accepted;
  assert.equal(gridText(mute.book, "sound", id, "", a), "", "pending: nothing to say");
  const failed = failRequest(mute.book, id, "driver");
  assert.equal(gridText(failed, "sound", id, "", a), failText("sound", "setMuted", "driver", a));
  assert.equal(gridText(failed, "sound", id, "", a), "didn't apply · tap to retry");
  // an immediate refusal wins; someone else's request isn't this header's.
  assert.equal(gridText(failed, "sound", id, "busy", a), "busy");
  assert.equal(gridText(failed, "sound", "", "", a), "");
  assert.equal(gridText(failed, "sound", "sound-99", "", a), "");
  const timedOut = expire(mute.book, Date.now() + 3_600_000);
  assert.equal(gridText(timedOut, "sound", id, "", a), "timed out · tap to retry");
});

test("a switch's target says whose it is, and which output it means", () => {
  const target = (id: string, avail: ReturnType<typeof at>): string => detailOf(emptyBook, id, avail, null, "").toggle!.target;
  const sink = (current: number, volume = 0.4) => target("sound", at("sound", snd({ current, volume })));
  assert.notEqual(sink(41), sink(52));
  assert.equal(sink(41), sink(41, 0.6));
  assert.equal(slotOf(emptyBook, "sound", at("sound", snd({ current: 41 })))!.toggle!.target, sink(41));
  assert.notEqual(target("bluetooth", at("bluetooth", bt())), target("wifi", { status: "ready", generation: 1, state: { enabled: true, hardware: true, current: null, scanning: false, networks: [] } }));
});

test("R4: sound has no switch until its mute was read", () => {
  for (const over of [{ current: -1 }, { sinks: [], current: -1 }, { muted: null, volume: null }]) {
    const a = at("sound", snd(over));
    const tile = slotOf(emptyBook, "sound", a)!;
    assert.deepEqual([detailOf(emptyBook, "sound", a, null, "").toggle, tile.toggle, tile.unset], [null, null, true], JSON.stringify(over));
  }
  assert.equal(detailOf(emptyBook, "sound", at("sound", snd({ muted: true })), null, "").toggle?.on, false);
});
