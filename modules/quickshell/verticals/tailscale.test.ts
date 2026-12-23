/**
 * tailscale.ts: what a read means, what a request does, and the machine under
 * events in any order. shapes are tailscaled 1.104.6's; every name is made up.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/tailscale.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adoptIn, choicesOf, detailOf, failText, invokeIn, observeIn, readOut, slotOf } from "./registry.ts";
import { results } from "../launcher/results.ts";
import { opaqueId } from "./ids.ts";
import { tailscale, tsDown, tsInit, tsMark, tsNews, tsParse, tsPlan, tsReadback, tsReadCommand, tsSilenceMs, tsStep, tsWatchCommand, tsWriteCommand, type Tailscale, type TsSnap } from "./tailscale.ts";
import type { WatchDown, WatchEvent, WatchState } from "./watch.ts";
import { emptyBook, failRequest, pendingOf, statusOf } from "./vertical.ts";

type Fake = { backend: string; exit?: string; ip?: string; peers?: { id: string; name: string; online: boolean; option?: boolean; host?: string }[]; tailnet?: string | null };
/** what the two answers look like, indented as the daemon does. */
function said(d: Fake): string {
  const peer: Record<string, unknown> = {};
  for (const p of d.peers ?? []) peer[`nodekey:${p.id}`] = { ID: p.id, HostName: p.host ?? "localhost", DNSName: p.name === "" ? "" : `${p.name}.made-up.ts.net.`, Online: p.online, ExitNode: false, ExitNodeOption: p.option !== false, TailscaleIPs: ["192.0.2.7"] };
  const status = { Version: "1.104.6", BackendState: d.backend, AuthURL: "", Self: { ID: "nself", HostName: "me", Online: true }, Health: [], CurrentTailnet: d.tailnet === null ? null : { Name: d.tailnet ?? "made-up.example", MagicDNSSuffix: "made-up.ts.net" }, Peer: d.peers ? peer : null };
  const prefs = { WantRunning: d.backend === "Running", ExitNodeID: d.exit ?? "", ExitNodeIP: d.ip ?? "", OperatorUser: "tester" };
  return JSON.stringify(status, null, "\t") + "\n" + tsMark + JSON.stringify(prefs, null, "\t") + "\n" + tsMark;
}
const lamp = { id: "nLamp", name: "lamp", online: true };
const attic = { id: "nAttic", name: "attic", online: false };
const desk = { id: "nDesk", name: "desk", online: true, option: false };
const x = (key: string) => opaqueId("x", [key]);
const on: Fake = { backend: "Running", peers: [attic, desk, lamp] };

const view = (d: Fake): Tailscale => {
  const snap = tsParse(said(d))!;
  return { live: true, phase: snap.phase, tailnet: snap.tailnet, exit: snap.exit, nodes: snap.nodes, at: 1000, done: "" };
};
const ready = (s: Tailscale, generation = 1) => adoptIn("tailscale", s, generation);

test("a read: the state, the tailnet, devices that offer an exit, online first", () => {
  const s = tsParse(said(on))!;
  assert.deepEqual([s.phase, s.tailnet, s.exit], ["on", "made-up.example", ""]);
  assert.deepEqual(s.nodes.map((n) => [n.name, n.online]), [["lamp", true], ["attic", false]]);
  assert.equal(tsParse(said({ ...on, exit: "nAttic" }))!.exit, x("nAttic"));
});

test("every backend state has its own word; one we don't know isn't off", () => {
  const word = (backend: string) => slotOf(emptyBook, "tailscale", ready(view({ backend })))!.summary;
  assert.deepEqual(["Running", "Starting", "Stopped", "NeedsLogin", "NeedsMachineAuth", "InUseOtherUser", "NoState", "Newer"].map(word),
    ["On", "Connecting", "Off", "Sign-in needed", "Approval needed", "Used by another account", "Starting", "Starting"]);
});

