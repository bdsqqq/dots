/** what the bar shows beside its clock: node --experimental-strip-types --test bar.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { barStatus, statusFit, statusGap, statusIds, type Status } from "./bar.ts";
import { adoptIn } from "./registry.ts";
import type { Availability } from "./vertical.ts";

const seen = { phase: "off", since: 0, path: "", output: "", sound: "", last: null };
const raw = {
  wifi: { backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [{ name: "home", signal: 0.8, security: "Sae", known: true, connected: true, connecting: false }] },
  sound: { backend: true, sinks: [{ node: 4, name: "s", gen: 1, label: "s" }], current: 4, heard: { node: 4, muted: false, volume: 0.5 } },
  battery: { backend: true, percent: 72, status: "Discharging", watts: 0, profile: "balanced" },
  awake: { on: true, holding: true, minutes: 0, until: 0, by: "", lost: false },
  record: { backend: true, seen: { ...seen, phase: "on" }, asked: "", output: "", labels: {}, sound: true },
  dnd: { on: true },
};
type Raw = { [K in keyof typeof raw]?: unknown };
const all = (over: Raw = {}, wired = false): Status => {
  const avail: Record<string, Availability<unknown>> = {};
  for (const [id, r] of Object.entries({ ...raw, ...over })) avail[id] = adoptIn(id, r, 1);
  return barStatus(avail, wired);
};
const net = (over: object) => ({ ...raw.wifi, networks: [{ ...raw.wifi.networks[0], ...over }] });
const look = (i: Status["wifi"]) => (i ? [i.symbol, i.value] : null);

test("everything on shows everything; nothing read shows nothing", () => {
  const s = all();
  for (const id of statusIds) assert.ok(s[id], id);
  const none = barStatus({}, false);
  for (const id of statusIds) assert.equal(none[id], null, id);
});

test("wi-fi: a band by strength, joining, not connected, off, unknown", () => {
  const bands = [[0, 0.2], [0.33, 0.2], [0.34, 0.5], [0.67, 0.5], [0.68, 1], [1, 1]] as const;
  for (const [signal, value] of bands) assert.deepEqual(look(all({ wifi: net({ signal }) }).wifi), ["wifi", value], String(signal));
  assert.deepEqual(look(all({ wifi: net({ connected: false, connecting: true }) }).wifi), ["wifi", 0]);
  const apart = all({ wifi: net({ connected: false }) }).wifi;
  assert.deepEqual([apart?.symbol, apart?.label], ["wifi.slash", "Wi-Fi, not connected"]);
  assert.equal(all({ wifi: { ...raw.wifi, enabled: false } }).wifi?.label, "Wi-Fi is off");
  assert.equal(all({ wifi: undefined }).wifi, null);
  assert.equal(all({ wifi: { ...raw.wifi, backend: false } }).wifi, null, "no NetworkManager to ask");
});

test("a cable shows where wi-fi isn't joined", () => {
  assert.equal(all({}, true).wifi?.symbol, "wifi");
  for (const wifi of [net({ connected: false }), { ...raw.wifi, enabled: false }, { ...raw.wifi, device: false }]) assert.equal(all({ wifi }, true).wifi?.symbol, "network");
});

test("volume: silent, three bands, muted, and none until it was heard", () => {
  const at = (volume: number, muted = false) => look(all({ sound: { ...raw.sound, heard: { node: 4, muted, volume } } }).sound);
  assert.deepEqual([0, 0.1, 0.34, 0.68, 1.4].map((v) => at(v)?.[1]), [0, 0.2, 0.5, 1, 1]);
  assert.deepEqual(at(0.5, true), ["speaker.slash.fill", -1]);
  assert.equal(all({ sound: { ...raw.sound, heard: null } }).sound, null);
});

test("battery: level, percentage, charging", () => {
  const at = (percent: number, status = "Discharging") => all({ battery: { ...raw.battery, percent, status } }).battery;
  assert.deepEqual([at(72)?.symbol, at(72)?.text], ["battery.75percent", "72%"]);
  assert.equal(at(5)?.symbol, "battery.0percent");
  assert.deepEqual([at(40, "Charging")?.symbol, at(40, "Charging")?.label], ["battery.100percent.bolt", "Battery, 40%, charging"]);
  assert.equal(at(0, "unknown"), null);
});

test("recording, awake and quiet show only while they really are on", () => {
  const phase = (p: string, asked = "") => all({ record: { ...raw.record, asked, seen: { ...seen, phase: p } } }).record !== null;
  assert.deepEqual([phase("off"), phase("off", "start"), phase("on"), phase("on", "stop"), phase("stopping")], [false, false, true, true, true]);
  assert.equal(all({ awake: { ...raw.awake, on: false } }).awake, null);
  assert.equal(all({ dnd: { on: false } }).quiet, null);
});

test("fit: never wider than the room; the percentage goes first, the recording last", () => {
  const s = all();
  const width = (f: ReturnType<typeof statusFit>) => statusIds.reduce((n, id) => n + f[id], 0);
  const full = statusFit(s, 1000, 28);
  assert.ok(full.text && statusIds.every((id) => full[id] > statusGap));
  assert.deepEqual(statusFit(s, width(full), 28), full, "exactly enough");
  const bare = statusFit(s, width(full) - 1, 28);
  assert.ok(!bare.text && statusIds.every((id) => bare[id] > 0));
  for (let room = -50; room < 260; room++) assert.ok(width(statusFit(s, room, 28)) <= Math.max(0, room), String(room));
  const last = statusFit(s, 22, 28);
  assert.deepEqual(statusIds.filter((id) => last[id] > 0), ["record"]);
});
