import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { night, nightCommand, nightFixes, nightFixWindowMs, nightInit, nightKelvin, nightReadback, nightStep, nightTries, type NightCall, type NightDo, type NightEvent, type NightState } from "./night.ts";
import { adoptIn, detailOf, failText, invokeIn, observeIn, rangeCall } from "./registry.ts";
import { emptyBook } from "./vertical.ts";

const ourPid = 700;
/** an event as a test writes it: lines and exits are the current relay's, replies answer the last call. */
type Said = NightEvent | { kind: "line"; line: string; at?: number } | { kind: "exit" } | { kind: "reply"; text: string };

/** feeds events, and remembers what the provider would have done. */
function drive(from: NightState = nightInit) {
  const seen = { applied: [] as number[], saved: {} as Record<string, unknown>, failed: [] as string[], calls: [] as NightCall[], timer: 0, run: false, kills: 0 };
  let state = from;
  const go = (...events: Said[]): NightDo => {
    let last!: NightDo;
    for (const e of events) {
      last = nightStep(state, Object.assign({ at: 0, gen: state.gen, ask: seen.calls.length ? seen.calls[seen.calls.length - 1]!.ask : 0, child: ourPid }, e) as NightEvent);
      state = last.state;
      if (last.call) seen.calls.push(last.call);
      if (last.call && last.call.bus) seen.applied.push(last.call.kelvin);
      if (last.kill) seen.kills += 1;
      if (last.save) Object.assign(seen.saved, last.save);
      if (last.failed) seen.failed.push(last.failed);
      if (last.timer >= 0) seen.timer = last.timer;
      seen.run = last.run;
    }
    return last;
  };
  return { go, seen, get state() { return state; }, get read() { return nightReadback(state); } };
}
const line = (text: string): Said => ({ kind: "line", line: text });
const appears = (id: number, name: string): Said[] => [line(`New output: ${id}`), line(`Output ${id}: name = "${name}"`), line(`Output ${id}: ramp_size = 256`)];
const refuses = (id: number): Said[] => [line(`New output: ${id}`), line(`Output ${id}: gamma_control::Event::Failed`), line(`Output ${id} removed`)];
const reads = (kelvin: number): Said => ({ kind: "reply", text: kelvin ? `q ${kelvin}\n` : "" });
const owned = (pid = ourPid, bus = ":1.9"): Said => ({ kind: "reply", text: `${bus}\nu ${pid}\n` });
const enable = (on: boolean, request = "night-1"): NightEvent => ({ kind: "enable", request, on });
const screens = (...names: string[]): NightEvent => ({ kind: "screens", names });
const timer: NightEvent = { kind: "timer" };
const exit: Said = { kind: "exit" };
const restore = (saved: unknown): NightEvent => ({ kind: "restore", saved });
const K = nightKelvin(50);

function turnedOn(saved: unknown = {}) {
  const d = drive();
  d.go(screens("eDP-1"), restore(saved), enable(true), ...appears(4, "eDP-1"), line("T6500"), owned(), reads(K));
  assert.equal(d.read.on, true);
  return d;
}

test("on takes a ramp on a real screen and the temperature read back", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}));
  assert.equal(d.seen.run, false);
  d.go(enable(true));
  assert.equal(d.seen.run, true);
  // the relay's own word for the temperature is no proof.
  d.go(...appears(4, "eDP-1"), owned(), line(`T${K}`));
  assert.equal(d.read.on, false);
  assert.deepEqual(d.seen.applied, [K]);
  assert.deepEqual(d.seen.saved, {});
  d.go(reads(K));
  assert.equal(d.read.on, true);
  assert.equal(d.seen.timer, 0);
  assert.deepEqual(d.seen.saved, { on: true, warmth: 50 });
});

test("off isn't off until the relay is gone", () => {
  const d = turnedOn();
  d.go(enable(false));
  assert.equal(d.seen.run, false);
  assert.equal(d.read.on, true);
  assert.equal(d.read.busy, true);
  d.go(exit);
  assert.equal(d.read.on, false);
  assert.equal(d.read.busy, false);
  assert.deepEqual(d.seen.saved, { on: false, warmth: 50 });
});