test("the exit node in use stays listed when it's gone or was set by address", () => {
  const gone = tsParse(said({ ...on, exit: "nGone" }))!;
  assert.deepEqual(gone.nodes.find((n) => n.id === gone.exit), { id: x("nGone"), key: "nGone", name: "Missing device", online: false });
  assert.notEqual(tsParse(said({ ...on, ip: "192.0.2.9" }))!.exit, "");
  assert.equal(slotOf(emptyBook, "tailscale", ready(view({ ...on, exit: "nGone" })))!.summary, "Exit node offline");
  assert.equal(slotOf(emptyBook, "tailscale", ready(view({ ...on, exit: "nLamp" })))!.summary, "via lamp");
  // one that stopped offering is still the one in use.
  assert.equal(tsParse(said({ ...on, exit: "nDesk" }))!.nodes.length, 3);
});

test("names from elsewhere are one line of plain text", () => {
  const s = tsParse(said({ backend: "Running", tailnet: "a\nb\u202e", peers: [{ id: "n1", name: "", host: "<b>x</b>\u0007\n\u2066y", online: true }, { id: "n2", name: "", host: "", online: true }] }))!;
  assert.equal(s.tailnet, "a b");
  assert.deepEqual(s.nodes.map((n) => n.name), ["<b>x</b> y", "Unnamed device"]);
});

test("anything else at the socket is no state at all", () => {
  for (const text of ["", "null", "[]", "{", "{}" + tsMark + "{}", said(on).split(tsMark)[0]!, tsMark, `{"BackendState":5}${tsMark}{}`]) assert.equal(tsParse(text), null, text.slice(0, 30));
  assert.equal(tsParse(`{"BackendState":"Running","Peer":{"a":null,"b":3,"c":{"ID":7}}}${tsMark}{}`)!.nodes.length, 0);
});

test("the stream says when to read again; traffic and moving addresses don't", () => {
  const news = (o: unknown) => tsNews(JSON.stringify({ Version: "1.104.6", ...(o as object) }));
  for (const o of [{ State: 6, SessionID: "s" }, { State: 0 }, { Prefs: {} }, { SelfChange: {} }, { PeersChanged: [{}] }, { PeersRemoved: [1] }, { PeerChangedPatch: [{ NodeID: 1 }, { NodeID: 2, Online: false }] }]) assert.equal(news(o), true, JSON.stringify(o));
  for (const o of [{}, { Engine: { RBytes: 1 } }, { State: null }, { PeerChangedPatch: [{ NodeID: 1, DERPRegion: 3 }] }]) assert.equal(news(o), false, JSON.stringify(o));
  assert.equal(tsNews("not json"), false);
});

