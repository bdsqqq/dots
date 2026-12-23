/** auto-brightness (ambient.ts) against a backlight that takes a while to read back. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ambientAt, ambientCurve, ambientInit, ambientParse, ambientReadback, ambientStep, type AmbientEvent, type AmbientState } from "./ambient.ts";
import { adoptIn, detailOf, invokeIn, observeIn, slotOf, statusIn } from "./registry.ts";
import { emptyBook } from "./vertical.ts";

/** the provider and the panel: a writer that runs one level at a time, 20 ms each, and a reading 5 ms after. */
class Panel {
  s: AmbientState = ambientInit;
  now = 0;
  real: number;
  q: { at: number; seq: number; what: () => void; timer?: true }[] = [];
  seq = 0;
  writing = false;
  next: { p: number; hand: boolean } | null = null;
  /** every level written, and by whom. */
  writes: { at: number; p: number; hand: boolean }[] = [];
  saved: { auto?: boolean; offset?: number } = {};
  failed: string[] = [];
  refuse = false;
  deaf = false;
  constructor(level = 50, saved: unknown = { auto: true }) {
    this.real = level;
    this.feed({ kind: "level", percent: level });
    this.feed({ kind: "restore", saved });
  }
  later(ms: number, what: () => void): void { this.q.push({ at: this.now + ms, seq: this.seq++, what }); }
  feed(e: AmbientEvent): void {
    const o = ambientStep(this.s, e);
    this.s = o.state;
    if (o.timer >= 0) this.q = this.q.filter((x) => !x.timer);
    if (o.timer > 0) this.q.push({ at: this.now + o.timer, seq: this.seq++, timer: true, what: () => this.feed({ kind: "timer" }) });
    if (o.save) Object.assign(this.saved, o.save);
    if (o.failed !== "") this.failed.push(o.failed);
    if (o.write !== null) {
      assert.ok(o.write >= 3 && o.write <= 100 && Number.isInteger(o.write), `wrote ${o.write}`);
      this.next = { p: o.write, hand: e.kind === "hand" };
      this.launch();
    }
  }
  launch(): void {
    if (this.writing || !this.next) return;
    const w = this.next;
    this.next = null; this.writing = true;
    this.later(20, () => {
      this.writing = false;
      this.writes.push({ at: this.now, p: w.p, hand: w.hand });
      if (!this.refuse && !this.deaf) this.set(w.p);
      this.feed({ kind: "wrote", hand: w.hand, ok: !this.refuse });
      this.launch();
    });
  }
  /** the panel's level changes, whoever did it. */
  set(p: number): void {
    if (p === this.real) return;
    this.real = p;
    this.later(5, () => this.feed({ kind: "level", percent: this.real }));
  }
  lux(lux: number): void { this.feed({ kind: "sensor", status: "live", note: "", lux }); }
  run(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.q.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.q.splice(this.q.indexOf(due), 1);
      this.now = due.at;
      due.what();
    }
    this.now = end;
  }
  auto(): number[] { return this.writes.filter((w) => !w.hand).map((w) => w.p); }
}
const at = (lux: number): number => Math.round(ambientAt(ambientCurve, lux));

test("the tracked curve is one, and the built-in fallback's twin; nonsense isn't", () => {
  assert.deepEqual(ambientParse(readFileSync(new URL("../controlcenter/ambient.json", import.meta.url), "utf8")), ambientCurve);
  for (const bad of ["", "{", "{}", '{"points":[[0,8]]}', '{"points":[[0,8],[0,9]]}', '{"points":[[0,8],[5,7]]}', '{"points":[[0,2],[5,7]]}', '{"points":[[0,8],[5,101]]}', '{"points":[[0,8],["5",9]]}', '{"points":[[0,8],[5,null]]}'])
    assert.equal(ambientParse(bad), null, bad);
  let last = 0;
  for (let l = 0; l < 40000; l += 7) { const p = ambientAt(ambientCurve, l); assert.ok(p >= last && p <= 100); last = p; }
});

test("on: small steps from where it is to the curve, then nothing in steady light", () => {
  const h = new Panel(70);
  h.lux(7.7); h.run(20000);
  assert.equal(h.real, at(7.7));
  const steps = h.auto();
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i - 1]! - steps[i]! <= 2 && steps[i]! < steps[i - 1]!, String(steps));
  const n = h.writes.length;
  // the device's own light jitters by a tenth of a lux.
  for (let i = 0; i < 2000; i++) { h.lux(7.7 + (i % 3) / 10); h.run(80); }
  assert.equal(h.writes.length, n);
  assert.deepEqual(h.q, []);
  // a restart in the same light writes nothing either.
  const again = new Panel(h.real);
  again.lux(7.7); again.run(5000);
  assert.deepEqual(again.writes, []);
});