test("every display refusing: retried, then failed, with no relay left and saved off", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true));
  for (let i = 1; i <= nightTries; i++) {
    d.go(...refuses(4));
    assert.equal(d.seen.run, false);
    d.go(exit);
    if (i < nightTries) { assert.deepEqual(d.seen.failed, []); d.go(timer); assert.equal(d.seen.run, true); }
  }
  assert.deepEqual(d.seen.failed, ["night-1"]);
  assert.equal(d.read.on, false);
  assert.equal(d.read.busy, false);
  assert.equal(d.read.note, "The screen refused the tint");
  assert.deepEqual(d.seen.applied, []);
  d.go(timer);
  assert.equal(d.seen.saved["on"], false);
});

test("a retry waits for the last relay to be gone", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true), ...refuses(4));
  assert.equal(d.seen.run, false);
  d.go(exit);
  assert.equal(d.seen.run, false);
  d.go(timer);
  assert.equal(d.seen.run, true);
});

test("someone else's relay is never taken for ours", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true));
  for (let i = 0; i < nightTries; i++) d.go(line(`T${K}`), owned(1234, ":1.3"), exit, timer);
  assert.deepEqual(d.seen.failed, ["night-1"]);
  assert.equal(d.read.on, false);
  assert.equal(d.read.note, "Another app is tinting the screen");
  assert.deepEqual(d.seen.applied, []);
});

test("no gamma in the compositor: unavailable at once, also when the line comes after the exit", () => {
  const bad = line("Error: Your Wayland compositor is not supported because it does not implement the wlr-gamma-control-unstable-v1 protocol");
  for (const order of [[bad, exit], [exit, bad]]) {
    const d = drive();
    d.go(screens("eDP-1"), restore({}), enable(true), ...order);
    assert.deepEqual(d.seen.failed, ["night-1"]);
    assert.deepEqual(night.adopt(d.read), { unavailable: "Not supported here" });
  }
});

test("a relay that dies shows off with a reason; saved off only if we outlive it", () => {
  const d = turnedOn();
  d.go(exit);
  assert.equal(d.read.on, false);
  assert.equal(d.read.note, "Night Shift stopped");
  assert.equal(d.seen.saved["on"], true);
  d.go(timer);
  assert.equal(d.seen.saved["on"], false);
  const rows = night.sections(d.read)[1]!.rows;
  assert.equal(rows[rows.length - 1]!.label, "Night Shift stopped");
});

test("a silent relay runs out of time", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true));
  for (let i = 0; i < nightTries; i++) d.go(timer, exit, timer);
  assert.deepEqual(d.seen.failed, ["night-1"]);
  assert.equal(d.seen.run, false);
});

test("a display connected later is set and read again; one that refuses is named", () => {
  const d = turnedOn();
  d.go(screens("eDP-1", "HDMI-A-1"), ...appears(9, "HDMI-A-1"));
  assert.deepEqual(d.seen.applied, [K, K]);
  d.go(reads(K));
  assert.equal(d.read.on, true);
  assert.deepEqual(d.read.missing, []);
  d.go(screens("eDP-1", "HDMI-A-1", "DP-2"), ...refuses(10));
  assert.equal(d.read.on, true);
  assert.deepEqual(d.read.missing, ["DP-2"]);
});

test("the only display going and coming back keeps the tint", () => {
  const d = turnedOn();
  d.go(line("Output 4: gamma_control::Event::Failed"), line("Output 4 removed"), screens());
  assert.equal(d.read.on, true);
  // nothing shows it, so nothing confirms it: pending, and nothing runs meanwhile.
  assert.equal(d.read.busy, true);
  assert.equal(d.seen.timer, 0);
  d.go(screens("HDMI-A-1"));
  assert.ok(d.seen.timer > 0);
  d.go(...appears(9, "HDMI-A-1"), reads(K));
  assert.equal(d.read.on, true);
  assert.equal(d.read.busy, false);
  assert.equal(d.seen.timer, 0);
  assert.deepEqual(d.seen.applied, [K, K]);
});

test("the only display dropping the tint while it stays: not a stuck on", () => {
  const d = turnedOn();
  d.go(line("Output 4: gamma_control::Event::Failed"), line("Output 4 removed"));
  assert.ok(d.seen.timer > 0);
  d.go(timer);
  assert.equal(d.read.on, false);
  assert.equal(d.seen.run, false);
  assert.equal(d.read.note, "The screen dropped the tint");
});

