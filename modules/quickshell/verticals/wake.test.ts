import assert from "node:assert/strict";
import { test } from "node:test";
import {
  wakeAsking,
  wakeCovered,
  wakeInit,
  wakeMaxTimeouts,
  wakePrompt,
  wakeStep,
  type WakeContext,
  type WakeCtl,
  type WakeEffect,
  type WakeEvent,
} from "./wake.ts";

const plain: WakeContext = { external: false, critical: false };
const line = (text: string): WakeEvent => ({ kind: "line", line: text });

function run(events: readonly WakeEvent[], context = plain, from: WakeCtl = wakeInit()): { ctl: WakeCtl; effects: WakeEffect[]; last: readonly WakeEffect[] } {
  let ctl = from;
  let last: readonly WakeEffect[] = [];
  const effects: WakeEffect[] = [];
  for (const event of events) {
    const out = wakeStep(ctl, event, context);
    ctl = out.ctl;
    last = out.effects;
    effects.push(...last);
  }
  return { ctl, effects, last };
}
const gated = (cause = "key") => run([line("ready"), line("sleep"), { kind: "shown" }, line(`woke ${cause} 0`)]).ctl;
const sends = (effects: readonly WakeEffect[], text: string) => effects.filter((e) => e.kind === "send" && e.text === text).length;

test("the suspend goes on once the black is on screen", () => {
  const before = run([line("ready"), line("sleep")]);
  assert.equal(wakeCovered(before.ctl), true);
  assert.equal(sends(before.effects, "covered"), 0);
  assert.equal(sends(run([{ kind: "shown" }], plain, before.ctl).effects, "covered"), 1);
});

test("the power button, a charger and an unknown cause wake at once", () => {
  for (const cause of ["power", "other", "", "nonsense"]) {
    const { ctl, last } = run([line("ready"), line("sleep"), line(`woke ${cause} 0`)]);
    assert.equal(ctl.mode, "awake", cause);
    assert.equal(sends(last, "release"), 1);
  }
});

test("three presses of one button wake; another button starts over with itself", () => {
  const two = run([line("press 115"), line("press 115")], plain, gated()).ctl;
  assert.equal(wakePrompt(two), "Press volume up one more time");
  const other = run([line("press 114")], plain, two).ctl;
  assert.deepEqual([other.count, wakePrompt(other)], [1, "Press volume down two more times"]);
  assert.equal(run([line("press 114"), line("press 114")], plain, other).ctl.mode, "awake");
});

test("a press before the resume is told doesn't count", () => {
  const { ctl } = run([line("sleep"), line("press 115"), line("woke key 0"), line("press 115"), line("press 115")]);
  assert.deepEqual([ctl.mode, ctl.count], ["gated", 2]);
});

test("taps count only when a touch woke it", () => {
  const taps = [line("press touch"), line("press touch"), line("press touch")];
  assert.equal(run(taps, plain, gated("key")).ctl.count, 0);
  assert.equal(run(taps, plain, gated("touch")).ctl.mode, "awake");
  assert.equal(wakePrompt(gated("touch")), "Tap here three times");
});

test("the power button wakes a gate that is asking", () => {
  assert.equal(run([line("press 115"), line("power")], plain, gated()).ctl.mode, "awake");
});

test("no gate on external power with an external display, or over a critical notification", () => {
  const woke = (ac: string, context: WakeContext) => run([line("sleep"), line(`woke key ${ac}`)], context).ctl.mode;
  assert.equal(woke("1", { external: true, critical: false }), "awake");
  assert.equal(woke("0", { external: true, critical: false }), "gated");
  assert.equal(woke("1", plain), "gated");
  assert.equal(woke("0", { external: false, critical: true }), "awake");
  assert.equal(run([{ kind: "context" }], { external: false, critical: true }, gated()).ctl.mode, "awake");
});

test("a gate that runs out sleeps again, the third in a row wakes", () => {
  let ctl = gated();
  for (let i = 1; i < wakeMaxTimeouts; i++) {
    const out = run([{ kind: "timer" }], plain, ctl);
    assert.equal(out.last.filter((e) => e.kind === "suspend").length, 1);
    assert.equal(wakeCovered(out.ctl), true);
    ctl = run([line("sleep"), line("woke key 0")], plain, out.ctl).ctl;
    assert.equal(ctl.mode, "gated");
  }
  const out = run([{ kind: "timer" }], plain, ctl);
  assert.equal(out.ctl.mode, "awake");
  assert.equal(out.effects.some((e) => e.kind === "suspend"), false);
});

test("a suspend that is refused, or never starts, wakes", () => {
  const out = run([{ kind: "timer" }], plain, gated()).ctl;
  assert.equal(run([{ kind: "suspendFailed" }], plain, out).ctl.mode, "awake");
  assert.equal(run([{ kind: "timer" }], plain, out).ctl.mode, "awake");
});

