/** auto-rotate (rotate.ts): what the sensor says → what the displays queue is asked for. the turns themselves: displays.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyBook } from "./vertical.ts";
import { adoptIn, invokeIn, observeIn, rotateHold, rotatePanel, slotOf, statusIn } from "./registry.ts";
import { rotate, rotateAsk, rotateInit, rotateReadback, rotateSettleMs, rotateStep, rotateTable, type RotateDo, type RotateEvent, type RotateHold, type RotateState } from "./rotate.ts";
import { transforms, type Transform } from "./displays.ts";

class Held {
  s: RotateState = rotateInit;
  now = 0;
  timer = 0;
  /** every way asked for, in order; not the same one again. */
  asks: Transform[] = [];
  saves: unknown[] = [];
  failed: string[] = [];
  constructor(on = true) {
    this.feed({ kind: "panel", panel: "on" });
    this.feed({ kind: "hold", hold: "" });
    this.feed({ kind: "restore", saved: { on } });
  }
  feed(e: RotateEvent): RotateDo {
    const o = rotateStep(this.s, e);
    this.s = o.state;
    if (o.timer > 0) this.timer = this.now + o.timer;
    else if (o.timer === 0) this.timer = 0;
    if (o.save) this.saves.push(o.save);
    if (o.failed !== "") this.failed.push(o.failed);
    const to = rotateAsk(this.s).to;
    if (to !== null && to !== this.asks[this.asks.length - 1]) this.asks.push(to);
    return o;
  }
  get to(): Transform | null { return rotateAsk(this.s).to; }
  is(orientation: string, tilt = "vertical"): void { this.feed({ kind: "sensor", status: "live", note: "", orientation, tilt }); }
  run(ms: number): void {
    const end = this.now + ms;
    if (this.timer !== 0 && this.timer <= end) { this.now = this.timer; this.timer = 0; this.feed({ kind: "timer" }); }
    this.now = end;
  }
}

test("the table: every orientation word, each to its own quarter turn", () => {
  assert.deepEqual(Object.keys(rotateTable).sort(), ["bottom-up", "left-up", "normal", "right-up"]);
  const to = Object.values(rotateTable);
  assert.equal(new Set(to).size, 4);
  for (const t of to) assert.ok(transforms.includes(t));
});

test("the recorded start: undefined first, then normal; then a turn; then still", () => {
  const h = new Held();
  h.is("undefined", "undefined"); h.run(5000);
  assert.deepEqual(h.asks, []);
  h.is("normal", "undefined"); h.is("normal", "vertical"); h.run(rotateSettleMs);
  h.is("left-up"); h.run(rotateSettleMs - 1);
  assert.deepEqual(h.asks, ["normal"]);
  h.run(1);
  assert.deepEqual(h.asks, ["normal", "90"]);
  assert.equal(h.timer, 0);
  h.run(3600_000);
  assert.deepEqual(h.asks, ["normal", "90"]);
});

test("flapping faster than it settles never turns, and ends without a timer", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  for (let i = 0; i < 200; i++) { h.is(i % 2 ? "normal" : "right-up"); h.run(300); }
  assert.deepEqual(h.asks, ["normal"]);
  // three ways round: none lasts.
  for (let i = 0; i < 200; i++) { h.is(["left-up", "bottom-up", "right-up"][i % 3]!); h.run(300); }
  assert.deepEqual(h.asks, ["normal"]);
  h.is("normal"); h.run(rotateSettleMs);
  assert.equal(h.timer, 0);
});

test("lying flat turns nothing, whichever way it says; picked up, it does", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  h.is("left-up"); h.run(300); h.is("left-up", "face-up"); h.run(60000);
  h.is("bottom-up", "face-up"); h.is("bottom-up", "face-down"); h.run(60000);
  assert.deepEqual(h.asks, ["normal"]);
  h.is("bottom-up", "vertical"); h.run(rotateSettleMs);
  assert.deepEqual(h.asks, ["normal", "180"]);
});