test("the commands reach only the socket, and a change is the one pref", () => {
  for (const c of [tsWatchCommand("/s"), tsReadCommand("/s"), tsWriteCommand("/s", "{}")]) {
    assert.deepEqual(c.slice(0, 7), ["curl", "-q", "-s", "--noproxy", "*", "--unix-socket", "/s"]);
    for (const a of c) if (a.startsWith("http")) assert.match(a, /^http:\/\/local-tailscaled\.sock\/localapi\/v0\//);
  }
  const s = tsParse(said(on))!;
  assert.deepEqual(tsPlan("setConnected", false, s), { body: '{"WantRunning":false,"WantRunningSet":true}' });
  assert.deepEqual(tsPlan("setConnected", true, s), { body: "" });
  const set = tsPlan("setExitNode", x("nLamp"), s) as { body: string };
  assert.equal(JSON.parse(set.body).ExitNodeID, "nLamp");
  const clear = tsPlan("setExitNode", "", tsParse(said({ ...on, exit: "nGone" }))!) as { body: string };
  assert.deepEqual(JSON.parse(clear.body), { ExitNodeID: "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true, AutoExitNode: "", AutoExitNodeSet: true });
  assert.deepEqual(tsPlan("setExitNode", x("nAttic"), s), { fail: "driver" });
  assert.deepEqual(tsPlan("setExitNode", x("nNever"), s), { fail: "disappeared" });
  // never a write that could start a login.
  for (const v of [true, false]) assert.deepEqual(tsPlan("setConnected", v, tsParse(said({ backend: "NeedsLogin" }))!), { fail: "credentials" });
});

test("turning off asks, on a tile and in the card; turning on doesn't", () => {
  const t = slotOf(emptyBook, "tailscale", ready(view(on)))!.toggle!;
  assert.deepEqual([t.on, t.asks, t.action], [true, true, { op: "setConnected", input: false }]);
  const card = detailOf(emptyBook, "tailscale", ready(view(on)), null, "");
  assert.equal(card.toggle, null);
  assert.equal(card.sections[0]!.rows[0]!.confirm!.action, "Turn off");
  assert.deepEqual(card.sections[2]!.rows.map((r) => [r.label, r.detail, r.checked]), [["None", "", true], ["lamp", "Online", false], ["attic", "Offline", false]]);
  const off = slotOf(emptyBook, "tailscale", ready(view({ backend: "Stopped" })))!.toggle!;
  assert.deepEqual([off.on, off.asks], [false, false]);
  assert.equal(detailOf(emptyBook, "tailscale", ready(view({ backend: "Stopped" })), null, "").toggle!.on, false);
  assert.equal(tailscale.commands.find((c) => c.id === "tailscale-off")!.kind, "confirm");
});

test("signed out, not running, hanging or not read yet is neither on nor off", () => {
  const states: Tailscale[] = [view({ backend: "NeedsLogin" }), view({ backend: "NeedsMachineAuth" }), view({ backend: "NoState" }), { ...view(on), live: false },
    ...(["gone", "silent", "refused", "odd", "unknown"] as const).map((phase) => ({ ...view({ backend: "Stopped" }), phase }))];
  for (const s of states) {
    assert.equal(slotOf(emptyBook, "tailscale", ready(s))!.toggle, null, s.phase);
    const d = detailOf(emptyBook, "tailscale", ready(s), null, "");
    assert.ok(d.sections.every((sec) => sec.rows.every((r) => r.kind === "status")), s.phase);
    assert.equal((readOut(emptyBook, "tailscale", ready(s)) as { state: { connected: unknown } }).state.connected, null);
  }
  assert.equal(slotOf(emptyBook, "tailscale", ready({ ...view(on), live: false }))!.summary, "…");
});

test("the launcher lists none first and picks by the opaque id", () => {
  const list = choicesOf("tailscale", ready(view({ ...on, exit: "nLamp" })));
  assert.deepEqual(list.map((c) => [c.title, c.current]), [["none", false], ["lamp", true], ["attic · offline", false]]);
  const rows = results({ query: "", scope: { kind: "command", commandId: "tailscale-exit-node" }, apps: [], commands: tailscale.commands, providers: { "vertical:tailscale": list } });
  assert.deepEqual(rows.map((r) => (r.action as unknown as { steps: string[][] }).steps[0]!.slice(-1)[0]), ['""', `"${x("nLamp")}"`, `"${x("nAttic")}"`]);
});

test("nothing published names a device by tailscale's own id", () => {
  const text = JSON.stringify(readOut(emptyBook, "tailscale", ready(view({ ...on, exit: "nLamp" }))));
  assert.ok(!text.includes("nLamp") && !text.includes("nodekey") && !text.includes("192.0.2"), text);
});

test("requests: refused where they can't work, applied only by a later read", () => {
  const at = (s: Tailscale, op: string, input: unknown) => invokeIn(emptyBook, "tailscale", op, input, ready(s), 0);
  assert.deepEqual(at(view({ backend: "NeedsLogin" }), "setConnected", true).start, { error: "unavailable" });
  assert.deepEqual(at(view(on), "setExitNode", x("nNever")).start, { error: "stale" });
  assert.deepEqual(at(view(on), "setExitNode", x("nAttic")).start, { error: "unavailable" });
  assert.deepEqual(at(view({ backend: "Stopped" }), "setExitNode", "").start, { error: "unavailable" });
  for (const bad of [null, "on", 1, "--exit-node=x", "x'; rm"]) for (const op of ["setConnected", "setExitNode"]) assert.deepEqual(at(view(on), op, bad).start, { error: "invalid" });
  const b = at(view(on), "setConnected", false).book;
  // off by somebody else, before our own change was seen: not ours yet.
  const early = observeIn(b, "tailscale", ready(view({ backend: "Stopped" }), 2));
  assert.equal(pendingOf(early, "tailscale")?.id, "tailscale-1");
  const late = observeIn(b, "tailscale", ready({ ...view({ backend: "Stopped" }), done: "tailscale-1" }, 2));
  assert.deepEqual(statusOf(late, "tailscale-1"), { request: "tailscale-1", vertical: "tailscale", op: "setConnected", phase: "applied" });
});

test("a refusal says why", () => {
  assert.equal(failText("tailscale", "setConnected", "denied", view(on)), "no permission");
  assert.equal(failText("tailscale", "setConnected", "credentials", view({ backend: "NeedsLogin" })), "sign-in needed");
  assert.equal(failText("tailscale", "setExitNode", "unavailable", view(on)), "offline");
  assert.equal(failText("tailscale", "setConnected", "driver", { ...view(on), phase: "gone" }), "not running");
});

// ---- the machine against a daemon that restarts, hangs and changes by itself.

type Daemon = { up: boolean; hangs: boolean; operator: boolean; backend: string; exit: string };
/** everything the provider would have out, and the daemon behind it. */
class World {
  s: WatchState<TsSnap> = tsInit;
  d: Daemon = { up: true, hangs: false, operator: true, backend: "Running", exit: "" };
  now = 1_000_000;
  timer = 0; // when it fires, 0: not set
  stream = 0; // the process running, by number
  old: number[] = []; // killed ones whose end hasn't been told yet
  sent = 0; // news not yet delivered to it
  read: { ask: number; answer: { down: "" | WatchDown; text: string } | null } | null = null;
  write: { request: string; body: string } | null = null;
  reads = 0;
  failures = new Map<string, string>();
  step(e: WatchEvent): void {
    const o = tsStep(this.s, e);
    this.s = o.state;
    if (o.failed) this.failures.set(o.failed.request, o.failed.reason);
    if (o.timer > 0) this.timer = this.now + o.timer;
    else if (o.timer === 0) this.timer = 0;
    if (o.read) { assert.equal(this.read, null, "one read at a time"); this.read = { ask: o.read, answer: null }; this.reads++; }
    if (o.write) { assert.equal(this.write, null, "one change at a time"); this.write = o.write; }
    if (this.stream !== this.s.stream) { if (this.stream) this.old.push(this.stream); this.stream = this.s.stream; this.sent = this.stream && this.d.up && !this.d.hangs ? 1 : 0; }
  }
  peers = [attic, desk, lamp];
  answer(): { down: "" | WatchDown; text: string } {
    if (!this.d.up) return { down: tsDown(7), text: "" };
    if (this.d.hangs) return { down: tsDown(28), text: "" };
    return { down: tsDown(0), text: said({ backend: this.d.backend, exit: this.d.exit, peers: this.peers }) };
  }
  change(d: Partial<Daemon>): void {
    Object.assign(this.d, d);
    if (this.stream && this.d.up && !this.d.hangs) this.sent++;
  }
  /** one thing that is due happens; false when nothing is. `pick` in 0..1. */
  tick(pick: number): boolean {
    const due: (() => void)[] = [];
    if (this.read && !this.read.answer) due.push(() => { this.read!.answer = this.answer(); });
    if (this.read && this.read.answer) due.push(() => { const r = this.read!; this.read = null; this.step({ kind: "reply", ask: r.ask, at: this.now, ...r.answer! }); });
    if (this.write) due.push(() => {
      const w = this.write!;
      this.write = null;
      let status = 0;
      if (this.d.up && !this.d.hangs) {
        status = this.d.operator ? 200 : 403;
        const p = JSON.parse(w.body);
        if (status === 200 && p.WantRunningSet) this.change({ backend: p.WantRunning ? "Running" : "Stopped" });
        if (status === 200 && p.ExitNodeIDSet) this.change({ exit: p.ExitNodeID });
      }
      this.step({ kind: "wrote", request: w.request, status });
    });
    if (this.stream && !this.d.up) due.push(() => { const n = this.stream; this.stream = 0; this.step({ kind: "ended", stream: n }); });
    if (this.stream && this.d.up && !this.d.hangs && this.sent) due.push(() => { this.sent--; this.step({ kind: "line", stream: this.stream, news: true, at: this.now }); });
    if (this.old.length) due.push(() => this.step({ kind: "ended", stream: this.old.shift()! }));
    if (due.length === 0) return false;
    due[Math.min(due.length - 1, Math.floor(pick * due.length))]!();
    return true;
  }
  /** let `ms` pass: due things first, heartbeats every 2 s, the timer on time. */
  pass(ms: number, random: () => number = () => 0): void {
    const end = this.now + ms;
    while (this.now < end) {
      let n = 0;
      while (this.tick(random())) assert.ok(++n < 500, "it never comes to rest");
      this.now += 100;
      if (this.timer && this.now >= this.timer) { this.timer = 0; this.step({ kind: "timer" }); }
      if (this.now % 2000 === 0 && this.stream && this.d.up && !this.d.hangs) this.step({ kind: "line", stream: this.stream, news: false, at: this.now });
    }
    while (this.tick(random())) { /* what the last moment started */ }
  }
  shows(): string { const r = tsReadback(this.s); return r.live ? r.phase : "…"; }
  resting(): boolean { return this.stream === 0 && this.timer === 0 && !this.read && !this.write && this.s.job === null; }
}
const phaseNow = (d: Daemon): string => (!d.up ? "gone" : d.hangs ? "silent" : tsParse(said({ backend: d.backend }))!.phase);

test("held: true at once, and nothing but heartbeats after", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  assert.equal(w.shows(), "…");
  w.pass(1000);
  assert.equal(w.shows(), "on");
  const reads = w.reads;
  w.pass(120_000);
  assert.equal(w.reads, reads);
  w.change({ backend: "Stopped" });
  w.pass(200);
  assert.equal(w.shows(), "off");
});

test("let go: no stream, no timer, no read, and what it showed no longer counts", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  w.pass(5000);
  w.step({ kind: "hold", on: false });
  w.pass(100);
  assert.ok(w.resting());
  assert.equal(w.shows(), "…");
  const reads = w.reads;
  w.change({ up: false });
  w.pass(60_000);
  assert.equal(w.reads, reads);
});

test("a daemon that restarts, hangs or slept through reads true within seconds, both ways", () => {
  for (const broken of [{ up: false }, { hangs: true }]) {
    const w = new World();
    w.step({ kind: "hold", on: true });
    w.pass(3000);
    w.change(broken);
    w.pass(tsSilenceMs + 3000);
    assert.equal(w.shows(), phaseNow(w.d));
    const reads = w.reads;
    w.pass(60_000);
    assert.ok(w.reads - reads <= 26, `${w.reads - reads} reads a minute`);
    w.change({ up: true, hangs: false, backend: "NeedsLogin" });
    w.pass(6000);
    assert.equal(w.shows(), "login");
  }
  // it wakes on the same connection and has no news to tell.
  const h = new World();
  h.step({ kind: "hold", on: true });
  h.pass(3000);
  h.d.hangs = true;
  h.pass(6000);
  h.d.hangs = false;
  h.pass(6000);
  assert.equal(h.shows(), "on");
  // asleep: no line for an hour, and what changed meanwhile sent no news.
  const w = new World();
  w.step({ kind: "hold", on: true });
  w.pass(3000);
  w.d.backend = "Stopped";
  w.now += 3_600_000;
  w.step({ kind: "line", stream: w.stream, news: false, at: w.now });
  w.pass(200);
  assert.equal(w.shows(), "off");
});

test("a daemon that never sends a heartbeat isn't polled", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  while (w.tick(0)) { /* until read */ }
  for (let i = 0; i < 5; i++) if (w.timer) { w.now = w.timer; w.timer = 0; w.step({ kind: "timer" }); while (w.tick(0)) { /* its read */ } }
  assert.equal(w.timer, 0);
  assert.equal(w.shows(), "on");
});