test("light that flickers across the band, or a passing shadow, writes nothing; lasting light does", () => {
  const h = new Panel(at(200));
  h.lux(200); h.run(1000);
  for (let i = 0; i < 300; i++) { h.lux(i % 2 ? 200 : 2000); h.run(400); }
  h.lux(200); h.run(5000);
  h.lux(5); h.run(2000); h.lux(200); h.run(5000);
  assert.deepEqual(h.writes, []);
  h.lux(2000); h.run(20000);
  assert.equal(h.real, at(2000));
  h.lux(200); h.run(20000);
  assert.equal(h.real, at(200));
  // up and back: each way only ever one way.
  const w = h.auto(), top = w.indexOf(Math.max(...w));
  for (let i = 1; i < w.length; i++) assert.ok(i <= top ? w[i]! > w[i - 1]! : w[i]! < w[i - 1]!);
});

test("light still changing counts only as far as it always went", () => {
  const h = new Panel(at(100));
  h.lux(100); h.run(100);
  h.lux(400); h.run(500); h.lux(9000); h.run(400); h.lux(9000); h.run(110);
  assert.equal(h.s.goal, at(400));
  h.run(20000);
});

test("the slider moves the offset, which holds in other light and is saved", () => {
  const h = new Panel(at(50));
  h.lux(50); h.run(1000);
  h.feed({ kind: "hand", percent: at(50) + 20 }); h.run(10000);
  assert.equal(h.real, at(50) + 20);
  assert.equal(h.saved.offset, 20);
  assert.deepEqual(h.auto(), []);
  h.lux(1000); h.run(20000);
  assert.equal(h.real, at(1000) + 20);
  const later = new Panel(30, { auto: true, offset: 20 });
  later.lux(50); later.run(20000);
  assert.equal(later.real, at(50) + 20);
});

test("the slider in the middle of a ramp: the ramp ends there, and nothing pulls it back", () => {
  for (const when of [0, 10, 25, 60, 130, 155, 400]) {
    const h = new Panel(10);
    h.lux(5000); h.run(when);
    h.feed({ kind: "hand", percent: 33 }); h.run(30);
    const n = h.auto().length;
    h.run(20000);
    assert.equal(h.real, 33, `after ${when} ms`);
    assert.equal(h.auto().length, n);
    assert.deepEqual(h.q, []);
  }
});

test("a level set by someone else (keys) counts as chosen, at rest and mid-ramp", () => {
  const h = new Panel(at(50));
  h.lux(50); h.run(1000);
  h.set(80); h.run(10000);
  assert.equal(h.real, 80);
  assert.equal(h.saved.offset, 80 - at(50));
  const m = new Panel(10);
  m.lux(5000); m.run(300); m.set(4); m.run(20000);
  assert.ok(m.real <= 6, String(m.real));
});

test("never under the floor, whatever the offset", () => {
  const h = new Panel(40, { auto: true, offset: -100 });
  h.lux(300); h.run(30000);
  assert.equal(h.real, 3);
  h.lux(0); h.run(30000);
  assert.equal(h.real, 3);
});

test("the built-in off: nothing written; on again, straight to the light there is", () => {
  const h = new Panel(at(200));
  h.lux(200); h.run(100);
  h.lux(5000); h.run(1100);
  h.feed({ kind: "paused", paused: true });
  h.run(50);
  const n = h.writes.length;
  for (let i = 0; i < 50; i++) { h.lux(i % 2 ? 3 : 8000); h.run(4000); }
  assert.equal(h.writes.length, n);
  assert.equal(ambientReadback(h.s, "")!.paused, true);
  h.lux(200); h.feed({ kind: "paused", paused: false }); h.run(20000);
  assert.equal(h.real, at(200));
});

test("the sensor goes, comes back, dies: held level, then off with the reason and no timer", () => {
  const h = new Panel(at(200));
  h.lux(200); h.run(100);
  h.lux(5); h.run(1000);
  h.feed({ kind: "sensor", status: "starting", note: "", lux: 5 }); h.run(60000);
  assert.deepEqual(h.writes, []);
  h.lux(200); h.run(10000);
  assert.deepEqual(h.writes, []);
  h.feed({ kind: "sensor", status: "failed", note: "The sensor service stopped", lux: null }); h.run(1000);
  assert.deepEqual([ambientReadback(h.s, "")!.on, ambientReadback(h.s, "")!.note], [false, "The sensor service stopped"]);
  assert.equal(h.real, at(200));
  assert.equal(h.saved.auto, undefined);
  assert.deepEqual(h.q, []);
});