test("a restart picks up where it was, and only then", () => {
  const on = drive();
  on.go(screens("eDP-1"), restore({ on: true, warmth: 80 }));
  assert.equal(on.seen.run, true);
  assert.equal(on.read.on, false);
  on.go(...appears(4, "eDP-1"), owned(), reads(nightKelvin(80)));
  assert.equal(on.read.on, true);
  const off = drive();
  off.go(screens("eDP-1"), restore({ on: false, warmth: 80 }));
  assert.equal(off.seen.run, false);
  assert.equal(off.read.warmth, 80);
  const dark = drive();
  dark.go(screens(), restore({ on: true, warmth: "x" }));
  assert.equal(dark.seen.run, false);
  dark.go(screens("eDP-1"));
  assert.equal(dark.seen.run, true);
  assert.equal(dark.read.warmth, 50);
});

test("off while a restart is still turning it on cancels that", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({ on: true }));
  const avail = adoptIn("night", d.read, 1);
  const begun = invokeIn(emptyBook, "night", "setEnabled", false, avail, 0);
  assert.ok(begun.dispatch);
  d.go(enable(false), exit);
  assert.equal(d.read.busy, false);
  assert.equal(d.seen.saved["on"], false);
});

test("warmth: saved while off without a process; while on, only once read back", () => {
  const off = drive();
  off.go(screens("eDP-1"), restore({}), { kind: "warm", request: "night-1", percent: 80 });
  assert.equal(off.seen.run, false);
  assert.deepEqual(off.seen.applied, []);
  assert.deepEqual(off.seen.saved, { warmth: 80 });
  const on = turnedOn();
  on.go({ kind: "warm", request: "night-2", percent: 80 });
  assert.equal(on.seen.applied[1], nightKelvin(80));
  assert.equal(on.read.warmth, 50);
  on.go(line(`T${nightKelvin(80)}`), reads(nightKelvin(80)));
  assert.equal(on.read.warmth, 80);
  assert.equal(on.seen.saved["warmth"], 80);
  assert.equal(on.seen.applied.length, 2);
  // one that never reads back takes the whole thing down, keeping the last good warmth.
  on.go({ kind: "warm", request: "night-3", percent: 20 }, reads(0), timer);
  assert.deepEqual(on.seen.failed, ["night-3"]);
  assert.equal(on.read.warmth, 80);
});

test("another program writing to our relay is put right", () => {
  const d = turnedOn();
  d.go(line("T3000"));
  assert.deepEqual(d.seen.applied, [K, K]);
});

/** a request made now, and what became of it after each of `then`. */
function asked(d: ReturnType<typeof drive>, op: "setEnabled" | "setWarmth", input: unknown, ...then: Said[]): string[] {
  const begun = invokeIn(emptyBook, "night", op, input, adoptIn("night", d.read, 1), 0);
  assert.ok("accepted" in begun.start);
  const id = begun.start.accepted;
  let book = begun.book;
  const phases = [book.requests[0]!.phase as string];
  const events: Said[] = begun.dispatch ? [op === "setEnabled" ? enable(input as boolean, id) : { kind: "warm", request: id, percent: input as number }] : [];
  let generation = 2;
  for (const e of [...events, ...then]) {
    d.go(e);
    if (d.seen.failed.includes(id)) return [...phases, "failed"];
    book = observeIn(book, "night", adoptIn("night", d.read, generation++));
    phases.push(book.requests[0]!.phase);
  }
  return phases;
}

test("a confirmed tint that has to be confirmed again is pending, and so is a request for it", () => {
  const lost: Said[] = [line("Output 4: gamma_control::Event::Failed"), line("Output 4 removed")];
  const wrong: Said[] = [line("T6500"), reads(6500)];
  for (const doubt of [lost, wrong]) {
    const d = turnedOn();
    d.go(...doubt);
    assert.equal(d.read.busy, true);
    assert.equal(night.face(d.read).summary, "Turning on");
    assert.deepEqual(asked(d, "setEnabled", true, timer), ["pending", "pending", "failed"]);
    assert.equal(d.read.on, false);
    const same = turnedOn();
    same.go(...doubt);
    assert.deepEqual(asked(same, "setWarmth", 50, timer), ["pending", "pending", "failed"]);
    // the ramp back is not enough; the temperature read is.
    const back = turnedOn();
    back.go(...doubt);
    assert.deepEqual(asked(back, "setEnabled", true, line('Output 4: name = "eDP-1"'), line("Output 4: ramp_size = 256"), reads(K)), ["pending", "pending", "pending", "pending", "applied"]);
    assert.equal(back.read.busy, false);
    assert.equal(back.seen.timer, 0);
  }
});