test("a request from a script, nobody looking: looks, changes, confirms, rests", () => {
  const w = new World();
  w.step({ kind: "request", request: "r1", op: "setConnected", value: false });
  w.pass(500);
  assert.equal(w.d.backend, "Stopped");
  assert.deepEqual([tsReadback(w.s).done, w.shows()], ["r1", "off"]);
  w.step({ kind: "settled", request: "r1" });
  w.pass(100);
  assert.ok(w.resting());
});

test("a request that can't: no operator, signed out, daemon gone, exit node gone", () => {
  const run = (d: Partial<Daemon>, op: "setConnected" | "setExitNode", value: boolean | string, peers = [lamp]) => {
    const w = new World();
    Object.assign(w.d, d);
    w.peers = peers as typeof w.peers;
    w.step({ kind: "request", request: "r1", op, value });
    w.pass(4000);
    assert.ok(w.resting(), JSON.stringify(d));
    return w.failures.get("r1");
  };
  assert.equal(run({ operator: false }, "setConnected", false), "denied");
  assert.equal(run({ backend: "NeedsLogin" }, "setConnected", true), "credentials");
  assert.equal(run({ up: false }, "setConnected", true), "driver");
  assert.equal(run({ hangs: true }, "setConnected", true), "driver");
  assert.equal(run({}, "setExitNode", x("nAttic")), "disappeared");
});

