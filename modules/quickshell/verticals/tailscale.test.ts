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
import { tailscale, tsCalmMs, tsDown, tsInit, tsMark, tsNews, tsParse, tsPlan, tsReadback, tsReadCommand, tsSilenceMs, tsStep, tsWatchCommand, tsWriteCommand, tsWrote, type Tailscale, type TsSnap } from "./tailscale.ts";
import { watchCalm, watchTiles, type WatchDown, type WatchEvent, type WatchState } from "./watch.ts";
import { emptyBook, failRequest, pendingOf, statusOf } from "./vertical.ts";

type Fake = { backend: string; exit?: string; auto?: string; ip?: string; peers?: { id: string; name: string; online: boolean; option?: boolean; host?: string }[]; tailnet?: string | null };
/** what the two answers look like, indented as the daemon does. */
function said(d: Fake): string {
  const peer: Record<string, unknown> = {};
  for (const p of d.peers ?? []) peer[`nodekey:${p.id}`] = { ID: p.id, HostName: p.host ?? "localhost", DNSName: p.name === "" ? "" : `${p.name}.made-up.ts.net.`, Online: p.online, ExitNode: false, ExitNodeOption: p.option !== false, TailscaleIPs: ["192.0.2.7"] };
  const status = { Version: "1.104.6", BackendState: d.backend, AuthURL: "", Self: { ID: "nself", HostName: "me", Online: true }, Health: [], CurrentTailnet: d.tailnet === null ? null : { Name: d.tailnet ?? "made-up.example", MagicDNSSuffix: "made-up.ts.net" }, Peer: d.peers ? peer : null };
  const prefs = { WantRunning: d.backend === "Running", ExitNodeID: d.exit ?? "", ExitNodeIP: d.ip ?? "", ...(d.auto ? { AutoExitNode: d.auto } : {}), OperatorUser: "tester" };
  return JSON.stringify(status, null, "\t") + "\n" + tsMark + JSON.stringify(prefs, null, "\t") + "\n" + tsMark;
}
const lamp = { id: "nLamp", name: "lamp", online: true };
const attic = { id: "nAttic", name: "attic", online: false };
const desk = { id: "nDesk", name: "desk", online: true, option: false };
const x = (key: string) => opaqueId("x", [key]);
const on: Fake = { backend: "Running", peers: [attic, desk, lamp] };

const view = (d: Fake): Tailscale => {
  const snap = tsParse(said(d))!;
  return { live: true, phase: snap.phase, tailnet: snap.tailnet, auto: snap.auto, exit: snap.exit, nodes: snap.nodes, at: 1000, done: "", so: "" };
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
});

test("S21: half an answer is no state, so it can't pass for None", () => {
  const [status, prefs] = said({ ...on, exit: "nLamp" }).split(tsMark).map((t) => (t.trim() === "" ? {} : JSON.parse(t))) as [any, any];
  const read = (st: object, pr: object) => tsParse(JSON.stringify(st) + tsMark + JSON.stringify(pr) + tsMark);
  assert.equal(read(status, prefs)!.exit, x("nLamp"));
  assert.equal(read({ ...status, Peer: null }, prefs)!.nodes.length, 1);
  for (const field of ["ExitNodeID", "ExitNodeIP"]) for (const bad of [undefined, null, 5]) assert.equal(read(status, { ...prefs, [field]: bad }), null, `${field} ${bad}`);
  assert.equal(read(status, { ...prefs, AutoExitNode: 1 }), null);
  for (const Peer of [undefined, [], "x"]) assert.equal(read({ ...status, Peer }, prefs), null);
  for (const bad of [null, 3, { ID: 7 }, { ID: "n1" }, { ID: "n1", Online: true }, { ID: "n1", ExitNodeOption: true }]) assert.equal(read({ ...status, Peer: { ...status.Peer, bad } }, prefs), null, JSON.stringify(bad));
  // clearing it isn't done by one.
  const w = new World();
  w.d.exit = "nLamp";
  w.step({ kind: "request", request: "r1", op: "setExitNode", value: "" });
  while (w.s.job?.step !== "confirm") assert.ok(w.tick(0));
  w.answered({ down: "", text: JSON.stringify(status) + tsMark + "{}" + tsMark });
  assert.equal(tsReadback(w.s).done, "");
  w.pass(3000);
  assert.equal(tsReadback(w.s).done, "r1");
});