test("a warmth asked for with every display gone waits for one to show it", () => {
  const d = turnedOn();
  d.go(line("Output 4 removed"), screens());
  assert.deepEqual(asked(d, "setWarmth", 80, reads(6500), screens("eDP-1"), ...appears(9, "eDP-1"), reads(nightKelvin(80))),
    ["pending", "pending", "pending", "pending", "pending", "pending", "pending", "applied"]);
});

test("another program that keeps writing: put right a few times, then off with the reason and no timer", () => {
  const d = turnedOn();
  const before = d.seen.applied.length;
  for (let at = 100; at <= 100000 && d.seen.run; at += 100) d.go({ kind: "line", line: "T3000", at }, { kind: "line", line: `T${K}`, at }, reads(K));
  assert.equal(d.seen.applied.length - before, nightFixes);
  assert.equal(d.read.note, "Another app is changing the screen colour");
  assert.equal(night.face(d.read).summary, "Another app is changing the screen colour");
  d.go(exit, timer);
  assert.equal(d.read.on, false);
  assert.equal(d.read.busy, false);
  assert.equal(d.state.wait, "");
  assert.equal(d.seen.saved["on"], false);
  // one now and then is only put right, and turning it on again starts a new count.
  const calm = turnedOn();
  for (let i = 1; i <= 50; i++) calm.go({ kind: "line", line: "T3000", at: i * nightFixWindowMs / nightFixes }, reads(K));
  assert.equal(calm.read.on, true);
  assert.equal(calm.read.busy, false);
  d.go(enable(true), ...appears(4, "eDP-1"), owned(), { kind: "line", line: "T3000", at: 100100 }, reads(K));
  assert.equal(d.read.on, true);
});

test("a relay never confirmed that won't even be killed: the tile says so, not turning off", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true), enable(false, "night-2"), timer, timer);
  assert.deepEqual(d.seen.failed, ["night-2"]);
  assert.equal(d.read.on, false);
  assert.equal(night.face(d.read).summary, "Night Shift won't stop");
  // off isn't taken as done: asking again tries again.
  assert.deepEqual(asked(d, "setEnabled", false, exit), ["pending", "pending", "applied"]);
  assert.equal(d.seen.kills, 2);
});

test("ops, slider and wording", () => {
  assert.equal(night.ops.setEnabled.parse("true"), undefined);
  assert.equal(night.ops.setWarmth.parse(9), undefined);
  assert.equal(night.ops.setWarmth.parse(33.4), 33);
  assert.equal(nightKelvin(100), 2700);
  const d = turnedOn();
  const avail = adoptIn("night", d.read, 5);
  assert.deepEqual(rangeCall("night", "warmth", avail, 1), { op: "setWarmth", input: 100 });
  const card = detailOf(emptyBook, "night", avail, null, "");
  assert.equal(card.toggle?.on, true);
  assert.deepEqual(card.sections.map((s) => s.title), ["Warmth"]);
  const begun = invokeIn(emptyBook, "night", "setEnabled", false, avail, 0);
  d.go(enable(false));
  assert.equal(observeIn(begun.book, "night", adoptIn("night", d.read, 6)).requests[0]!.phase, "pending");
  d.go(exit);
  assert.equal(observeIn(begun.book, "night", adoptIn("night", d.read, 7)).requests[0]!.phase, "applied");
  assert.equal(failText("night", "setEnabled", "driver", Object.assign({}, d.read, { note: "Night Shift stopped" })), "Night Shift stopped");
});

test("the commands, run by a real sh against a busctl that answers like systemd's", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const bin = join(dir, "busctl");
  writeFileSync(bin, `#!/bin/sh
case "$*" in
  *"GetNameOwner s rs.wl-gammarelay") [ -n "$OWNER" ] && echo "s \\"$OWNER\\"" || exit 1;;
  *"GetConnectionUnixProcessID s :1.9") echo "u 700";;
  *"set-property :1.9 / rs.wl.gammarelay Temperature q 4600") ;;
  *"get-property :1.9 / rs.wl.gammarelay Temperature") echo "q 4600";;
  *) echo "unexpected: $*" >&2; exit 1;;
esac
`);
  chmodSync(bin, 0o755);
  const run = (call: NightCall, owner: string): string => {
    const [cmd, ...args] = nightCommand(call);
    try { return execFileSync(cmd!, args, { env: { PATH: `${dir}:${process.env["PATH"]}`, OWNER: owner }, encoding: "utf8" }); } catch { return ""; }
  };
  const d = drive();
  d.go(screens("eDP-1"), restore({ on: true }), ...appears(4, "eDP-1"));
  d.go({ kind: "reply", text: run(d.seen.calls[0]!, ":1.9") });
  assert.equal(d.state.bus, ":1.9");
  d.go({ kind: "reply", text: run(d.seen.calls[1]!, ":1.9") });
  assert.equal(d.read.on, true);
  assert.equal(run({ ask: 1, bus: "", kelvin: 0 }, ""), "");
});