test("any order of events: it ends true, and at rest when let go", () => {
  for (let seed = 1; seed <= 600; seed++) {
    let r = seed;
    const random = (): number => { r = (r * 48271) % 2147483647; return r / 2147483647; };
    const w = new World();
    let held = false;
    let asked = 0;
    for (let i = 0; i < 60; i++) {
      const k = Math.floor(random() * 13);
      if (k < 5) w.tick(random());
      else if (k === 5) w.step({ kind: "hold", on: (held = !held) });
      else if (k === 6) w.change({ backend: ["Running", "Stopped", "NeedsLogin", "Starting"][Math.floor(random() * 4)]! });
      else if (k === 7) w.change({ up: random() < 0.7 });
      else if (k === 8) w.change({ hangs: random() < 0.3 });
      else if (k === 9 && !w.s.job && !w.write) w.step({ kind: "request", request: `r${++asked}`, op: random() < 0.5 ? "setConnected" : "setExitNode", value: random() < 0.5 });
      else if (k === 10 && w.s.job && w.s.job.step !== "write") w.step({ kind: "settled", request: w.s.job.request });
      else if (k === 11) w.step({ kind: "peek" });
      else w.pass(Math.floor(random() * 50) * 100, random);
    }
    w.d.operator = true;
    if (w.s.job) { w.pass(6000, random); if (w.s.job) w.step({ kind: "settled", request: w.s.job.request }); }
    w.pass(tsSilenceMs + 8000, random);
    if (held) assert.equal(w.shows(), phaseNow(w.d), `seed ${seed}`);
    w.step({ kind: "hold", on: false });
    w.pass(3000, random);
    assert.ok(w.resting(), `seed ${seed}: something still runs`);
  }
});