test("a dead helper uncovers from anywhere, and is not restarted forever", () => {
  for (const from of [run([line("sleep")]).ctl, gated()]) assert.equal(run([{ kind: "helperExited" }], plain, from).ctl.mode, "awake");
  let ctl = wakeInit();
  let restarts = 0;
  for (let i = 0; i < 50; i++) {
    const out = wakeStep(ctl, { kind: "helperExited" }, plain);
    restarts += out.effects.filter((e) => e.kind === "restart").length;
    ctl = out.ctl;
  }
  assert.equal(restarts, 4);
});

test("dark: a touch asks, taps light it, running out goes dark again, a key lights it", () => {
  const dark = run([line("ready"), { kind: "dark" }]);
  assert.equal(wakeCovered(dark.ctl), false);
  assert.deepEqual(dark.last, [{ kind: "send", text: "dark" }, { kind: "monitors", on: false }]);
  const asked = run([line("press touch"), line("touched")], plain, dark.ctl);
  assert.deepEqual([asked.ctl.mode, asked.ctl.count], ["darkGated", 0]);
  assert.deepEqual(run([{ kind: "shown" }], plain, asked.ctl).last, [{ kind: "monitors", on: true }]);
  assert.equal(run([line("press touch"), line("press touch"), line("press touch")], plain, asked.ctl).ctl.mode, "awake");
  const again = run([{ kind: "timer" }], plain, asked.ctl);
  assert.equal(again.ctl.mode, "dark");
  assert.equal(again.last.some((e) => e.kind === "monitors" && !e.on), true);
  assert.equal(run([line("lit")], plain, dark.ctl).ctl.mode, "awake");
});

test("without a helper the screens still go off, with nothing to ask", () => {
  const { ctl, last } = run([{ kind: "dark" }]);
  assert.equal(ctl.mode, "awake");
  assert.deepEqual(last, [{ kind: "monitors", on: false }]);
});

// --- any order of events, from a seed printed on failure.

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const anything: readonly WakeEvent[] = [
  ...["ready", "sleep", "woke key 0", "woke key 1", "woke touch 0", "woke power 0", "woke other 1", "power", "press 115", "press 114", "press touch", "touched", "lit", "", "junk"].map(line),
  ...(["shown", "timer", "suspendFailed", "helperExited", "dark", "context"] as const).map((kind) => ({ kind })),
];

test("random orders: a covered screen always has a timer running, and the power button always uncovers", () => {
  for (let seed = 0; seed < 3000; seed++) {
    const next = random(seed);
    let ctl = wakeInit();
    let armed = false;
    for (let i = 0; i < 80; i++) {
      const event = anything[Math.floor(next() * anything.length)]!;
      const context = { external: next() < 0.2, critical: next() < 0.1 };
      if (event.kind === "timer") {
        if (!armed) continue;
        armed = false;
      }
      const before = ctl;
      const out = wakeStep(ctl, event, context);
      ctl = out.ctl;
      for (const e of out.effects) armed = e.kind === "timer" ? true : e.kind === "cancel" ? false : armed;
      const where = `seed ${seed} step ${i} ${JSON.stringify(event)}`;
      if (wakeCovered(ctl)) assert.equal(armed, true, `stuck: ${where}`);
      if (before.mode === "sleeping" && event.kind === "line" && event.line === "woke power 0") assert.equal(ctl.mode, "awake", where);
      if (wakeCovered(before)) assert.equal(wakeStep(before, line("power"), context).ctl.mode, "awake", where);
      // whatever was grabbed is let go of, or its holder is gone.
      if (before.mode !== "awake" && ctl.mode === "awake" && event.kind !== "helperExited") assert.equal(sends(out.effects, "release"), 1, where);
      if (out.effects.some((e) => e.kind === "suspend")) assert.equal(wakeAsking(before) && event.kind === "timer", true, where);
    }
    // left alone, it always ends uncovered.
    for (let i = 0; i < 20 && wakeCovered(ctl); i++) ctl = wakeStep(ctl, { kind: "timer" }, plain).ctl;
    assert.equal(wakeCovered(ctl), false, `seed ${seed} never ended`);
  }
});

test("random wakes nobody answers: never more than two suspends of its own in a row", () => {
  for (let seed = 0; seed < 2000; seed++) {
    const next = random(seed);
    let ctl = run([line("ready"), line("sleep")]).ctl;
    let suspends = 0;
    for (let i = 0; i < 40 && ctl.mode !== "awake"; i++) {
      const events = [line(next() < 0.5 ? "woke key 0" : "woke touch 0")];
      for (let k = Math.floor(next() * 3); k > 0; k--) events.push(line(next() < 0.5 ? "press 115" : "press 30"));
      const out = run([...events, { kind: "timer" }], plain, ctl);
      ctl = out.ctl;
      if (!out.effects.some((e) => e.kind === "suspend")) break;
      suspends++;
      ctl = run([line("sleep"), { kind: "shown" }], plain, ctl).ctl;
    }
    assert.equal(ctl.mode, "awake", `seed ${seed}`);
    assert.ok(suspends < wakeMaxTimeouts, `seed ${seed}: ${suspends}`);
  }
});