// ---- the order things arrive in.

test("nothing is written before the bus says the relay is ours, and then only to its own name", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({ on: true, warmth: 90 }), ...appears(4, "eDP-1"), line("T6500"), { kind: "warm", request: "", percent: 80 });
  assert.deepEqual(d.seen.calls, [{ ask: 1, bus: "", kelvin: 0 }]);
  d.go(owned());
  assert.deepEqual(d.seen.calls[1], { ask: 2, bus: ":1.9", kelvin: nightKelvin(80) });
  // no owner at all: a failed attempt, not a guess.
  const none = drive();
  none.go(screens("eDP-1"), restore({ on: true }), ...appears(4, "eDP-1"), { kind: "reply", text: "" });
  assert.equal(none.seen.run, false);
  assert.deepEqual(none.seen.applied, []);
});

test("answers, lines and exits of an earlier relay change nothing", () => {
  const d = turnedOn();
  const ask = d.seen.calls[d.seen.calls.length - 1]!.ask;
  d.go({ kind: "warm", request: "night-2", percent: 80 }, enable(false), { kind: "reply", ask: ask + 1, text: `q ${nightKelvin(80)}`, child: ourPid });
  assert.equal(d.state.ask, 0);
  assert.equal(d.state.phase, "stopping");
  d.go(exit, enable(true));
  assert.equal(d.state.gen, 2);
  const before = d.state;
  d.go({ kind: "line", gen: 1, line: "Output 4: ramp_size = 256" }, { kind: "exit", gen: 1 },
    { kind: "reply", ask, text: ":1.9\nu 700", child: ourPid });
  assert.deepEqual(d.state, before);
});

test("a temperature that changes while turning on: the answer from before it doesn't count", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({ on: true }), ...appears(4, "eDP-1"), owned());
  const ask = d.seen.calls[d.seen.calls.length - 1]!.ask;
  d.go(line(`T${K}`), line("T6500"), { kind: "reply", ask, text: `q ${K}`, child: ourPid });
  assert.equal(d.read.on, false);
  assert.deepEqual(d.seen.applied, [K, K]);
  d.go(reads(K));
  assert.equal(d.read.on, true);
});

test("turning off one that was never confirmed never reads on", () => {
  for (const upTo of [0, 1, 3, 4, 5]) {
    const d = drive();
    d.go(screens("eDP-1"), restore({ on: true }), ...[...appears(4, "eDP-1"), owned(), line(`T${K}`)].slice(0, upTo), enable(false));
    assert.equal(d.read.on, false);
    assert.equal(d.read.busy, true);
    assert.equal(night.face(d.read).summary, "Turning off");
    d.go(exit);
    assert.equal(d.read.busy, false);
    assert.equal(d.seen.timer, 0);
  }
});

test("a relay that won't end is killed once, then named, with no timer left", () => {
  const d = turnedOn();
  d.go(enable(false, "night-2"));
  assert.equal(d.seen.kills, 0);
  d.go(timer);
  assert.equal(d.seen.kills, 1);
  d.go(timer);
  assert.deepEqual(d.seen.failed, ["night-2"]);
  assert.equal(d.read.note, "Night Shift won't stop");
  // its tint is still up.
  assert.equal(d.read.on, true);
  assert.equal(d.state.wait, "");
  // another press tries once more, and the exit is believed whenever it comes.
  d.go(enable(false, "night-3"));
  assert.equal(d.seen.kills, 2);
  d.go(exit);
  assert.equal(d.read.on, false);
  assert.equal(d.read.busy, false);
  assert.equal(d.seen.timer, 0);
});

test("a retry whose last relay hangs doesn't wait for it forever", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true), ...refuses(4), timer, timer);
  assert.equal(d.seen.kills, 1);
  assert.equal(d.state.wait, "");
  assert.deepEqual(d.seen.failed, ["night-1"]);
});

