import assert from "node:assert/strict";
import { test } from "node:test";
import { night, nightInit, nightKelvin, nightReadback, nightStep, nightTries, type NightDo, type NightEvent, type NightState } from "./night.ts";
import { adoptIn, detailOf, failText, invokeIn, observeIn, rangeCall } from "./registry.ts";
import { emptyBook } from "./vertical.ts";

/** feeds events, and remembers what the provider would have done. */
function drive(from: NightState = nightInit) {
  const seen = { applied: [] as number[], saved: {} as Record<string, unknown>, failed: [] as string[], timer: 0, run: false };
  let state = from;
  const go = (...events: NightEvent[]): NightDo => {
    let last!: NightDo;
    for (const e of events) {
      last = nightStep(state, e);
      state = last.state;
      if (last.apply) seen.applied.push(last.apply);
      if (last.save) Object.assign(seen.saved, last.save);
      if (last.failed) seen.failed.push(last.failed);
      if (last.timer >= 0) seen.timer = last.timer;
      seen.run = last.run;
    }
    return last;
  };
  return { go, seen, get state() { return state; }, get read() { return nightReadback(state); } };
}
const line = (text: string): NightEvent => ({ kind: "line", line: text });
const appears = (id: number, name: string): NightEvent[] => [line(`New output: ${id}`), line(`Output ${id}: name = "${name}"`), line(`Output ${id}: ramp_size = 256`)];
const refuses = (id: number): NightEvent[] => [line(`New output: ${id}`), line(`Output ${id}: gamma_control::Event::Failed`), line(`Output ${id} removed`)];
const reads = (kelvin: number): NightEvent => ({ kind: "read", kelvin });
const enable = (on: boolean, request = "night-1"): NightEvent => ({ kind: "enable", request, on });
const screens = (...names: string[]): NightEvent => ({ kind: "screens", names });
const timer: NightEvent = { kind: "timer" };
const exit: NightEvent = { kind: "exit" };
const restore = (saved: unknown): NightEvent => ({ kind: "restore", saved });
const K = nightKelvin(50);

function turnedOn(saved: unknown = {}) {
  const d = drive();
  d.go(screens("eDP-1"), restore(saved), enable(true), ...appears(4, "eDP-1"), line("T6500"), reads(K));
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
  d.go(...appears(4, "eDP-1"), line(`T${K}`));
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
  d.go(timer);
  assert.equal(d.seen.saved["on"], false);
});

test("a retry waits for the last relay to be gone", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true), ...refuses(4), timer);
  assert.equal(d.seen.run, false);
  d.go(exit, timer);
  assert.equal(d.seen.run, true);
});

test("someone else's relay is never taken for ours", () => {
  const d = drive();
  d.go(screens("eDP-1"), restore({}), enable(true));
  for (let i = 0; i < nightTries; i++) d.go(line(`T${K}`), exit, timer);
  assert.deepEqual(d.seen.failed, ["night-1"]);
  assert.equal(d.read.on, false);
  assert.equal(d.read.note, "Another app is tinting the screen");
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
  d.go(screens("HDMI-A-1"));
  assert.ok(d.seen.timer > 0);
  d.go(...appears(9, "HDMI-A-1"), reads(K));
  assert.equal(d.read.on, true);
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
  on.go(...appears(4, "eDP-1"), reads(nightKelvin(80)));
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