test("the stream says when to read again; traffic and moving addresses don't", () => {
  const news = (o: unknown) => tsNews(JSON.stringify({ Version: "1.104.6", ...(o as object) }));
  for (const o of [{ State: 6, SessionID: "s" }, { State: 0 }, { Prefs: {} }, { SelfChange: {} }, { PeersChanged: [{}] }, { PeersRemoved: [1] }, { PeerChangedPatch: [{ NodeID: 1 }, { NodeID: 2, Online: false }] }]) assert.equal(news(o), true, JSON.stringify(o));
  for (const o of [{}, { Engine: { RBytes: 1 } }, { State: null }, { PeerChangedPatch: [{ NodeID: 1, DERPRegion: 3 }] }]) assert.equal(news(o), false, JSON.stringify(o));
  for (const bad of ["not json", "", "[]", "5", "null"]) assert.equal(tsNews(bad), null, bad);
});

test("the commands reach only the socket, and a change is the one pref", () => {
  for (const c of [tsWatchCommand("/s"), tsReadCommand("/s"), tsWriteCommand("/s")]) {
    assert.deepEqual(c.slice(0, 7), ["curl", "-q", "-s", "--noproxy", "*", "--unix-socket", "/s"]);
    assert.ok(Number(c[c.indexOf("--max-filesize") + 1]) > 1e6);
    for (const a of c) if (a.startsWith("http")) assert.match(a, /^http:\/\/local-tailscaled\.sock\/localapi\/v0\//);
  }
  // what it changes comes on stdin: an argv can be read by anyone here.
  assert.equal(tsWriteCommand("/s")[tsWriteCommand("/s").indexOf("-d") + 1], "@-");
  const s = tsParse(said(on))!;
  assert.deepEqual(tsPlan("setConnected", false, s), { body: '{"WantRunning":false,"WantRunningSet":true}' });
  assert.deepEqual(tsPlan("setConnected", true, s), { body: "" });
  const set = tsPlan("setExitNode", x("nLamp"), s) as { body: string };
  assert.equal(JSON.parse(set.body).ExitNodeID, "nLamp");
  const clear = tsPlan("setExitNode", "", tsParse(said({ ...on, exit: "nGone" }))!) as { body: string };
  assert.deepEqual(JSON.parse(clear.body), { ExitNodeID: "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true });
  assert.deepEqual(tsPlan("setExitNode", x("nAttic"), s), { fail: "driver" });
  assert.deepEqual(tsPlan("setExitNode", x("nNever"), s), { fail: "disappeared" });
  // never a write that could start a login.
  for (const v of [true, false]) assert.deepEqual(tsPlan("setConnected", v, tsParse(said({ backend: "NeedsLogin" }))!), { fail: "credentials" });
});

test("S6: automatic choice shows as that, with its pick, and any other choice ends it", () => {
  const auto = view({ ...on, auto: "any", exit: "nLamp" });
  assert.deepEqual([auto.auto, auto.exit], [true, x("nLamp")]);
  assert.equal(slotOf(emptyBook, "tailscale", ready(auto))!.summary, "auto via lamp");
  const rows = (s: Tailscale) => detailOf(emptyBook, "tailscale", ready(s), null, "").sections[2]!.rows.map((r) => [r.label, r.detail, r.checked]);
  // S17: none stays first, in the card and in the launcher.
  assert.deepEqual(rows(auto), [["None", "", false], ["Automatic", "lamp", true], ["lamp", "Online", false], ["attic", "Offline", false]]);
  assert.deepEqual(choicesOf("tailscale", ready(auto)).map((c) => [c.id, c.title, c.current]),
    [["", "none", false], ["auto", "automatic · lamp", true], [x("nLamp"), "lamp", false], [x("nAttic"), "attic · offline", false]]);
  // no pick yet: not a device, and not "None" either.
  const none = view({ ...on, auto: "any", exit: "auto:any" });
  assert.deepEqual([none.auto, none.exit, none.nodes.length], [true, "", 2]);
  assert.equal(slotOf(emptyBook, "tailscale", ready(none))!.summary, "No exit node yet");
  assert.deepEqual(rows(none).slice(0, 2), [["None", "", false], ["Automatic", "None found yet", true]]);
  const out = (readOut(emptyBook, "tailscale", ready(none)) as { state: { exitNodeAuto: boolean } }).state;
  assert.equal(out.exitNodeAuto, true);
  // only listed while it's on, so nothing here turns it on.
  assert.equal(rows(view(on))[0]![0], "None");
  assert.deepEqual(invokeIn(emptyBook, "tailscale", "setExitNode", "auto", ready(view(on)), 0).start, { error: "stale" });
});

test("S6: by hand, over automatic choice, against tailscaled's own rules for an edit", () => {
  for (const [exit, wanted] of [["auto:any", x("nLamp")], ["nLamp", x("nLamp")], ["nLamp", ""], ["auto:any", ""]] as const) {
    const w = new World();
    Object.assign(w.d, { auto: "any", exit });
    w.step({ kind: "request", request: "r1", op: "setExitNode", value: wanted });
    w.pass(500);
    assert.deepEqual([w.d.auto, w.d.exit, tsReadback(w.s).done], ["", wanted === "" ? "" : "nLamp", "r1"], `${exit} → ${wanted}`);
  }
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

type Daemon = { up: boolean; hangs: boolean; auto: string; operator: boolean; backend: string; exit: string };
/** everything the provider would have out, and the daemon behind it. */
class World {
  s: WatchState<TsSnap> = tsInit;
  d: Daemon = { up: true, hangs: false, auto: "", operator: true, backend: "Running", exit: "" };
  now = 1_000_000;
  timer = 0; // when it fires, 0: not set
  /** answers to changes that never arrive, though the change may: "after" it happened, "late": it happens later, "never": it doesn't. */
  lost: "" | "after" | "late" | "never" = "";
  late: string[] = [];
  /** requests whose change the daemon made. */
  landed = new Set<string>();
  /** connections that say nothing more, though the daemon answers reads. */
  mute = 0;
  stream = 0; // the process running, by number
  old: number[] = []; // killed ones whose end hasn't been told yet
  sent = 0; // news not yet delivered to it
  read: { ask: number; answer: { down: "" | WatchDown; text: string } | null } | null = null;
  /** of each request, the first read that may confirm it; `from`: the first of this time of listening. */
  proof = new Map<string, number>();
  from = 0;
  wants = new Map<string, { op: string; value: unknown }>();
  write: { request: string; body: string } | null = null;
  reads = 0;
  failures = new Map<string, string>();
  step(e: WatchEvent): void {
    const was = this.s;
    const o = tsStep(was, e);
    this.s = o.state;
    if (e.kind === "request") { this.wants.set(e.request, e); this.proof.set(e.request, was.asks + 1); }
    if (o.write) this.proof.set(o.write.request, Infinity);
    if (e.kind === "wrote" && e.status !== 403) this.proof.set(e.request, was.asks + 1);
    if (!(was.held || was.job) && (this.s.held || this.s.job)) this.from = was.asks + 1;
    if (this.s.done !== was.done) {
      // applied only by a good read that shows it and began after the write.
      assert.ok(e.kind === "reply" && e.down === "", "done by something else than a good read");
      assert.ok(e.ask >= this.proof.get(this.s.done)!, "done by a read begun before the change");
      const snap = tsParse(e.text)!;
      const { op, value } = this.wants.get(this.s.done)!;
      assert.ok(op === "setConnected" ? snap.phase === (value ? "on" : "off") : !snap.auto && snap.exit === value, "done by a read that shows something else");
    }
    if (this.s.live && (!was.live || e.kind === "reply")) assert.ok(e.kind === "reply" && e.ask >= this.from, "live on a reply from an older hold");
    if (o.failed) {
      this.failures.set(o.failed.request, o.failed.reason);
      assert.ok(o.failed.reason !== "driver" || !this.landed.has(o.failed.request), "a change that happened is called failed");
    }
    // S15: nor is it called that, or out of time, once a read shows it.
    const latest = Array.from(this.wants.values()).pop();
    if (e.kind === "reply" && this.s.live && this.s.snap && latest) {
      const snap = this.s.snap;
      const usable = ["on", "off", "connecting"].indexOf(snap.phase) >= 0;
      if (latest.op === "setConnected" ? snap.phase === (latest.value ? "on" : "off") : usable && !snap.auto && snap.exit === latest.value)
        for (const reason of ["driver", "timeout"]) assert.equal(failText("tailscale", latest.op, reason, tsReadback(this.s)), "", `${latest.op} is shown, and said to have failed`);
    }
    if (o.timer > 0) this.timer = this.now + o.timer;
    else if (o.timer === 0) this.timer = 0;
    // one that nobody waits for any more is ended.
    if (this.read && this.read.ask !== this.s.ask) this.read = null;
    if (this.s.ask !== was.ask && this.s.ask) { assert.equal(this.read, null, "one read at a time"); this.read = { ask: this.s.ask, answer: null }; this.reads++; }
    if (o.write) { assert.equal(this.write, null, "one change at a time"); this.write = o.write; }
    if (this.write && this.write.request !== this.s.write) this.write = null;
    if (this.stream !== this.s.stream) { if (this.stream) this.old.push(this.stream); this.stream = this.s.stream; this.sent = this.stream && this.d.up && !this.d.hangs ? 1 : 0; }
  }
  /** the read that's out ends with this. */
  answered(a: { down: "" | WatchDown; text: string }): void {
    const { ask } = this.read!;
    this.read = null;
    this.step({ kind: "reply", ask, at: this.now, ...a });
  }
  /** ipnlocal's adjustEditPrefsLocked, and what follows. */
  apply(request: string, body: string): void {
    this.landed.add(request);
    const p = JSON.parse(body);
    if (p.WantRunningSet) this.change({ backend: p.WantRunning ? "Running" : "Stopped" });
    if (p.ExitNodeIDSet) this.change({ exit: p.AutoExitNodeSet && p.AutoExitNode === "" && this.d.exit === "auto:any" ? "" : p.ExitNodeID, auto: "" });
  }
  peers = [attic, desk, lamp];
  answer(): { down: "" | WatchDown; text: string } {
    if (!this.d.up) return { down: tsDown(7), text: "" };
    if (this.d.hangs) return { down: tsDown(28), text: "" };
    return { down: tsDown(0), text: said({ backend: this.d.backend, exit: this.d.exit, auto: this.d.auto, peers: this.peers }) };
  }
  change(d: Partial<Daemon>): void {
    Object.assign(this.d, d);
    if (this.stream && this.d.up && !this.d.hangs) this.sent++;
  }
  /** one thing that is due happens; false when nothing is. `pick` in 0..1. */
  tick(pick: number): boolean {
    const due: (() => void)[] = [];
    if (this.late.length && this.d.up && !this.d.hangs) due.push(() => this.apply("late", this.late.shift()!));
    if (this.read && !this.read.answer) due.push(() => { this.read!.answer = this.answer(); });
    if (this.read && this.read.answer) due.push(() => { const r = this.read!; this.read = null; this.step({ kind: "reply", ask: r.ask, at: this.now, ...r.answer! }); });
    if (this.write) due.push(() => {
      const w = this.write!;
      this.write = null;
      let status = this.d.up ? 0 : -1;
      if (this.d.up && !this.d.hangs) {
        status = this.d.operator ? 200 : 403;
        if (status === 200 && this.lost !== "") status = 0;
        if (this.d.operator && (this.lost === "" || this.lost === "after")) this.apply(w.request, w.body);
        if (this.d.operator && this.lost === "late") { this.landed.add(w.request); this.late.push(w.body); }
      }
      this.step({ kind: "wrote", request: w.request, status });
    });
    if (this.stream && !this.d.up) due.push(() => { const n = this.stream; this.stream = 0; this.step({ kind: "ended", stream: n }); });
    if (this.stream && this.d.up && !this.d.hangs && this.mute < this.stream && this.sent) due.push(() => { this.sent--; this.step({ kind: "line", stream: this.stream, news: true, at: this.now }); });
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
      if (this.now % 2000 === 0 && !watchCalm(this.s) && this.stream && this.mute < this.stream && this.d.up && !this.d.hangs) this.step({ kind: "line", stream: this.stream, news: false, at: this.now });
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

test("R3: for a tile at rest one read, then only the stream's word; an open card or a request hurries", () => {
  const w = new World();
  const tile = { kind: "hold", on: true, calm: true } as const;
  const card = { kind: "hold", on: true, calm: false } as const;
  w.step(tile);
  w.pass(1000);
  assert.equal(w.shows(), "on");
  const first = [w.reads, w.s.streams];
  w.pass(tsCalmMs * 10);
  // a minute of silence costs a read, to see it's still there, and a new stream, with its first word.
  assert.ok(w.reads - first[0]! <= 20 && w.s.streams - first[1]! <= 10, `${w.reads - first[0]!} reads, ${w.s.streams - first[1]!} streams in ten minutes`);
  w.change({ backend: "Stopped" });
  w.pass(200);
  assert.equal(w.shows(), "off", "what the stream says shows as soon");
  // opened: read at once, another stream, and never "…" meanwhile.
  let { reads } = w;
  const { stream } = w.s;
  w.step(card);
  assert.deepEqual([w.shows(), w.s.stream !== stream, w.reads > reads || w.read !== null], ["off", true, true]);
  w.d.hangs = true;
  w.pass(tsSilenceMs + 3000);
  assert.equal(w.shows(), "silent");
  w.d.hangs = false;
  w.pass(6000);
  w.step(tile);
  w.pass(1000);
  assert.equal(w.shows(), "off");
  // a request too, and then it rests again.
  w.step({ kind: "request", request: "r1", op: "setConnected", value: true });
  assert.equal(watchCalm(w.s), false);
  w.pass(500);
  assert.deepEqual([tsReadback(w.s).done, w.shows()], ["r1", "on"]);
  w.step({ kind: "settled", request: "r1" });
  assert.equal(watchCalm(w.s), true);
  w.pass(1000);
  ({ reads } = w);
  w.pass(50_000);
  assert.equal(w.reads, reads);
  // nobody there: known at once, tried again slowly, but at once by a card.
  w.d.up = false;
  w.pass(1000);
  assert.equal(w.shows(), "gone");
  const { streams } = w.s;
  w.pass(300_000);
  assert.ok(w.s.streams - streams <= 7, `${w.s.streams - streams} tries in five minutes`);
  w.d.up = true;
  w.step(card);
  w.pass(500);
  assert.equal(w.shows(), "on");
  w.step({ kind: "hold", on: false });
  w.pass(100);
  assert.ok(w.resting());
});

test("R3: a card's hold isn't a tile's, whoever else holds", () => {
  assert.deepEqual([[], ["card:controlcenter-a"], ["card:controlcenter-a", "card:controlcenter-b"], ["card:controlcenter-a", "controlcenter-x1"], ["detail"], ["card:launcher-a"]].map(watchTiles), [true, true, true, false, false, false]);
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

test("S5: a connection that hangs, or talks nonsense, while the daemon is fine is replaced", () => {
  for (const bad of ["mute", "nonsense"]) {
    const w = new World();
    w.step({ kind: "hold", on: true });
    w.pass(3000);
    const first = w.stream;
    if (bad === "mute") w.mute = w.stream;
    const nonsense = (ms: number): void => { for (let i = 0; i < ms / 1000; i++) { if (w.stream) w.step({ kind: "line", stream: w.stream, news: null, at: w.now }); w.pass(1000); } };
    w.d.backend = "Stopped"; // told to nobody
    if (bad === "mute") w.pass(tsSilenceMs + 2000);
    else nonsense(3000);
    assert.equal(w.shows(), "off", bad);
    assert.ok(w.s.streams > first, bad);
    // every one of them like that: tried again and again, but not in a hurry.
    w.mute = Infinity;
    const [streams, reads] = [w.s.streams, w.reads];
    if (bad === "mute") w.pass(60_000);
    else nonsense(60_000);
    assert.ok(w.s.streams - streams > 3 && w.s.streams - streams <= 20 && w.reads - reads <= 40, `${bad}: ${w.s.streams - streams} streams, ${w.reads - reads} reads a minute`);
    w.step({ kind: "hold", on: false });
    w.pass(100);
    assert.ok(w.resting(), bad);
  }
});

test("a shell that was too busy to hear its lines doesn't take that for silence", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  w.pass(3000);
  const { stream, reads } = w;
  // both are due at once, and the timer comes first.
  w.now += 6000;
  w.timer = 0;
  w.step({ kind: "timer" });
  w.step({ kind: "line", stream, news: false, at: w.now });
  w.pass(10_000);
  assert.deepEqual([w.stream, w.shows(), w.reads - reads], [stream, "on", 1]);
});

test("S1: a failed read after the change settles nothing; the next good one does", () => {
  const cases = [["setConnected", false, "Running"], ["setConnected", true, "Stopped"], ["setExitNode", "", "Running"]] as const;
  const bad = [{ down: "silent", text: "" }, { down: "refused", text: "" }, { down: "gone", text: "" }, { down: "odd", text: "" }, { down: "", text: "{" }] as const;
  for (const [op, value, backend] of cases) for (const answer of bad) {
    const w = new World();
    Object.assign(w.d, { backend, exit: "nLamp" });
    const book = invokeIn(emptyBook, "tailscale", op, value, ready(tsReadback(w.s)), 0).book;
    const phase = () => (statusOf(observeIn(book, "tailscale", ready(tsReadback(w.s), 2)), "tailscale-1") as { phase: string }).phase;
    w.step({ kind: "request", request: "tailscale-1", op, value });
    while (w.s.job?.step !== "confirm") assert.ok(w.tick(0));
    w.answered(answer);
    assert.deepEqual([tsReadback(w.s).done, phase()], ["", "pending"], `${op} ${value} ${JSON.stringify(answer)}`);
    w.pass(3000);
    assert.equal(phase(), "applied");
  }
});

test("S15: a change whose answer was lost is looked at before it's called failed", () => {
  const start = (lost: World["lost"], op: string, value: unknown) => {
    const w = new World();
    w.lost = lost;
    w.d.exit = "nLamp";
    w.step({ kind: "hold", on: true });
    w.pass(3000);
    w.step({ kind: "request", request: "r1", op, value });
    w.pass(1000);
    return w;
  };
  for (const [op, value] of [["setConnected", false], ["setExitNode", ""]] as const) {
    for (const lost of ["after", "late"] as const) {
      const w = start(lost, op, value);
      assert.deepEqual([tsReadback(w.s).done, w.failures.size], ["r1", 0], `${op} ${lost}`);
    }
    // it never happened: nobody can say, until time is up; then it does after all.
    const w = start("never", op, value);
    assert.deepEqual([tsReadback(w.s).done, w.failures.size, w.s.job?.step], ["", 0, "unsure"]);
    w.step({ kind: "settled", request: "r1" });
    assert.notEqual(failText("tailscale", op, "timeout", tsReadback(w.s)), "");
    w.change(op === "setConnected" ? { backend: "Stopped" } : { exit: "" });
    w.pass(500);
    assert.equal(failText("tailscale", op, "timeout", tsReadback(w.s)), "");
  }
  // it said no: one look decides. it wasn't there to be asked: nothing to look for.
  for (const [status, reads] of [[500, 1], [-1, 0]] as const) for (const was of ["Running", "Stopped"]) {
    const w = new World();
    w.step({ kind: "request", request: "r1", op: "setConnected", value: false });
    while (!w.write) w.tick(0);
    w.write = null;
    w.d.backend = was;
    w.step({ kind: "wrote", request: "r1", status });
    assert.equal(w.failures.get("r1"), reads === 0 ? "driver" : undefined);
    w.pass(500);
    assert.deepEqual([w.failures.get("r1"), tsReadback(w.s).done], was === "Running" || reads === 0 ? ["driver", ""] : [undefined, "r1"], `${status} ${was}`);
  }
  assert.deepEqual([tsWrote(0, "200"), tsWrote(0, "403"), tsWrote(0, "000"), tsWrote(52, "000"), tsWrote(28, "000"), tsWrote(-1, ""), tsWrote(7, "000")], [200, 403, 0, 0, 0, 0, -1]);
});

test("S18: a read that nobody waits for any more is dropped, one asked for by itself isn't", () => {
  for (const [peek, first] of [[false, false], [true, true], [true, false]] as const) {
    const w = new World();
    if (peek && first) w.step({ kind: "peek" });
    w.step({ kind: "hold", on: true });
    if (peek && !first) w.step({ kind: "peek" });
    w.step({ kind: "hold", on: false });
    assert.deepEqual([w.read !== null, w.s.again], [peek, false]);
    w.pass(200);
    assert.equal(tsReadback(w.s).phase, peek ? "on" : "unknown");
    assert.ok(w.resting() && !w.s.live);
    // the next one is another read.
    w.step({ kind: "hold", on: true });
    assert.equal(w.s.ask, 2);
  }
});

test("S19: signed out while an exit node is cleared: it fails, not the machine alone says done", () => {
  for (const [backend, reason] of [["NeedsLogin", "credentials"], ["NeedsMachineAuth", "credentials"], ["NoState", undefined]] as const) {
    const w = new World();
    w.d.exit = "nLamp";
    w.step({ kind: "request", request: "r1", op: "setExitNode", value: "" });
    while (w.s.job?.step !== "confirm") assert.ok(w.tick(0));
    w.change({ backend });
    w.pass(500);
    assert.deepEqual([tsReadback(w.s).done, w.failures.get("r1")], ["", reason], backend);
  }
});

test("S7: a read begun before it was closed doesn't make it live when it's opened again", () => {
  const w = new World();
  w.step({ kind: "hold", on: true });
  w.tick(0); // answered "on", still on its way
  const late = w.read!;
  w.step({ kind: "hold", on: false });
  w.d.backend = "Stopped";
  w.step({ kind: "hold", on: true });
  w.step({ kind: "reply", ask: late.ask, at: w.now, ...late.answer! });
  assert.equal(w.shows(), "…");
  w.pass(500);
  assert.equal(w.shows(), "off");
});

test("S8: a change whose request ran out of time is ended, not left running", () => {
  const w = new World();
  w.step({ kind: "request", request: "r1", op: "setConnected", value: false });
  while (!w.write) w.tick(0);
  assert.equal(w.s.write, "r1");
  w.step({ kind: "settled", request: "r1" });
  assert.equal(w.s.write, "");
  // nor does the next request wait behind it.
  w.step({ kind: "request", request: "r2", op: "setConnected", value: false });
  assert.equal(w.s.write, "");
  while (!w.write) w.tick(0);
  assert.equal(w.s.write, "r2");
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
  let applied = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    let r = seed;
    const random = (): number => { r = (r * 48271) % 2147483647; return r / 2147483647; };
    const w = new World();
    let held = false;
    let asked = 0;
    for (let i = 0; i < 60; i++) {
      const k = Math.floor(random() * 17);
      if (k < 5) w.tick(random());
      else if (k === 5) w.step({ kind: "hold", on: (held = !held), calm: random() < 0.5 });
      else if (k === 4 && held) w.step({ kind: "hold", on: true, calm: random() < 0.5 });
      else if (k === 6) w.change({ backend: ["Running", "Stopped", "NeedsLogin", "Starting"][Math.floor(random() * 4)]! });
      else if (k === 7) w.change({ up: random() < 0.7 });
      else if (k === 8) w.change({ hangs: random() < 0.3 });
      // one request may replace another, whatever that is doing.
      else if (k === 9 && (!w.s.job || random() < 0.2)) {
        const power = random() < 0.5;
        w.step({ kind: "request", request: `r${++asked}`, op: power ? "setConnected" : "setExitNode", value: power ? random() < 0.5 : random() < 0.5 ? "" : x("nLamp") });
      } else if (k === 10 && w.s.job) w.step({ kind: "settled", request: w.s.job.request });
      else if (k === 11) w.step({ kind: "peek" });
      else if (k === 13) w.mute = random() < 0.5 ? w.s.streams : 0;
      else if (k === 14 && w.stream) w.step({ kind: "line", stream: w.stream, news: null, at: w.now });
      else if (k === 16) w.lost = (["", "after", "late", "never"] as const)[Math.floor(random() * 4)]!;
      else if (k === 15) w.change({ auto: "any", exit: random() < 0.5 ? "auto:any" : "nLamp" });
      else w.pass(Math.floor(random() * 50) * 100, random);
    }
    w.mute = 0;
    if (w.s.job) { w.pass(6000, random); if (w.s.job) w.step({ kind: "settled", request: w.s.job.request }); }
    w.pass(held && watchCalm(w.s) ? tsCalmMs * 2 + 8000 : tsSilenceMs + 8000, random);
    applied += w.s.done === "" ? 0 : 1;
    if (held) assert.equal(w.shows(), phaseNow(w.d), `seed ${seed}`);
    w.step({ kind: "hold", on: false });
    w.pass(3000, random);
    assert.ok(w.resting(), `seed ${seed}: something still runs`);
  }
  assert.ok(applied > 500, `only ${applied} runs got a change through`);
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