test("a relay that can't be started: tried, then failed", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true));
  for (let i = 0; i < nightTries; i++) d.go(exit, timer);
  assert.deepEqual(d.seen.failed, ["night-1"]);
  assert.equal(d.read.note, "Night Shift couldn't start");
  assert.equal(d.seen.saved["on"], false);
  assert.equal(d.state.wait, "");
});

/**
 * NightProvider.qml, the bus, relays and displays, with everything that is
 * async a queue, taken in random order. relays do what 1.0.1's source does.
 */
function world(seed: number) {
  let x = seed * 2654435761 >>> 0 || 1;
  const rnd = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  type Out = { id: number; name: string; kelvin: number };
  type Relay = { pid: number; bus: string; gen: number; serves: boolean; follows: Relay | null; outs: Out[]; said: string; lines: string[]; ours: boolean; deaf: boolean; dying: boolean; dead: boolean };
  let ids = 1;
  let state = nightInit;
  let child: Relay | null = null;
  let foreign: Relay | null = null;
  let owner: Relay | null = null;
  let unborn = false;
  let gammaHeld = false;
  let timer = false;
  let saved: Record<string, unknown> = {};
  let next: NightCall | null = null;
  let call: { ask: number; bus: string; kelvin: number; at: number; text: string } | null = null;
  let plugged: { id: number; name: string }[] = [{ id: ids++, name: "eDP-1" }];
  let shownScreens = true;
  let requests = 0;
  const old: Relay[] = [];
  const stat = { on: 0, writes: 0, kills: 0, foreignSeen: 0, fought: 0 };
  /** a program that sets its own temperature whenever ours is back. */
  const fights = seed % 4 === 0;
  let now = 0;
  let due = 0;
  /** when each write was, and what else than another program can be behind one. */
  let writes: number[] = [];
  let causes: number[] = [];
  let starts: number[] = [];
  /** the last temperature answered, until something says it's no longer so. */
  let lastRead = 0;
  /** ramps the shell was told of. */
  let told: Record<string, { name: string; ramp: boolean }> = {};
  const heard = (l: string): void => {
    const m = /^(?:New output: |Output )(\d+)(.*)$/.exec(l);
    if (m) {
      const o = told[m[1]!] ??= { name: "", ramp: false };
      const name = /name = "(.*)"/.exec(m[2]!);
      if (name) o.name = name[1]!;
      if (/ramp_size/.test(m[2]!)) { o.ramp = true; causes.push(now); }
      if (/Failed|removed/.test(m[2]!)) delete told[m[1]!];
      if (!Object.values(told).some((x) => x.ramp)) lastRead = 0;
    } else if (l !== `T${nightKelvin(state.want)}`) lastRead = 0;
  };
  const wrote = (): void => {
    const recent = (t: number): boolean => now - t < nightFixWindowMs;
    writes = [...writes.filter(recent), now];
    causes = causes.filter(recent);
    starts = starts.filter(recent);
    // a start writes once and has its own count; one write can be decided on just before the window.
    const most = nightFixes + (nightFixes + 1) * starts.length + causes.length + 1;
    assert.ok(writes.length <= most, `${writes.length} writes in a window, not ${most}`);
  };

  const say = (r: Relay, k: number): void => { if (r.said !== `T${k}`) { r.said = `T${k}`; r.lines.push(r.said); } };
  const temp = (r: Relay): number => (r.outs.length === 0 ? 6500 : Math.round(r.outs.reduce((n, o) => n + o.kelvin, 0) / r.outs.length));
  const set = (r: Relay, k: number): void => {
    if (r.outs.length > 0 && r.outs.every((o) => o.kelvin === k)) return;
    for (const o of r.outs) o.kelvin = k;
    for (const w of [child, foreign]) if (w && (w === r || w.follows === r)) say(w, k);
  };
  const joins = (r: Relay, p: { id: number; name: string }): void => {
    r.lines.push(`New output: ${p.id}`, `Output ${p.id}: name = "${p.name}"`);
    if (gammaHeld && r.ours) { r.lines.push(`Output ${p.id}: gamma_control::Event::Failed`, `Output ${p.id} removed`); return; }
    const kelvin = temp(r);
    r.outs.push({ id: p.id, name: p.name, kelvin });
    r.lines.push(`Output ${p.id}: ramp_size = 256`);
  };
  const relay = (ours: boolean, gen: number): Relay => {
    const pid = 100 + ids++;
    const r: Relay = { pid, bus: `:1.${pid}`, gen, serves: owner === null, follows: owner, outs: [], said: "", lines: [], ours, deaf: rnd(5) === 0, dying: false, dead: false };
    if (r.serves) { owner = r; for (const p of plugged) joins(r, p); if (rnd(2)) say(r, 6500); else { r.said = "T6500"; r.lines.unshift(`New output: ${plugged.length ? plugged[0]!.id : 0}`, "T6500"); } }
    else say(r, temp(owner!));
    return r;
  };
  const dies = (r: Relay): void => { r.dead = true; r.outs = []; if (owner === r) owner = null; };

  const step = (e: NightEvent): void => {
    const was = nightReadback(state).on;
    if (e.kind === "line") heard(e.line);
    if (e.kind === "warm") causes.push(now);
    const d = nightStep(state, e);
    if (d.state.gen !== state.gen) { starts.push(now); told = {}; lastRead = 0; }
    if (d.state.note !== state.note && d.state.note.startsWith("Another app is changing")) stat.fought++;
    state = d.state;
    if (d.timer > 0) due = now + d.timer;
    if (d.timer > 0) timer = true; else if (d.timer === 0) timer = false;
    if (d.save) saved = Object.assign({}, saved, d.save);
    if (d.run && !child && !unborn) { if (rnd(12) === 0) unborn = true; else child = relay(true, state.gen); }
    if (!d.run && child) child.dying = true;
    if (d.kill && child) { stat.kills++; child.deaf = false; }
    if (d.call) { next = d.call; if (!call) launch(); }
    const r = nightReadback(state);
    const on = r.on;
    if (on && !r.busy) {
      assert.equal(lastRead, nightKelvin(r.warmth), "on and settled without a matching read");
      assert.ok(Object.values(told).some((o) => o.ramp && state.screens.includes(o.name)), "on and settled without a ramp");
    } else assert.notEqual(night.ops.setEnabled.settle(true, r, { id: "" }), "applied");
    if (on && !was) {
      stat.on++;
      assert.ok(child && child.serves, "on without a relay of our own");
      assert.equal(proven, state.gen, "on without a reading");
    }
    assert.equal(timer, state.wait !== "" && state.wait !== "screen");
  };
  let proven = 0;
  const launch = (): void => {
    const c = next;
    next = null;
    if (!c || c.ask !== state.ask) return;
    assert.ok(state.phase === "starting" || state.phase === "confirmed", "a call for a relay on its way out");
    if (c.bus !== "") assert.equal(c.bus, child && child.bus, "a write to a name that isn't our relay's");
    call = { ask: c.ask, bus: c.bus, kelvin: c.kelvin, at: 0, text: "" };
  };
  /** the bus does one thing at a time; what's asked and what's answered are apart. */
  const callGoesOn = (): void => {
    const c = call!;
    const to = [child, foreign, owner, ...old].find((r) => r && !r.dead && r.bus === c.bus);
    if (c.at++ === 0) {
      if (c.bus === "") { if (owner) c.text = `${owner.bus}\nu ${owner.pid}\n`; }
      else if (to) { assert.ok(to.ours, "a write to a relay we didn't start"); stat.writes++; wrote(); set(to, c.kelvin); }
    } else if (c.at === 2) {
      if (c.bus !== "" && to) c.text = `q ${temp(to)}\n`;
    } else {
      call = null;
      if (c.bus !== "" && c.ask === state.ask && c.text === `q ${nightKelvin(state.want)}\n`) proven = state.gen;
      if (c.bus !== "" && c.ask === state.ask) lastRead = Number(/^q (\d+)/.exec(c.text)?.[1] ?? 0);
      step({ kind: "reply", ask: c.ask, text: c.text, child: child ? child.pid : 0 });
      if (!call) launch();
    }
  };
  const screensNow = (): void => { shownScreens = true; step({ kind: "screens", names: plugged.map((p) => p.name) }); };
  const boot = (): void => {
    screensNow();
    step({ kind: "restore", saved });
  };

  /** things already on their way. */
  const pending = (): (() => void)[] => {
    const todo: (() => void)[] = [];
    if (child && child.lines.length) { const c = child; todo.push(() => step({ kind: "line", gen: c.gen, line: c.lines.shift()!, at: now })); }
    if (child && child.dying && !child.deaf) todo.push(() => { const c = child!; dies(c); child = null; step({ kind: "exit", gen: c.gen }); });
    if (unborn) todo.push(() => { unborn = false; step({ kind: "exit", gen: state.gen }); });
    if (call) todo.push(callGoesOn);
    if (!shownScreens) todo.push(screensNow);
    if (fights && child && owner === child && temp(child) === nightKelvin(state.want)) todo.push(() => { if (owner) set(owner, 3000 + rnd(2) * 3500); });
    if (old.length) todo.push(() => dies(old.shift()!));
    return todo;
  };
  const fire = (): void => { now = Math.max(now, due); timer = false; step({ kind: "timer" }); };
  const turnOn = (): void => step({ kind: "enable", request: `r${++requests}`, on: true });
  const all: (() => void)[] = [
    () => step({ kind: "enable", request: `r${++requests}`, on: true }),
    () => step({ kind: "enable", request: `r${++requests}`, on: false }),
    () => step({ kind: "warm", request: `r${++requests}`, percent: 10 + rnd(91) }),
    // another program, writing to whoever has the name.
    () => { if (owner) set(owner, 1000 + rnd(9000)); },
    () => { if (!foreign) { foreign = relay(false, 0); stat.foreignSeen++; if (!foreign.serves) foreign = null; } else { dies(foreign); foreign = null; } },
    () => { gammaHeld = !gammaHeld; },
    () => { const p = { id: ids++, name: `DP-${ids}` }; plugged = [...plugged, p]; if (child && child.serves) joins(child, p); shownScreens = false; },
    () => {
      const p = plugged[0];
      if (!p) return;
      plugged = plugged.slice(1); shownScreens = false;
      if (child && child.outs.some((o) => o.id === p.id)) { child.outs = child.outs.filter((o) => o.id !== p.id); child.lines.push(`Output ${p.id} removed`); }
    },
    () => { if (child && !child.dying && rnd(3) === 0) { child.dying = true; child.deaf = false; } },
    // a reload kills the old shell's relay, which may take a moment.
    () => { if (child) old.push(child); child = null; unborn = false; timer = false; call = null; next = null; state = nightInit; proven = 0; boot(); },
  ];
  // a few kinds of trouble per seed: with all of them at once it hardly ever gets to on.
  const outside = [turnOn, all[rnd(all.length)]!, all[rnd(all.length)]!, all[rnd(all.length)]!];
  boot();
  return {
    stat,
    run(steps: number): void {
      for (let i = 0; i < steps; i++) {
        now += rnd(200);
        const todo = pending();
        if (todo.length && rnd(4)) todo[rnd(todo.length)]!();
        else if (timer && rnd(4) === 0) fire();
        else outside[rnd(outside.length)]!();
      }
      // left alone, it comes to rest, and what it says is so.
      for (let i = 0; ; i++) {
        assert.ok(i < 400, "never comes to rest");
        now += rnd(200);
        const todo = pending();
        if (todo.length) todo[rnd(todo.length)]!();
        else if (timer) fire();
        else break;
      }
      const r = nightReadback(state);
      assert.equal(state.wait === "" || state.wait === "screen", true);
      assert.equal(call, null);
      assert.equal(child !== null, r.on);
      if (r.on) {
        assert.equal(r.busy, plugged.length === 0);
        const c = child! as Relay;
        assert.ok(c.serves);
        if (!r.busy) for (const o of c.outs) assert.equal(o.kelvin, nightKelvin(r.warmth), "a display with another tint than the tile says");
        if (plugged.length) assert.ok(c.outs.length > 0);
        assert.deepEqual(saved, { on: true, warmth: r.warmth });
        assert.ok(!fights || plugged.length === 0, "still fighting");
      } else if (!r.busy) assert.notEqual(saved["on"], true);
    },
  };
}

test("in any order: writes only to our relay and only so many, never on and settled without a matching read, and at rest no timer and the truth", () => {
  const sum = { on: 0, writes: 0, kills: 0, foreignSeen: 0, fought: 0 };
  for (let seed = 1; seed <= 4000; seed++) {
    const w = world(seed);
    try { w.run(20 + (seed % 150)); } catch (e) { throw new Error(`seed ${seed}: ${(e as Error).message}`, { cause: e }); }
    for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += w.stat[k];
  }
  // it did get to the interesting places.
  for (const k of Object.keys(sum) as (keyof typeof sum)[]) assert.ok(sum[k] > 500, `${k}: ${sum[k]}`);
});
