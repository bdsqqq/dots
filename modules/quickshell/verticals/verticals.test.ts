/**
 * the wi-fi vertical and the request book: parsing, checks, stale ids,
 * denial, and the pending → applied/failed readback state machine. also
 * checks Logic.js (what Registry.qml loads) matches the sources.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/verticals.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { renderLogic } from "./build.ts";
import { adoptIn, invokeIn, invokeJson, observeIn, readOut, statusIn, verticalIds } from "./registry.ts";
import { emptyBook, expire, failRequest, keepFinished, pendingOf, settledBetween, type Availability, type Book } from "./vertical.ts";
import { driverLine, driverReason, holdMs, networkId, prune, rescanHoldMs, wifi, wifiMessage, type WifiReadback } from "./wifi.ts";

const home = { name: "home", signal: 0.8, security: "Wpa2Psk", known: true, connected: true, connecting: false };
const cafe = { name: "cafe", signal: 0.4, security: "Open", known: false, connected: false, connecting: false };
const locked = { name: "neighbour", signal: 0.6, security: "Wpa2Psk", known: false, connected: false, connecting: false };
const office = { name: "office", signal: 0.3, security: "Sae", known: true, connected: false, connecting: false };

function readback(over: Partial<WifiReadback> = {}): WifiReadback {
  return { backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [home, cafe, locked, office], ...over };
}
const idOf = (n: { name: string; security: string; profiles?: readonly string[] }) => networkId(n.name, n.security, n.profiles ?? []);
let generation = 0;
const ready = (over: Partial<WifiReadback> = {}): Availability<unknown> => adoptIn("wifi", readback(over), ++generation);

test("registry lists literal ids", () => {
  assert.deepEqual(verticalIds().slice(0, 6), ["wifi", "bluetooth", "sound", "display", "battery", "displays"]);
});

test("adopt: loading, unavailable, current first then by signal, opaque ids", () => {
  assert.deepEqual(adoptIn("wifi", undefined, 1), { status: "loading" });
  assert.deepEqual(adoptIn("wifi", readback({ backend: false }), 1), { status: "unavailable", reason: "no NetworkManager" });
  assert.deepEqual(adoptIn("wifi", readback({ device: false }), 1), { status: "unavailable", reason: "no wi-fi device" });
  const a = ready();
  assert.equal(a.status, "ready");
  const s = (a as { state: { current: string; networks: { id: string; name: string }[] } }).state;
  assert.deepEqual(s.networks.map((n) => n.name), ["home", "neighbour", "cafe", "office"]);
  assert.equal(s.current, idOf(home));
  for (const n of s.networks) assert.match(n.id, /^w[0-9a-z]+$/);
  assert.notEqual(idOf(home), idOf(cafe));
});

test("adopt: duplicate access points collapse to the strongest; hidden skipped; off lists nothing", () => {
  const a = adoptIn("wifi", readback({ networks: [{ ...cafe, signal: 0.2 }, cafe, { ...cafe, name: "" }] }), 1) as { state: { networks: { signal: number }[] } };
  assert.deepEqual(a.state.networks.map((n) => n.signal), [40]);
  const off = adoptIn("wifi", readback({ enabled: false }), 2) as { state: { networks: unknown[]; current: unknown } };
  assert.deepEqual(off.state.networks, []);
  assert.equal(off.state.current, null);
});

test("parse: every path rejects wrong types as invalid, unknown ids/ops too", () => {
  const avail = ready();
  for (const raw of ["false", 0, null, undefined, {}, [true]]) {
    assert.deepEqual(invokeIn(emptyBook, "wifi", "setEnabled", raw, avail, 0).start, { error: "invalid" });
  }
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", "home", avail, 0).start, { error: "invalid" }, "names aren't ids");
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", 0, avail, 0).start, { error: "invalid" }, "nor indices");
  assert.deepEqual(invokeIn(emptyBook, "wfi", "setEnabled", false, avail, 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "wifi", "toString", false, avail, 0).start, { error: "invalid" });
  assert.deepEqual(invokeIn(emptyBook, "wifi", "__proto__", false, avail, 0).start, { error: "invalid" });
  // ipc: JSON text, decoded then the same parser.
  assert.deepEqual(invokeJson(emptyBook, "wifi", "setEnabled", "nope", avail, 0).start, { error: "invalid" });
  assert.deepEqual(invokeJson(emptyBook, "wifi", "setEnabled", "\"false\"", avail, 0).start, { error: "invalid" });
  assert.ok("accepted" in invokeJson(emptyBook, "wifi", "setEnabled", "false", avail, 0).start);
  // S3: a decode failure is invalid before any op sees it; rescan wants JSON null (or blank).
  for (const bad of ["not JSON", "{", "undefined", "\"\"", "0", "{}"]) {
    const j = invokeJson(emptyBook, "wifi", "rescan", bad, avail, 0);
    assert.deepEqual(j.start, { error: "invalid" }, bad);
    assert.equal(j.dispatch, undefined);
  }
  assert.ok("accepted" in invokeJson(emptyBook, "wifi", "rescan", "null", avail, 0).start);
  assert.ok("accepted" in invokeJson(emptyBook, "wifi", "rescan", "", avail, 0).start);
  assert.deepEqual(invokeIn(emptyBook, "wifi", "rescan", undefined, avail, 0).start, { error: "invalid" });
});

test("availability: loading and unavailable reject before dispatch", () => {
  assert.deepEqual(invokeIn(emptyBook, "wifi", "setEnabled", false, { status: "loading" }, 0).start, { error: "unavailable" });
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, adoptIn("wifi", readback({ device: false }), 1), 0);
  assert.deepEqual(r.start, { error: "unavailable" });
  assert.equal(r.dispatch, undefined);
});

test("denial: enabling under a hardware block; connecting to an unknown secured network", () => {
  assert.deepEqual(invokeIn(emptyBook, "wifi", "setEnabled", true, ready({ enabled: false, hardware: false }), 0).start, { error: "denied" });
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "setEnabled", false, ready({ hardware: false }), 0).start, "turning off stays allowed");
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", idOf(locked), ready(), 0).start, { error: "denied" });
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "connect", idOf(cafe), ready(), 0).start, "open is fine");
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "connect", idOf(office), ready(), 0).start, "known is fine");
});

test("stale ids: a network that left the list, or the radio off", () => {
  const gone = networkId("gone");
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", gone, ready(), 0).start, { error: "stale" });
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", idOf(cafe), ready({ enabled: false }), 0).start, { error: "unavailable" });
});

test("dispatch resolves the opaque id to the exact identity; nothing else", () => {
  const r = invokeIn(emptyBook, "wifi", "connect", idOf(cafe), ready(), 0);
  assert.deepEqual(r.dispatch, { vertical: "wifi", request: "wifi-1", op: "connect", input: idOf(cafe), target: { name: "cafe", security: "Open", profiles: [], before: [] } });
});

test("S4: same SSID with different security or a saved profile is a new id; the old handle is stale", () => {
  const old = idOf(cafe);
  const replaced = { ...cafe, security: "Wpa2Psk", known: true, profiles: ["uuid-1"] };
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", old, ready({ networks: [home, replaced] }), 0).start, { error: "stale" });
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", old, ready({ networks: [home, { ...cafe, security: "Wpa2Psk" }] }), 0).start, { error: "stale" });
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "connect", idOf(replaced), ready({ networks: [home, replaced] }), 0).start);
  // a pending connect whose target changed identity settles as disappeared, not applied.
  const c = invokeIn(emptyBook, "wifi", "connect", old, ready(), 0);
  const changed = observeIn(c.book, "wifi", ready({ networks: [home, { ...replaced, connected: true }] }));
  assert.deepEqual(statusIn(changed, "wifi-1"), { request: "wifi-1", vertical: "wifi", op: "connect", phase: "failed", reason: "disappeared" });
  // profile identity doesn't leak into published rows.
  const out = readOut(emptyBook, "wifi", ready({ networks: [replaced] })) as { state: { networks: object[] } };
  assert.ok(out.state.networks.every((n) => !("profiles" in n)));
});

test("readback: accepted is pending; only a newer matching readback applies it", () => {
  const before = ready();
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, before, 0);
  const id = (r.start as { accepted: string }).accepted;
  assert.deepEqual(statusIn(r.book, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "pending" });
  // an older poll that happens to match doesn't count.
  const stale = adoptIn("wifi", readback({ enabled: false }), (before as { generation: number }).generation);
  assert.equal(pendingOf(observeIn(r.book, "wifi", stale), "wifi")?.id, id);
  // a newer one that doesn't carry this request's readback keeps it pending.
  let book = observeIn(r.book, "wifi", ready());
  assert.equal(pendingOf(book, "wifi")?.id, id);
  book = observeIn(book, "wifi", ready({ radio: { [id]: { value: false, final: false } } }));
  assert.deepEqual(statusIn(book, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "applied" });
  assert.equal(pendingOf(book, "wifi"), undefined);
});

test("S1: setEnabled settles only on its own WirelessEnabled readback, not the optimistic cache", () => {
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, ready(), 0);
  const id = (r.start as { accepted: string }).accepted;
  // Quickshell's cached wifiEnabled flips before NM answers: not enough.
  let book = observeIn(r.book, "wifi", ready({ enabled: false }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending");
  // a readback for another request doesn't count.
  book = observeIn(book, "wifi", ready({ enabled: false, radio: { "wifi-99": { value: false, final: true } } }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending");
  // NM accepted the Set but reads back the old value after the grace: refused.
  const refused = observeIn(book, "wifi", ready({ radio: { [id]: { value: true, final: true } } }));
  assert.deepEqual(statusIn(refused, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "denied" });
  // the Set call itself failed: the driver reports it by request id.
  const failed = failRequest(book, id, "driver");
  assert.deepEqual(statusIn(failed, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "driver" });
  // nor does a failed request turn applied on a later readback.
  assert.equal((statusIn(observeIn(failed, "wifi", ready({ radio: { [id]: { value: false, final: false } } })), id) as { phase: string }).phase, "failed");
});

test("S5: driver failures target a request id; a late failure of an old request leaves the new one alone", () => {
  const a = invokeIn(emptyBook, "wifi", "connect", idOf(office), ready(), 0);
  const ida = (a.start as { accepted: string }).accepted;
  let book = expire(a.book, 30000); // the connect timed out; its watcher is due for release
  assert.deepEqual(settledBetween(a.book, book), [ida]);
  const b = invokeIn(book, "wifi", "setEnabled", false, ready(), 30001);
  const idb = (b.start as { accepted: string }).accepted;
  book = failRequest(b.book, ida, "credentials"); // the old connect's late NoSecrets
  assert.equal((statusIn(book, idb) as { phase: string }).phase, "pending");
  assert.equal(book, b.book, "nothing changed");
  // the vertical name isn't a request id any more.
  assert.equal(failRequest(b.book, "wifi", "driver"), b.book);
  assert.deepEqual(settledBetween(book, book), []);
});

test("S7: rescan applies on a LastScan newer than before its own RequestScan, not on the scanner flag", () => {
  const r = invokeIn(emptyBook, "wifi", "rescan", null, ready(), 0);
  const id = (r.start as { accepted: string }).accepted;
  assert.ok(r.dispatch);
  let book = observeIn(r.book, "wifi", ready({ scanning: true }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending", "scanner on isn't a scan");
  book = observeIn(book, "wifi", ready({ scans: { [id]: { before: 1000, latest: 1000 } } }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending", "no newer scan yet");
  assert.equal((statusIn(observeIn(book, "wifi", ready({ scans: { "wifi-99": { before: 0, latest: 5 } } })), id) as { phase: string }).phase, "pending", "another request's scan");
  book = observeIn(book, "wifi", ready({ scans: { [id]: { before: 1000, latest: 2500 } } }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "applied");
  // radio off meanwhile: disappeared.
  assert.equal((statusIn(observeIn(r.book, "wifi", ready({ enabled: false })), id) as { reason?: string }).reason, "disappeared");
  // timeout when NM never reports a newer scan (e.g. rate-limited).
  assert.equal((statusIn(expire(r.book, 20000), id) as { reason?: string }).reason, "timeout");
});

test("readback: already-satisfied requests apply at once (still dispatched)", () => {
  const r = invokeIn(emptyBook, "wifi", "setEnabled", true, ready(), 0);
  const id = (r.start as { accepted: string }).accepted;
  assert.equal((statusIn(r.book, id) as { phase: string }).phase, "applied");
  assert.equal(r.dispatch, undefined);
});

test("busy: one write in flight per provider", () => {
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, ready(), 0);
  assert.deepEqual(invokeIn(r.book, "wifi", "setEnabled", true, ready(), 1).start, { error: "busy" });
  assert.deepEqual(invokeIn(r.book, "wifi", "connect", idOf(cafe), ready(), 1).start, { error: "busy" });
});

test("the switch ends a join or a scan, not another switch", () => {
  for (const [op, input] of [["connect", idOf(cafe)], ["rescan", null]] as const) {
    const one = invokeIn(emptyBook, "wifi", op, input, ready(), 0);
    const off = invokeIn(one.book, "wifi", "setEnabled", false, ready(), 1);
    assert.equal(off.dispatch?.target, false);
    assert.deepEqual(settledBetween(one.book, off.book), ["wifi-1"]);
    assert.deepEqual(invokeIn(off.book, "wifi", "setEnabled", true, ready(), 2).start, { error: "busy" });
  }
});

test("failures: driver error, timeout, network disappearing", () => {
  const a = invokeIn(emptyBook, "wifi", "setEnabled", false, ready(), 0);
  const ida = (a.start as { accepted: string }).accepted;
  assert.deepEqual(statusIn(failRequest(a.book, ida, "driver"), ida), { request: ida, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "driver" });

  const t = expire(a.book, 8000);
  assert.deepEqual(statusIn(t, ida), { request: ida, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "timeout" });
  assert.equal(expire(a.book, 7999), a.book, "unchanged book is the same object");

  const c = invokeIn(emptyBook, "wifi", "connect", idOf(cafe), ready(), 0);
  const idc = (c.start as { accepted: string }).accepted;
  const left = observeIn(c.book, "wifi", ready({ networks: [home] }));
  assert.deepEqual(statusIn(left, idc), { request: idc, vertical: "wifi", op: "connect", phase: "failed", reason: "disappeared" });
  const joined = observeIn(c.book, "wifi", ready({ networks: [{ ...home, connected: false }, { ...cafe, connected: true }] }));
  assert.equal((statusIn(joined, idc) as { phase: string }).phase, "applied");
});

test("status: unknown ids reported; finished results bounded, pending kept", () => {
  assert.deepEqual(statusIn(emptyBook, "wifi-99"), { error: "unknown" });
  let book: Book = emptyBook;
  for (let i = 0; i < keepFinished + 5; i++) {
    const r = invokeIn(book, "wifi", "setEnabled", true, ready(), i); // applied at once
    book = r.book;
  }
  assert.equal(book.requests.length, keepFinished);
  assert.deepEqual(statusIn(book, "wifi-1"), { error: "unknown" });
  const p = invokeIn(book, "wifi", "setEnabled", false, ready(), 99);
  assert.equal(p.book.requests.length, keepFinished + 1);
  assert.ok(pendingOf(p.book, "wifi"));
});

test("read: public state with opaque ids, pending and last failure; no names leak into ids", () => {
  const avail = ready();
  const out = readOut(emptyBook, "wifi", avail) as { status: string; state: { networks: { id: string; name: string }[] }; pending: null; failure: null };
  assert.equal(out.status, "ready");
  assert.equal(out.pending, null);
  assert.ok(out.state.networks.every((n) => !n.id.includes(n.name)));
  assert.ok(!("connecting" in out.state) && !("hardware" in out.state));
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, avail, 0);
  const failed = failRequest(r.book, "wifi-1", "driver");
  assert.deepEqual((readOut(failed, "wifi", avail) as { failure: unknown }).failure, { request: "wifi-1", reason: "driver" });
  assert.deepEqual(readOut(emptyBook, "nope", avail), { error: "unknown" });
  assert.deepEqual(readOut(emptyBook, "wifi", { status: "loading" }), { status: "loading", pending: null, failure: null });
});

test("face, toggle and sections emit calls, not commands", () => {
  const s = (ready() as { state: Parameters<typeof wifi.face>[0] }).state;
  assert.deepEqual(wifi.face(s), { symbol: "wifi", value: 0.8, summary: "home" });
  assert.deepEqual(wifi.toggle(s).change(false), { op: "setEnabled", input: false });
  const detail = wifi.sections(s, "detail");
  assert.deepEqual(detail.map((x) => x.title), ["Wi-Fi", "Networks"]);
  const row = detail[1]!.rows[0]!;
  assert.equal(row.kind, "choice");
  assert.deepEqual(row.kind === "choice" && row.action, { op: "connect", input: idOf(home) });
  assert.deepEqual(wifi.sections(s, "settings").map((x) => x.rows.length), [1, 2, 2]);
  const off = (ready({ enabled: false }) as { state: Parameters<typeof wifi.face>[0] }).state;
  assert.deepEqual(wifi.face(off), { symbol: "wifi.slash", summary: "off" });
  assert.equal(wifi.sections(off, "detail").length, 1);
});

test("round 2 S1: joining an unknown open network keeps its handle through its new saved profile", () => {
  const office2 = { ...office, profiles: ["uuid-office"] };
  const c = invokeIn(emptyBook, "wifi", "connect", idOf(cafe), ready({ networks: [home, cafe, office2] }), 0);
  const id = (c.start as { accepted: string }).accepted;
  assert.deepEqual((c.dispatch?.target as { before: string[] }).before, ["uuid-office"]);
  // NM's AddAndActivateConnection saves a profile: the row's id changes.
  const saved = { ...cafe, known: true, profiles: ["uuid-new"] };
  let book = observeIn(c.book, "wifi", ready({ networks: [home, { ...saved, connecting: true }, office2] }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending", "still joining under its new profile");
  book = observeIn(book, "wifi", ready({ networks: [{ ...home, connected: false }, { ...saved, connected: true }, office2] }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "applied");
  // unrelated replacements don't count: other security, or a profile that existed before.
  const wpa = { ...cafe, security: "Wpa2Psk", known: true, profiles: ["uuid-new"], connected: true };
  assert.equal((statusIn(observeIn(c.book, "wifi", ready({ networks: [{ ...home, connected: false }, wpa, office2] })), id) as { reason?: string }).reason, "disappeared");
  const preexisting = { ...cafe, known: true, profiles: ["uuid-office"], connected: true };
  assert.equal((statusIn(observeIn(c.book, "wifi", ready({ networks: [{ ...home, connected: false }, preexisting] })), id) as { reason?: string }).reason, "disappeared");
  // a known network's join never adopts another profile.
  const k = invokeIn(emptyBook, "wifi", "connect", idOf(office2), ready({ networks: [home, office2] }), 0);
  const kid = (k.start as { accepted: string }).accepted;
  const other = { ...office, profiles: ["uuid-x"], connected: true };
  assert.equal((statusIn(observeIn(k.book, "wifi", ready({ networks: [{ ...home, connected: false }, other] })), kid) as { reason?: string }).reason, "disappeared");
  // connected elsewhere while the new profile is listed: still pending, not applied.
  const elsewhere = observeIn(c.book, "wifi", ready({ networks: [home, saved, office2] }));
  assert.equal((statusIn(elsewhere, id) as { phase: string }).phase, "pending");
});

test("round 2 S2: a mismatched radio readback stays pending until the grace ends", () => {
  const r = invokeIn(emptyBook, "wifi", "setEnabled", true, ready({ enabled: false }), 0);
  const id = (r.start as { accepted: string }).accepted;
  let book = observeIn(r.book, "wifi", ready({ enabled: false, radio: { [id]: { value: false, final: false } } }));
  assert.equal((statusIn(book, id) as { phase: string }).phase, "pending", "rfkill not caught up yet");
  const late = observeIn(book, "wifi", ready({ radio: { [id]: { value: true, final: false } } }));
  assert.equal((statusIn(late, id) as { phase: string }).phase, "applied", "delayed match applies");
  book = observeIn(book, "wifi", ready({ enabled: false, radio: { [id]: { value: false, final: true } } }));
  assert.deepEqual(statusIn(book, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "denied" });
  // malformed readbacks are dropped.
  const junk = adoptIn("wifi", readback({ radio: { [id]: true as unknown as { value: boolean; final: boolean } } }), 99) as { state: { radio: object } };
  assert.deepEqual(junk.state.radio, {});
});

test("round 2 S3: driver lines bind to the run's own request id; an expired run's output is dropped", () => {
  assert.deepEqual(driverLine("wifi-2 read true", "wifi-2"), { request: "wifi-2", radio: { value: true, final: false } });
  assert.deepEqual(driverLine("wifi-2 final false", "wifi-2"), { request: "wifi-2", radio: { value: false, final: true } });
  assert.deepEqual(driverLine("wifi-2 before 1200", "wifi-2"), { request: "wifi-2", scan: "before", at: 1200 });
  assert.deepEqual(driverLine("wifi-2 latest -1", "wifi-2"), { request: "wifi-2", scan: "latest", at: -1 });
  // the old run (wifi-1) exits after the retry (wifi-2) started: ignored.
  assert.equal(driverLine("wifi-1 final false", "wifi-2"), null);
  assert.equal(driverLine("wifi-1 error Not authorized to perform this operation", "wifi-2"), null);
  assert.equal(driverLine("wifi-2 read maybe", "wifi-2")?.request, "wifi-2");
  assert.equal(driverLine("garbage", "wifi-2"), null);
  assert.equal(driverLine("wifi-2 read true", ""), null);
  // book side: a late failure of the expired request leaves the retry pending.
  const a = invokeIn(emptyBook, "wifi", "setEnabled", false, ready(), 0);
  const ida = (a.start as { accepted: string }).accepted;
  const timedOut = expire(a.book, 8000);
  const b = invokeIn(timedOut, "wifi", "setEnabled", false, ready(), 8001);
  const idb = (b.start as { accepted: string }).accepted;
  assert.notEqual(ida, idb);
  assert.equal(failRequest(b.book, ida, "driver"), b.book);
});

test("round 2 S4: NetworkManager permission errors are denied, others driver", () => {
  const real = [
    "Failed to set property WirelessEnabled on interface org.freedesktop.NetworkManager: Not authorized to perform this operation",
    "Call failed: Not authorized to perform this operation",
    "org.freedesktop.NetworkManager.PermissionDenied: Not authorized to perform this operation",
    "Failed to set property WirelessEnabled on interface org.freedesktop.NetworkManager: Access denied",
    "org.freedesktop.DBus.Error.AccessDenied: Rejected send message",
    "Interactive authentication required.",
  ];
  for (const text of real) assert.equal(driverReason(text), "denied", text);
  assert.equal(driverReason("Failed to set property WirelessEnabled: Connection timed out"), "driver");
  assert.equal(driverReason("Could not activate remote peer."), "driver");
  assert.deepEqual(driverLine(`wifi-3 error ${real[0]}`, "wifi-3"), { request: "wifi-3", failed: "denied" });
});

test("round 2 S6: messages depend on the operation", () => {
  assert.equal(wifiMessage("setEnabled", "denied", false), "blocked (hardware switch)");
  assert.notEqual(wifiMessage("setEnabled", "denied", true), "needs a password");
  assert.equal(wifiMessage("connect", "denied"), "needs a password");
  assert.equal(wifiMessage("connect", "credentials"), "needs a password");
  assert.equal(wifiMessage("connect", "disappeared"), "out of range");
  assert.equal(wifiMessage("connect", "stale"), "gone · refreshing");
  assert.equal(wifiMessage("setEnabled", "timeout"), "didn't switch · timed out");
  assert.equal(wifiMessage("rescan", "timeout"), "scan timed out");
});

test("round 2 S7: discovery holds expire; a rescan hold is bounded", () => {
  assert.ok(rescanHoldMs > 0 && rescanHoldMs < holdMs);
  const holds = { "controlcenter-eDP-1": 1000 + holdMs, rescan: 1000 + rescanHoldMs };
  assert.deepEqual(Object.keys(prune(holds, 1000 + rescanHoldMs - 1)).sort(), ["controlcenter-eDP-1", "rescan"]);
  assert.deepEqual(Object.keys(prune(holds, 1000 + rescanHoldMs)), ["controlcenter-eDP-1"]);
  assert.deepEqual(prune(holds, 1000 + holdMs), {});
});

test("Logic.js matches the sources and runs the same checks", () => {
  const committed = readFileSync(new URL("Logic.js", import.meta.url), "utf8");
  assert.equal(committed, renderLogic(), "Logic.js is stale: run build.ts");
  const context: Record<string, unknown> = {};
  vm.runInNewContext(`${committed.replace(/^\.pragma library$/m, "")}\nthis.invokeJson = invokeJson; this.adoptIn = adoptIn; this.emptyBook = emptyBook;`, context);
  const qmlAdopt = context["adoptIn"] as typeof adoptIn;
  const qmlInvoke = context["invokeJson"] as typeof invokeJson;
  const avail = qmlAdopt("wifi", readback(), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(qmlInvoke(context["emptyBook"] as Book, "wifi", "setEnabled", "false", avail, 0).start)), { accepted: "wifi-1" });
  assert.deepEqual(JSON.parse(JSON.stringify(qmlInvoke(context["emptyBook"] as Book, "wifi", "setEnabled", "0", avail, 0).start)), { error: "invalid" });
});