test("a burst (after a resume): only where it ends", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  h.now += 8 * 3600_000;
  for (const o of ["left-up", "bottom-up", "undefined", "right-up", "left-up", "right-up"]) h.is(o);
  h.run(rotateSettleMs);
  assert.deepEqual(h.asks, ["normal", "270"]);
});

test("paused over a game or a fullscreen window: asks for nothing, then for where it is by now", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  h.feed({ kind: "hold", hold: "game" });
  assert.equal(rotateReadback(h.s, "").paused, "Paused: game open");
  h.is("left-up"); h.run(5000); h.is("right-up"); h.run(5000);
  assert.equal(h.to, null);
  h.feed({ kind: "hold", hold: "fullscreen" });
  h.feed({ kind: "hold", hold: "" });
  h.run(rotateSettleMs - 1);
  assert.equal(h.to, null);
  h.run(1);
  assert.deepEqual(h.asks, ["normal", "270"]);
  // what is focused, unknown: not the time to turn.
  assert.equal(rotateHold(false, "", false), "wait");
  assert.equal(rotateHold(true, "steam_app_1245620", false), "game");
  assert.equal(rotateHold(true, "gamescope", true), "game");
  assert.equal(rotateHold(true, "mpv", true), "fullscreen");
  assert.equal(rotateHold(true, "ghostty", false), "");
});

test("picked by hand: off, saved, says so, also in the middle of settling", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs); h.is("left-up");
  h.feed({ kind: "picked" });
  assert.equal(h.timer, 0);
  assert.deepEqual(h.saves, [{ on: false }]);
  assert.deepEqual(rotateAsk(h.s), { on: false, to: null });
  const rb = rotateReadback(h.s, "");
  assert.equal(rb.on, false);
  assert.match(rb.note, /you picked an orientation/);
  h.is("right-up"); h.run(5000);
  assert.equal(rotateAsk(h.s).to, null);
  h.feed({ kind: "enable", request: "rotate-1", on: true });
  assert.equal(h.s.note, "");
});

test("the sensor goes: off with the reason, not saved; while it may come back nothing is asked for", () => {
  const h = new Held();
  h.is("left-up"); h.run(rotateSettleMs);
  h.feed({ kind: "sensor", status: "starting", note: "", orientation: "left-up", tilt: "vertical" });
  assert.deepEqual([rotateReadback(h.s, "").on, rotateReadback(h.s, "").busy, rotateAsk(h.s).to], [false, true, null]);
  h.is("left-up");
  assert.equal(h.to, null);
  h.run(rotateSettleMs);
  assert.equal(h.to, "90");
  h.feed({ kind: "sensor", status: "failed", note: "The sensor service stopped", orientation: "undefined", tilt: "undefined" });
  const rb = rotateReadback(h.s, "The sensor service isn't running");
  assert.deepEqual([rb.on, rb.busy, rb.note, rb.missing], [false, false, "The sensor service stopped", ""]);
  assert.deepEqual(h.saves, []);
  assert.equal(h.timer, 0);
});

test("the control: accepted, applied only once the sensor speaks; a failure carries its words", () => {
  const h = new Held(false);
  const avail = (gen: number) => adoptIn("rotate", rotateReadback(h.s, ""), gen);
  const b = invokeIn(emptyBook, "rotate", "setEnabled", true, avail(1), 0);
  assert.deepEqual(b.start, { accepted: "rotate-1" });
  h.feed({ kind: "enable", request: "rotate-1", on: true });
  let book = observeIn(b.book, "rotate", avail(2));
  assert.equal((statusIn(book, "rotate-1") as { phase: string }).phase, "pending");
  assert.equal(slotOf(book, "rotate", avail(2))!.toggle!.on, false);
  h.is("undefined", "undefined");
  book = observeIn(book, "rotate", avail(3));
  assert.equal((statusIn(book, "rotate-1") as { phase: string }).phase, "applied");
  h.feed({ kind: "enable", request: "", on: false });
  h.feed({ kind: "enable", request: "rotate-2", on: true });
  h.feed({ kind: "sensor", status: "failed", note: "No motion sensor", orientation: "undefined", tilt: "undefined" });
  assert.deepEqual(h.failed, ["rotate-2"]);
  assert.equal(rotate.explain("setEnabled", "driver", rotateReadback(h.s, "")), "No motion sensor");
  // no sensor at all: unavailable, not off.
  assert.deepEqual(adoptIn("rotate", rotateReadback(rotateInit, "No motion sensor"), 1), { status: "unavailable", reason: "No motion sensor" });
});

