/** auto-brightness (ambient.ts) against a backlight that takes a while to read back. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ambientAt, ambientBand, ambientBrighterMs, ambientCurve, ambientDarkerMs, ambientInit, ambientParse, ambientReadback, ambientStep, ambientStepMs, type AmbientEvent, type AmbientState } from "./ambient.ts";
import { adoptIn, detailOf, invokeIn, observeIn, slotOf, statusIn } from "./registry.ts";
import { emptyBook } from "./vertical.ts";

/** the provider and the panel: a writer that runs one level at a time, 20 ms each, and reads it back; the watched file's reading comes 5 ms after a change. */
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
  /** it goes no higher than this, as if stuck. */
  top = 100;
  /** it reads back this much less than was written, like a coarse one that rounds. */
  less = 0;
  /** the light it was told of, null: none that counts; for `qualified`. */
  told: { at: number; lux: number | null }[] = [];
  constructor(level = 50, saved: unknown = { auto: true }) {
    this.real = level;
    this.feed({ kind: "level", percent: level });
    this.feed({ kind: "restore", saved });
  }
  later(ms: number, what: () => void): void { this.q.push({ at: this.now + ms, seq: this.seq++, what }); }
  feed(e: AmbientEvent): void {
    const o = ambientStep(this.s, e), before = this.s;
    this.s = o.state;
    if (e.kind === "sensor") this.told.push({ at: this.now, lux: e.status === "live" ? e.lux : null });
    else if (e.kind === "paused" && e.paused !== before.paused) this.told.push({ at: this.now, lux: e.paused ? null : before.status === "live" ? before.lux : null });
    if (o.write !== null && before.ramp === null && e.kind !== "hand" && e.kind !== "wrote") this.qualified(before, o.write);
    if (o.timer >= 0) this.q = this.q.filter((x) => !x.timer);
    if (o.timer > 0) this.q.push({ at: this.now + o.timer, seq: this.seq++, timer: true, what: () => this.feed({ kind: "timer" }) });
    if (o.save) Object.assign(this.saved, o.save);
    if (o.failed !== "") this.failed.push(o.failed);
    if (o.write !== null) {
      assert.ok(o.write >= 3 && o.write <= 100 && Number.isInteger(o.write), `wrote ${o.write}`);
      this.next = { p: o.write, hand: e.kind === "hand" };
      this.launch();
    }
    // nothing waits for a write nobody is doing.
    if (this.s.wait === "write" || this.s.stray !== null || this.s.hand !== null) assert.ok(this.writing || this.next !== null, "waits for ever on a write");
  }
  /** the light starts a ramp only after all of it, for the whole wait, asked for that way. */
  qualified(before: AmbientState, p: number): void {
    const up = p > before.level!, since = this.now - (up ? ambientBrighterMs : ambientDarkerMs);
    let i = this.told.length - 1;
    while (i > 0 && this.told[i]!.at > since) i--;
    assert.ok(this.told[i]!.at <= since, "a write before a reading has qualified");
    for (const t of this.told.slice(i)) {
      assert.ok(t.lux !== null, "a write for light from before");
      const asks = Math.round(Math.max(3, Math.min(100, ambientAt(ambientCurve, t.lux) + before.offset)));
      assert.ok(up ? asks > before.level! : asks < before.level!, `${before.level} to ${p} though ${t.lux} lux asks for ${asks}`);
    }
  }
  launch(): void {
    if (this.writing || !this.next) return;
    const w = this.next;
    this.next = null; this.writing = true;
    this.later(20, () => {
      this.writing = false;
      this.writes.push({ at: this.now, p: w.p, hand: w.hand });
      if (!this.refuse && !this.deaf) this.set(Math.min(w.p, this.top) - this.less);
      this.feed({ kind: "wrote", hand: w.hand, percent: w.p, ok: !this.refuse, level: this.refuse ? this.s.level : this.real });
      this.launch();
    });
  }
  /** the panel's level changes, whoever did it. */
  set(p: number): void {
    if (p === this.real) return;
    this.real = p;
    this.later(5, () => this.feed({ kind: "level", percent: this.real }));
  }
  /** a step that went out before the key was read, to the very same level: nobody can tell. */
  landsOn(key: number): boolean { this.run(5); return this.s.wait === "write" && this.s.ramp!.at === key; }
  lux(lux: number): void { this.feed({ kind: "sensor", status: "live", note: "", lux }); }
  /** light that has lasted: the ramp starts now. */
  lasting(lux: number): void {
    this.lux(lux);
    this.run(ambientAt(ambientCurve, lux) + this.s.offset > this.real ? ambientBrighterMs : ambientDarkerMs);
    assert.ok(this.s.ramp !== null);
  }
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
  sensor(status: "starting" | "failed"): void { this.feed({ kind: "sensor", status, note: status === "failed" ? "gone" : "", lux: status === "failed" ? null : this.s.lux }); }
  /** the most writes in any minute. */
  busiest(): number {
    let most = 0;
    for (let i = 0, j = 0; j < this.writes.length; j++) {
      while (this.writes[j]!.at - this.writes[i]!.at >= 60_000) i++;
      most = Math.max(most, j - i + 1);
    }
    return most;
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
  h.lux(400); h.run(ambientBrighterMs - 500); h.lux(9000); h.run(400); h.lux(9000); h.run(110);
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
    h.lasting(5000); h.run(when);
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
  m.lasting(5000); m.run(310); m.set(4); m.run(20000);
  assert.equal(m.real, 4);
});