test("hours asleep, then a burst: only where it ends", () => {
  const h = new Panel(at(200));
  h.lux(200); h.run(8 * 3600_000);
  for (const l of [0, 9000, 3, 0, 200, 210]) h.lux(l);
  h.run(20000);
  assert.deepEqual(h.writes, []);
});

test("a write that's refused, or changes nothing: off, and says so", () => {
  const r = new Panel(50);
  r.refuse = true; r.lux(5); r.run(20000);
  assert.equal(r.writes.length, 1);
  assert.equal(ambientReadback(r.s, "")!.note, "Couldn't set the brightness");
  const d = new Panel(50);
  d.deaf = true; d.lux(5); d.run(60000);
  assert.equal(ambientReadback(d.s, "")!.note, "The brightness didn't change");
  assert.deepEqual(d.q, []);
});

test("chosen before the first light: that light is what it was chosen for", () => {
  const h = new Panel(50);
  h.feed({ kind: "hand", percent: 64 }); h.run(3000);
  h.lux(50); h.run(20000);
  assert.equal(h.real, 64);
  assert.equal(h.saved.offset, 64 - at(50));
});

test("off: the slider writes as ever, no offset, no timer; turning off mid-ramp stops there", () => {
  const h = new Panel(50, {});
  h.feed({ kind: "hand", percent: 20 }); h.run(1000);
  assert.deepEqual([h.real, h.saved, h.q], [20, {}, []]);
  const m = new Panel(10);
  m.lux(5000); m.run(500); m.feed({ kind: "enable", request: "", on: false }); m.run(30);
  const n = m.writes.length;
  m.run(20000);
  assert.equal(m.writes.length, n);
});

test("the control: no sensor, no switch; on once there is light; the same level still reaches it while on", () => {
  const h = new Panel(50, {});
  const raw = (missing = "") => ({ backend: true, percent: h.real, auto: ambientReadback(h.s, missing) });
  const none = adoptIn("display", raw("No light sensor"), 1);
  assert.deepEqual(invokeIn(emptyBook, "display", "setAuto", true, none, 0).start, { error: "unavailable" });
  assert.deepEqual(detailOf(emptyBook, "display", none, null, "").sections[0]!.rows.map((r) => r.key), ["brightness"]);
  const off = adoptIn("display", raw(), 1);
  assert.deepEqual(detailOf(emptyBook, "display", off, null, "").sections[0]!.rows.map((r) => r.key), ["brightness", "auto"]);
  assert.deepEqual(invokeIn(emptyBook, "display", "setBrightness", 50, off, 0).dispatch, undefined);
  const b = invokeIn(emptyBook, "display", "setAuto", true, off, 0);
  h.feed({ kind: "enable", request: "display-1", on: true });
  let book = observeIn(b.book, "display", adoptIn("display", raw(), 2));
  assert.equal((statusIn(book, "display-1") as { phase: string }).phase, "pending");
  h.lux(200);
  book = observeIn(book, "display", adoptIn("display", raw(), 3));
  assert.equal((statusIn(book, "display-1") as { phase: string }).phase, "applied");
  assert.ok(invokeIn(book, "display", "setBrightness", h.real, adoptIn("display", raw(), 3), 0).dispatch);
  assert.equal(slotOf(book, "display", adoptIn("display", raw(), 3))!.toggle, null);
});

test("random light, hands, keys, screens off: in bounds, always at rest in the end, and then right", () => {
  let seed = 5;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let run = 0; run < 400; run++) {
    const h = new Panel(3 + r(98), { auto: true, offset: r(60) - 30 });
    let off = false, lux = 0;
    for (let i = 0; i < 60; i++) {
      const what = r(12);
      if (what === 0) h.feed({ kind: "hand", percent: 3 + r(98) });
      else if (what === 1) h.set(3 + r(98));
      else if (what === 2) { off = !off; h.feed({ kind: "paused", paused: off }); }
      else if (what === 3) h.feed({ kind: "sensor", status: "starting", note: "", lux });
      else { lux = Math.pow(10, r(45) / 10) - 1; h.lux(lux); }
      h.run(r(3000));
    }
    if (off) h.feed({ kind: "paused", paused: false });
    h.lux(lux); h.run(60000);
    assert.deepEqual(h.q, [], "a timer at rest");
    const want = Math.max(3, Math.min(100, Math.round(ambientAt(ambientCurve, lux) + h.s.offset)));
    assert.ok(Math.abs(h.real - want) <= 5, `run ${run}: ${h.real} for ${want}`);
    const n = h.writes.length;
    for (let i = 0; i < 20; i++) { h.lux(lux * (1 + (i % 2) / 50)); h.run(5000); }
    assert.equal(h.writes.length, n, "wrote in steady light");
  }
});