test("the built-in off or absent", () => {
  assert.equal(rotatePanel(undefined), "");
  assert.equal(rotatePanel({ status: "unavailable", reason: "no niri" }), "none");
  const h = new Held();
  h.is("normal");
  h.feed({ kind: "panel", panel: "off" });
  assert.equal(rotateReadback(h.s, "").paused, "Paused: built-in display off");
  h.feed({ kind: "panel", panel: "none" });
  assert.equal(rotateReadback(h.s, "").missing, "No built-in display");
});

test("S1: a turn put off is dropped once it lies flat or can't tell, until it's upright and settled again", () => {
  const holds = ["game", "fullscreen", "record", "wait"] as const;
  for (const hold of holds)
    for (const [o, t] of [["left-up", "face-up"], ["left-up", "face-down"], ["undefined", "vertical"]] as const) {
      const h = new Held();
      h.is("normal"); h.run(rotateSettleMs);
      h.feed({ kind: "hold", hold });
      h.is("left-up"); h.run(5000);
      h.is(o, t); h.run(5000);
      h.feed({ kind: "hold", hold: "" }); h.run(60000);
      assert.deepEqual([h.to, h.asks], [null, ["normal"]], `${hold}, ${o} ${t}`);
      h.is("left-up"); h.run(rotateSettleMs - 1);
      assert.equal(h.to, null);
      h.run(1);
      assert.equal(h.to, "90");
    }
  // a prompt is the displays queue's: it holds what was asked for last, so that goes too.
  const p = new Held();
  p.is("left-up"); p.run(rotateSettleMs); p.is("left-up", "face-up");
  assert.equal(p.to, null);
  // the daemon was away, and is back while it lies flat.
  const d = new Held();
  d.is("left-up"); d.run(rotateSettleMs);
  d.feed({ kind: "sensor", status: "starting", note: "", orientation: "left-up", tilt: "vertical" });
  d.is("left-up", "face-up"); d.run(60000);
  assert.equal(d.to, null);
});

test("a recording holds it from the press to the saved file, whatever is focused; unknown holds it too", () => {
  const rec = (asked: string, phase: string) => adoptIn("record", { backend: true, seen: { phase, since: 1, path: "", output: "", sound: "", last: null }, asked, output: "eDP-1", labels: {}, sound: true }, 1);
  assert.equal(rotateHold(true, "ghostty", false, rec("", "off")), "");
  assert.equal(rotateHold(true, "ghostty", false, rec("start", "off")), "record");
  for (const phase of ["starting", "on", "stopping"]) assert.equal(rotateHold(true, "steam_app_1", true, rec("", phase)), "record");
  assert.equal(rotateHold(true, "ghostty", false, { status: "loading" }), "recorder");
  assert.equal(rotateHold(true, "ghostty", false, { status: "unavailable", reason: "Not installed" }), "");
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  h.feed({ kind: "hold", hold: "record" });
  assert.equal(rotateReadback(h.s, "").paused, "Paused: recording");
  h.is("left-up"); h.run(60000);
  h.feed({ kind: "hold", hold: "" });
  assert.equal(h.to, null);
  h.run(rotateSettleMs);
  assert.deepEqual(h.asks, ["normal", "90"]);
});

test("S17: the built-in off drops the turn; on again, the way it is held settles afresh", () => {
  for (const panel of ["off", ""] as const) {
    const h = new Held();
    h.is("left-up"); h.run(rotateSettleMs);
    h.feed({ kind: "panel", panel });
    assert.equal(h.to, null);
    h.run(60000);
    h.feed({ kind: "panel", panel: "on" });
    assert.equal(h.to, null);
    h.run(rotateSettleMs - 1);
    assert.equal(h.to, null);
    h.run(1);
    assert.equal(h.to, "90");
  }
});

