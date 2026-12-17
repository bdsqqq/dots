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
import { emptyBook, expire, failRequest, keepFinished, pendingOf, type Availability, type Book } from "./vertical.ts";
import { networkId, wifi, type WifiReadback } from "./wifi.ts";

const home = { name: "home", signal: 0.8, security: "Wpa2Psk", known: true, connected: true, connecting: false };
const cafe = { name: "cafe", signal: 0.4, security: "Open", known: false, connected: false, connecting: false };
const locked = { name: "neighbour", signal: 0.6, security: "Wpa2Psk", known: false, connected: false, connecting: false };
const office = { name: "office", signal: 0.3, security: "Sae", known: true, connected: false, connecting: false };

function readback(over: Partial<WifiReadback> = {}): WifiReadback {
  return { backend: true, device: true, enabled: true, hardware: true, scanning: false, networks: [home, cafe, locked, office], ...over };
}
let generation = 0;
const ready = (over: Partial<WifiReadback> = {}): Availability<unknown> => adoptIn("wifi", readback(over), ++generation);

test("registry lists literal ids", () => {
  assert.deepEqual(verticalIds(), ["wifi"]);
});

test("adopt: loading, unavailable, current first then by signal, opaque ids", () => {
  assert.deepEqual(adoptIn("wifi", undefined, 1), { status: "loading" });
  assert.deepEqual(adoptIn("wifi", readback({ backend: false }), 1), { status: "unavailable", reason: "no NetworkManager" });
  assert.deepEqual(adoptIn("wifi", readback({ device: false }), 1), { status: "unavailable", reason: "no wi-fi device" });
  const a = ready();
  assert.equal(a.status, "ready");
  const s = (a as { state: { current: string; networks: { id: string; name: string }[] } }).state;
  assert.deepEqual(s.networks.map((n) => n.name), ["home", "neighbour", "cafe", "office"]);
  assert.equal(s.current, networkId("home"));
  for (const n of s.networks) assert.match(n.id, /^w[0-9a-z]+$/);
  assert.notEqual(networkId("home"), networkId("cafe"));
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
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", networkId("neighbour"), ready(), 0).start, { error: "denied" });
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "connect", networkId("cafe"), ready(), 0).start, "open is fine");
  assert.ok("accepted" in invokeIn(emptyBook, "wifi", "connect", networkId("office"), ready(), 0).start, "known is fine");
});

test("stale ids: a network that left the list, or the radio off", () => {
  const gone = networkId("gone");
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", gone, ready(), 0).start, { error: "stale" });
  assert.deepEqual(invokeIn(emptyBook, "wifi", "connect", networkId("cafe"), ready({ enabled: false }), 0).start, { error: "unavailable" });
});

test("dispatch resolves the opaque id to the name; nothing else", () => {
  const r = invokeIn(emptyBook, "wifi", "connect", networkId("cafe"), ready(), 0);
  assert.deepEqual(r.dispatch, { vertical: "wifi", request: "wifi-1", op: "connect", input: networkId("cafe"), target: "cafe" });
});

test("readback: accepted is pending; only a newer matching readback applies it", () => {
  const before = ready();
  const r = invokeIn(emptyBook, "wifi", "setEnabled", false, before, 0);
  const id = (r.start as { accepted: string }).accepted;
  assert.deepEqual(statusIn(r.book, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "pending" });
  // an older poll that happens to match doesn't count.
  const stale = adoptIn("wifi", readback({ enabled: false }), (before as { generation: number }).generation);
  assert.equal(pendingOf(observeIn(r.book, "wifi", stale), "wifi")?.id, id);
  // a newer one that doesn't match yet keeps it pending.
  let book = observeIn(r.book, "wifi", ready());
  assert.equal(pendingOf(book, "wifi")?.id, id);
  book = observeIn(book, "wifi", ready({ enabled: false }));
  assert.deepEqual(statusIn(book, id), { request: id, vertical: "wifi", op: "setEnabled", phase: "applied" });
  assert.equal(pendingOf(book, "wifi"), undefined);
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
  assert.deepEqual(invokeIn(r.book, "wifi", "connect", networkId("cafe"), ready(), 1).start, { error: "busy" });
});

test("failures: driver error, timeout, network disappearing", () => {
  const a = invokeIn(emptyBook, "wifi", "setEnabled", false, ready(), 0);
  const ida = (a.start as { accepted: string }).accepted;
  assert.deepEqual(statusIn(failRequest(a.book, ida, "driver"), ida), { request: ida, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "driver" });

  const t = expire(a.book, 8000);
  assert.deepEqual(statusIn(t, ida), { request: ida, vertical: "wifi", op: "setEnabled", phase: "failed", reason: "timeout" });
  assert.equal(expire(a.book, 7999), a.book, "unchanged book is the same object");

  const c = invokeIn(emptyBook, "wifi", "connect", networkId("cafe"), ready(), 0);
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
  const failed = failRequest(r.book, "wifi", "driver");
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
  assert.deepEqual(row.kind === "choice" && row.action, { op: "connect", input: networkId("home") });
  assert.deepEqual(wifi.sections(s, "settings").map((x) => x.rows.length), [1, 2, 2]);
  const off = (ready({ enabled: false }) as { state: Parameters<typeof wifi.face>[0] }).state;
  assert.deepEqual(wifi.face(off), { symbol: "wifi.slash", summary: "off" });
  assert.equal(wifi.sections(off, "detail").length, 1);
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