test("a read begun before the request decides nothing for it", () => {
  const w = new World();
  w.step({ kind: "peek" });
  w.tick(0); // answered "on", still on its way
  w.change({ backend: "NeedsLogin" });
  w.step({ kind: "request", request: "r1", op: "setConnected", value: true });
  const r = w.read!;
  w.read = null;
  w.step({ kind: "reply", ask: r.ask, at: w.now, ...r.answer! });
  assert.deepEqual([w.s.job?.step, tsReadback(w.s).done], ["look", ""]);
  w.pass(300);
  assert.equal(w.failures.get("r1"), "credentials");
});

test("a stream we ended ourselves isn't one that dropped", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  w.pass(1000);
  w.step({ kind: "hold", on: false });
  w.step({ kind: "hold", on: true });
  const now = w.s.stream;
  w.step({ kind: "ended", stream: now - 1 });
  assert.deepEqual([w.s.stream, w.s.wait], [now, "silence"]);
});

test("a late answer about an old request never fails a new one", () => {
  const book = invokeIn(emptyBook, "tailscale", "setConnected", false, ready(view(on)), 0).book;
  assert.equal(failRequest(book, "tailscale-0", "driver"), book);
  const w = new World();
  w.step({ kind: "request", request: "r1", op: "setConnected", value: false });
  while (!w.write) w.tick(0);
  w.step({ kind: "settled", request: "r1" });
  w.step({ kind: "request", request: "r2", op: "setConnected", value: true });
  const before = w.s.job;
  w.step({ kind: "wrote", request: "r1", status: 403 });
  assert.deepEqual([w.s.job, w.failures.size], [before, 0]);
});