test("S17: a tilt the sensor can't tell isn't upright", () => {
  const h = new Held();
  h.is("left-up", "undefined"); h.run(60000);
  assert.equal(h.to, null);
  h.is("left-up"); h.run(rotateSettleMs - 1);
  assert.equal(h.to, null);
  h.run(1);
  assert.equal(h.to, "90");
  h.is("left-up", "undefined");
  assert.equal(h.to, null);
});

test("S21: held for want of an answer, it says whose", () => {
  const h = new Held();
  h.is("normal"); h.run(rotateSettleMs);
  const says = (hold: RotateHold): string => { h.feed({ kind: "hold", hold }); return rotate.face(rotateReadback(h.s, "")).summary; };
  assert.equal(says(rotateHold(true, "ghostty", false, { status: "loading" })), "Waiting for the recorder");
  assert.equal(says(rotateHold(false, "ghostty", false)), "Waiting for niri");
  assert.equal(says(""), "On");
});

test("S12: off after a failure reaches the file, keeps the reason in sight and is applied; off again is nothing", () => {
  const h = new Held();
  h.feed({ kind: "sensor", status: "failed", note: "No motion sensor", orientation: "undefined", tilt: "undefined" });
  const avail = (gen: number) => adoptIn("rotate", rotateReadback(h.s, "No motion sensor"), gen);
  const b = invokeIn(emptyBook, "rotate", "setEnabled", false, avail(1), 0);
  assert.ok(b.dispatch, "called applied while the file still says on");
  h.feed({ kind: "enable", request: "rotate-1", on: false });
  assert.deepEqual(h.saves, [{ on: false }]);
  const book = observeIn(b.book, "rotate", avail(2));
  assert.equal((statusIn(book, "rotate-1") as { phase: string }).phase, "applied");
  assert.equal(h.s.note, "No motion sensor");
  assert.equal(invokeIn(book, "rotate", "setEnabled", false, avail(2), 0).dispatch, undefined);
});

test("S13: an orientation picked while it is still turning on fails that request with the reason", () => {
  const h = new Held(false);
  h.feed({ kind: "enable", request: "rotate-7", on: true });
  h.feed({ kind: "picked" });
  assert.deepEqual(h.failed, ["rotate-7"]);
  assert.match(rotate.explain("setEnabled", "driver", rotateReadback(h.s, "")) ?? "", /you picked an orientation/);
  assert.deepEqual(h.saves, [{ on: true }, { on: false }]);
});

test("random streams: a way is asked for only if it held, upright, for the whole settling time; never while flat, unknown, held or off", () => {
  let seed = 11;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const ways = ["normal", "left-up", "right-up", "bottom-up", "undefined"], tilts = ["vertical", "tilted-up", "tilted-down", "face-up", "face-down", "undefined"];
  for (let run = 0; run < 300; run++) {
    const h = new Held();
    let way: string | null = null, since = 0, hold: RotateHold = "", panel = true, o = "undefined", t = "undefined";
    for (let i = 0; i < 80; i++) {
      const what = r(11);
      let now: string | null;
      if (what === 0) {
        const next = (["", "game", "record", "wait", "recorder"] as const)[r(5)]!;
        if (next === "" && hold !== "") since = h.now;
        hold = next;
        h.feed({ kind: "hold", hold });
        now = way;
      } else if (what === 10) {
        const was = panel;
        panel = r(2) === 1;
        if (panel && !was) since = h.now;
        h.feed({ kind: "panel", panel: panel ? "on" : "off" });
        now = way;
      } else if (what === 1) {
        h.feed({ kind: "sensor", status: "starting", note: "", orientation: o, tilt: t });
        now = null;
      } else {
        o = ways[r(5)]!; t = tilts[r(6)]!;
        h.is(o, t);
        now = t === "face-up" || t === "face-down" || t === "undefined" ? null : rotateTable[o] ?? null;
      }
      if (now !== way) { way = now; since = h.now; }
      const right = (): void => assert.equal(h.to, way !== null && hold === "" && panel && h.now - since >= rotateSettleMs ? way : null, `run ${run}, step ${i}`);
      right();
      h.run(r(1200));
      right();
    }
  }
});