test("never under the floor, whatever the offset", () => {
  const h = new Panel(40, { auto: true, offset: -100 });
  h.lux(300); h.run(30000);
  assert.equal(h.real, 3);
  h.lux(0); h.run(30000);
  assert.equal(h.real, 3);
});

test("the built-in off: nothing written; on again, to the light there is once it lasts", () => {
  const h = new Panel(at(200));
  h.lux(200); h.run(100);
  h.lux(5000); h.run(ambientBrighterMs + 100);
  h.feed({ kind: "paused", paused: true });
  h.run(50);
  const n = h.writes.length;
  for (let i = 0; i < 50; i++) { h.lux(i % 2 ? 3 : 8000); h.run(4000); }
  assert.equal(h.writes.length, n);
  assert.equal(ambientReadback(h.s, "")!.paused, true);
  h.lux(1000); h.feed({ kind: "paused", paused: false }); h.run(ambientBrighterMs - 1);
  assert.equal(h.writes.length, n);
  h.run(20000);
  assert.equal(h.real, at(1000));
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

test("S5: a flash in the dark writes nothing; one just long enough ends its ramp where it is", () => {
  const h = new Panel(8);
  h.lux(0); h.run(1000);
  h.lux(15000); h.run(1100); h.lux(0); h.run(60000);
  assert.deepEqual(h.writes, []);
  h.lux(15000); h.run(ambientBrighterMs + 500); h.lux(0); h.run(60000);
  const w = h.auto();
  assert.ok(w.length <= 10 && Math.max(...w) <= 13, String(w));
  assert.ok(Math.abs(h.real - 8) < ambientBand, String(h.real));
  assert.deepEqual(h.q, []);
});

test("S5: a ramp ends early where the light no longer asks for more, and goes on if it does again", () => {
  const h = new Panel(8);
  h.lasting(15000); h.run(1500);
  h.lux(200); h.run(1);
  const at0 = h.s.ramp!.at;
  assert.ok(at0 < at(200));
  h.run(20000);
  assert.equal(h.real, at(200));
  const w = h.auto();
  for (let i = 1; i < w.length; i++) assert.ok(w[i]! > w[i - 1]!, String(w));
  h.lux(15000); h.run(20000);
  assert.equal(h.real, 100);
});

test("S5: the sensor goes in the middle of a ramp: it stays there, whether the sensor dies or comes back", () => {
  for (const when of [5, 30, 90, 200, 1000]) for (const end of ["failed", "back"] as const) {
    const h = new Panel(10);
    h.lasting(15000); h.run(when);
    h.sensor("starting"); h.run(25);
    const here = h.real, n = h.writes.length;
    assert.ok(here < 40);
    h.run(60000);
    assert.deepEqual([h.real, h.writes.length, h.q], [here, n, []], `after ${when} ms`);
    if (end === "failed") { h.sensor("failed"); h.run(60000); assert.equal(h.real, here); }
    else { h.lux(15000); h.run(ambientBrighterMs - 1); assert.equal(h.real, here); h.run(20000); assert.equal(h.real, 100); }
  }
});

test("S6: a level by hand inside the ramp's own range stands, whenever it comes; a level by the ramp never counts as one", () => {
  let stood = 0;
  for (const [from, lux, to] of [[10, 15000, 100], [100, 0, 8]] as const)
    for (let when = 300; when < 1600; when += 7) {
      const h = new Panel(from);
      h.lasting(lux); h.run(when);
      // back over levels the ramp has passed, or ahead of it.
      const key = when % 2 ? Math.round((from + h.real) / 2) : Math.round((h.real + to) / 2);
      if (key === h.real) continue;
      h.set(key); h.run(5);
      // a step that landed on it before anyone could read it: nobody can know.
      if (h.real !== key) continue;
      stood++;
      h.run(20000);
      assert.ok(h.real === key, `${from}→${to}, ${key} after ${when} ms: ${h.real}`);
      assert.equal(h.saved.offset, h.real - at(lux));
      assert.deepEqual(h.q, []);
    }
  assert.ok(stood > 250, String(stood));
  for (const [from, lux] of [[10, 15000], [100, 0]] as const) {
    const h = new Panel(from);
    h.lux(lux); h.run(30000);
    assert.equal(h.real, at(lux));
    assert.equal(h.saved.offset, undefined);
  }
});

test("S8: a ramp that stalls half way turns off and says so; the offset is as it was", () => {
  for (const top of [11, 20, 46, 99]) {
    const h = new Panel(8, { auto: true, offset: 3 });
    h.top = top;
    h.feed({ kind: "sensor", status: "live", note: "", lux: 15000 }); h.run(60000);
    if (top === 99) { assert.equal(h.s.wanted, true); assert.equal(h.saved.offset, undefined); continue; }
    assert.equal(ambientReadback(h.s, "")!.note, "The brightness didn't change", String(top));
    assert.equal(h.s.offset, 3);
    assert.equal(h.saved.offset, undefined);
    assert.deepEqual(h.q, []);
  }
});

test("a level by hand that isn't taken changes no offset, before or after", () => {
  for (const how of ["refuse", "deaf"] as const) {
    const h = new Panel(at(50));
    h.lux(50); h.run(1000);
    h[how] = true;
    h.feed({ kind: "hand", percent: 90 }); h.run(5000);
    assert.deepEqual([h.s.hand, h.saved.offset, h.real, h.s.wanted], [null, undefined, at(50), true]);
    assert.deepEqual(h.q, []);
  }
});

test("S11: the built-in going off while a level by hand is being written blocks nothing after", () => {
  for (const when of [0, 10, 21, 40]) {
    const h = new Panel(at(50));
    h.lux(50); h.run(1000);
    h.feed({ kind: "hand", percent: at(50) + 10 }); h.run(when);
    h.feed({ kind: "paused", paused: true }); h.run(5000);
    h.feed({ kind: "paused", paused: false }); h.run(5000);
    h.lux(5000); h.run(30000);
    assert.equal(h.real, 100, `after ${when} ms`);
  }
});

test("S3: a level by hand is applied by its own read, not by an offset or a level that happens to be there", () => {
  const h = new Panel(50);
  h.lux(200); h.run(20000);
  let writing = "";
  const avail = (gen: number) => adoptIn("display", { backend: true, percent: h.real, auto: ambientReadback(h.s, ""), writing }, gen);
  const b = invokeIn(emptyBook, "display", "setBrightness", h.real + 1, avail(1), 0);
  writing = "display-1";
  h.feed({ kind: "hand", percent: h.real + 1 });
  assert.equal(h.saved.offset, undefined);
  let book = observeIn(b.book, "display", avail(2));
  assert.equal((statusIn(book, "display-1") as { phase: string }).phase, "pending");
  h.run(1000); writing = "";
  book = observeIn(book, "display", avail(3));
  assert.equal((statusIn(book, "display-1") as { phase: string }).phase, "applied");
  assert.equal(h.saved.offset, 1);
});

test("S12: off after a failure reaches the file and is applied", () => {
  const h = new Panel(50);
  h.sensor("failed");
  const avail = (gen: number) => adoptIn("display", { backend: true, percent: 50, auto: ambientReadback(h.s, "No light sensor") }, gen);
  const b = invokeIn(emptyBook, "display", "setAuto", false, avail(1), 0);
  assert.ok(b.dispatch);
  h.feed({ kind: "enable", request: "display-1", on: false });
  assert.deepEqual(h.saved, { auto: false });
  assert.equal((statusIn(observeIn(b.book, "display", avail(2)), "display-1") as { phase: string }).phase, "applied");
});

test("writes: never two steps closer than `ambientStepMs`; what some hard light comes to in a minute", () => {
  let seed = 21;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const any = (): number => Math.pow(10, r(42) / 10) - 1;
  const spaced = (p: Panel): void => { for (let i = 1; i < p.writes.length; i++) assert.ok(p.writes[i]!.at - p.writes[i - 1]!.at >= ambientStepMs); };
  // samples, not bounds: the only bound is the time between two steps.
  let quick = 0, slow = 0, square = 0;
  for (let run = 0; run < 60; run++) {
    const h = new Panel(50);
    h.lux(50); h.run(20000); h.writes = [];
    for (let i = 0; i < 1500; i++) { h.lux(any()); h.run(100 + r(900)); }
    quick = Math.max(quick, h.busiest()); spaced(h);
    const g = new Panel(50);
    g.lux(50); g.run(20000); g.writes = [];
    for (let i = 0; i < 300; i++) { g.lux(any()); g.run(r(10000)); }
    slow = Math.max(slow, g.busiest()); spaced(g);
  }
  // from dark to sun and back.
  for (let hold = 1000; hold < 15000; hold += 250) {
    const h = new Panel(8);
    for (let i = 0; i < 40; i++) { h.lux(i % 2 ? 15000 : 0); h.run(hold); }
    square = Math.max(square, h.busiest()); spaced(h);
  }
  console.log("ambient: most writes in a minute, sampled:", JSON.stringify({ quick, slow, square }));
});

test("off: the slider writes as ever, no offset, no timer; turning off mid-ramp stops there", () => {
  const h = new Panel(50, {});
  h.feed({ kind: "hand", percent: 20 }); h.run(1000);
  assert.deepEqual([h.real, h.saved, h.q], [20, {}, []]);
  const m = new Panel(10);
  m.lasting(5000); m.run(500); m.feed({ kind: "enable", request: "", on: false }); m.run(30);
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

test("S14: on, or the built-in back: the first light has to last, like any other", () => {
  // the device: 0 lux at once, the first real one a second later.
  const h = new Panel(46);
  h.lux(0); h.run(1000); h.lux(200); h.run(60000);
  assert.deepEqual(h.writes, []);
  h.feed({ kind: "paused", paused: true }); h.run(5000);
  h.feed({ kind: "paused", paused: false }); h.lux(15000); h.run(1000); h.lux(200); h.run(60000);
  assert.deepEqual(h.writes, []);
  // dark that lasts does count.
  h.lux(0); h.run(ambientDarkerMs - 1);
  assert.deepEqual(h.writes, []);
  h.run(20000);
  assert.equal(h.real, 8);
});

test("S14: a level by hand isn't compared with the sensor's first 0 lux", () => {
  for (const when of ["before", "after"] as const) for (const by of ["slider", "key"] as const) {
    const h = new Panel(46);
    if (when === "after") h.lux(0);
    h.run(300);
    if (by === "slider") h.feed({ kind: "hand", percent: 64 }); else h.set(64);
    h.run(300);
    if (when === "before") { h.lux(0); h.run(300); }
    h.lux(200); h.run(60000);
    assert.deepEqual([h.real, h.saved.offset, h.auto()], [64, 64 - at(200), []], `${by}, ${when}`);
  }
  // it is dark.
  const d = new Panel(46);
  d.lux(0); d.run(100); d.feed({ kind: "hand", percent: 30 }); d.run(60000);
  assert.deepEqual([d.real, d.saved.offset, d.q], [30, 22, []]);
});

test("S15: one point by somebody else between two steps, or at rest, stands", () => {
  let mid = 0;
  for (const [from, lux] of [[10, 15000], [100, 0]] as const) for (const by of [-1, 1]) for (let when = 25; when < 4000; when += 13) {
    const h = new Panel(from);
    h.lasting(lux); h.run(when);
    if (h.writing || h.s.ramp === null) continue;
    const key = h.real + by;
    h.set(key);
    if (h.landsOn(key)) continue;
    mid++;
    h.run(60000);
    assert.equal(h.real, key, `${from}, ${by} after ${when} ms`);
    assert.equal(h.saved.offset, key - at(lux));
  }
  assert.ok(mid > 300, String(mid));
  const r = new Panel(at(200));
  r.lux(200); r.run(5000); r.set(at(200) - 1); r.run(5000);
  assert.deepEqual([r.real, r.saved.offset], [at(200) - 1, -1]);
});

test("S15: a backlight that rounds a point off what was written isn't somebody else", () => {
  for (const [from, lux] of [[10, 15000], [100, 10]] as const) {
    const h = new Panel(from);
    h.less = 1;
    h.lux(lux); h.run(60000);
    assert.deepEqual([h.real, h.saved.offset, h.s.wanted, h.q], [at(lux) - 1, undefined, true, []]);
  }
});

test("S16: from under the floor: the first step is the floor, and nothing hangs", () => {
  for (const from of [0, 1, 2]) {
    const h = new Panel(from);
    h.lasting(200); h.run(1);
    h.feed({ kind: "enable", request: "", on: false }); h.feed({ kind: "enable", request: "", on: true });
    h.lux(200); h.run(60000);
    assert.deepEqual([h.real, h.s.stray, h.s.wait], [at(200), null, ""], `from ${from}`);
  }
  // the floor BrightnessModule.qml sets is no offset.
  const f = new Panel(0);
  f.run(50); f.set(3); f.run(50); f.lux(200); f.run(60000);
  assert.deepEqual([f.real, f.saved.offset], [at(200), undefined]);
  // somebody goes there in the middle of a step.
  const k = new Panel(10);
  k.lasting(15000); k.run(130); k.set(1); k.run(60000);
  assert.ok(k.real <= 3, String(k.real));
  assert.deepEqual([k.s.wait, k.q], ["", []]);
});

test("S18: the sensor goes after a step that didn't take: no more tries, and it stays on", () => {
  for (const when of [25, 130, 260]) {
    const h = new Panel(8);
    h.deaf = true;
    h.lasting(15000); h.run(when);
    const n = h.writes.length + (h.writing ? 1 : 0);
    h.sensor("starting"); h.run(60000);
    assert.deepEqual([h.writes.length, h.s.wanted, h.s.note, h.q], [n, true, "", []], `after ${when} ms`);
    h.deaf = false;
    h.lux(200); h.run(20000);
    assert.equal(h.real, at(200));
  }
});

test("random light, hands, keys, screens off: no write before a reading has qualified, an outside change of any size stands, nothing waits for ever on a write; at rest in the end, and right", () => {
  let stood = 0;
  let seed = 5;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let run = 0; run < 400; run++) {
    const h = new Panel(r(101), { auto: true, offset: r(60) - 30 });
    let off = false, lux = 0;
    for (let i = 0; i < 60; i++) {
      const what = r(12);
      if (what === 0) h.feed({ kind: "hand", percent: 3 + r(98) });
      else if (what === 1 || what === 4) {
        const busy = h.writing || h.next !== null, key = Math.max(0, Math.min(100, what === 1 ? r(101) : h.real + r(5) - 2));
        const news = key !== h.real;
        h.set(key);
        if (news && !busy && !off && !(h.s.level! < 3 && key === 3) && !h.landsOn(key)) {
          stood++;
          h.run(ambientBrighterMs - 100);
          assert.equal(h.real, Math.max(key, h.writes.some((w) => w.at > h.now - ambientBrighterMs) ? 3 : 0), `run ${run}, step ${i}`);
        }
      }
      else if (what === 2) { off = !off; h.feed({ kind: "paused", paused: off }); }
      else if (what === 3) h.sensor("starting");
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
  assert.ok(stood > 1000, String(stood));
});
