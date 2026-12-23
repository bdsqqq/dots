/** the one monitor-sensor process (sensors.ts) against recorded output, a daemon that dies and random streams. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sensorMissing, sensorsInit, sensorsStep, sensorsTries, sensorsWordMs, type SensorsEvent, type SensorsState } from "./sensors.ts";

/** the provider: one process, one timer, a clock. a killed process exits on the next `run`. */
export class Hub {
  s: SensorsState = sensorsInit;
  now = 0;
  timer = 0;
  /** the running process: its arguments and count. */
  proc: { args: string; gen: number } | null = null;
  dying = false;
  starts: string[] = [];
  feed(e: SensorsEvent): void {
    const o = sensorsStep(this.s, e);
    this.s = o.state;
    if (o.timer > 0) this.timer = this.now + o.timer;
    else if (o.timer === 0) this.timer = 0;
    if (o.kill) { assert.ok(this.proc, "killed nothing"); this.dying = true; }
    if (o.start !== "") {
      assert.equal(this.proc, null, "a second process");
      this.proc = { args: o.start, gen: this.s.gen };
      this.starts.push(o.start);
    }
    // a process exactly while a sensor is wanted (or is on its way out, or coming back).
    if (!this.s.want.accel && !this.s.want.light) assert.ok(this.proc === null || this.dying, "runs for nobody");
  }
  want(sensor: "accel" | "light", on: boolean): void { this.feed({ kind: "want", sensor, on }); }
  say(...lines: string[]): void { for (const line of lines) if (this.proc) this.feed({ kind: "line", gen: this.proc.gen, line, at: this.now }); }
  exit(): void {
    const gen = this.proc!.gen;
    this.proc = null; this.dying = false;
    this.feed({ kind: "exit", gen, at: this.now });
  }
  run(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      if (this.dying) this.exit();
      if (this.timer === 0 || this.timer > end) break;
      this.now = Math.max(this.now, this.timer);
      this.timer = 0;
      this.feed({ kind: "timer" });
    }
    this.now = end;
  }
}

/** lgo-z2e, 2026-12-23, iio-sensor-proxy 3.9. */
export const recorded = [
  "    Waiting for iio-sensor-proxy to appear",
  "+++ iio-sensor-proxy appeared",
  "=== Has accelerometer (orientation: undefined, tilt: undefined)",
  "=== Has ambient light sensor (value: 0.000000, unit: lux)",
  "=== No proximity sensor",
  "=== No compass",
  "    Accelerometer orientation changed: normal",
  "    Tilt changed: vertical",
  "    Light changed: 7.700000 (lux)",
];

test("the recorded start: one process for both, live, no timer left", () => {
  const h = new Hub();
  h.want("accel", true);
  h.say(...recorded.slice(0, 2));
  h.want("light", true);
  h.run(0);
  h.say(...recorded);
  assert.deepEqual(h.starts, ["--accel", "--accel --light"]);
  assert.deepEqual(h.s.status, { accel: "live", light: "live" });
  assert.deepEqual([h.s.orientation, h.s.tilt, h.s.lux], ["normal", "vertical", 7.7]);
  assert.equal(h.timer, 0);
});

test("off: no process, no timer; turning one of two off leaves the other its process and its last level", () => {
  const h = new Hub();
  assert.equal(h.proc, null);
  h.want("accel", true); h.want("light", true); h.run(0); h.say(...recorded);
  h.want("accel", false);
  assert.equal(h.s.status.light, "live");
  h.run(0);
  assert.equal(h.proc!.args, "--light");
  assert.equal(h.s.lux, 7.7);
  h.say(...recorded);
  assert.equal(h.s.status.light, "live");
  h.want("light", false); h.run(0);
  assert.equal(h.proc, null);
  assert.equal(h.timer, 0);
  assert.deepEqual(h.s.status, { accel: "off", light: "off" });
});

test("the daemon dies and is back: starting, then live, the same process", () => {
  const h = new Hub();
  h.want("accel", true); h.say(...recorded);
  h.say("--- iio-sensor-proxy vanished, waiting for it to appear");
  assert.equal(h.s.status.accel, "starting");
  h.run(2000);
  // back before it has found the sensor.
  h.say("+++ iio-sensor-proxy appeared", "=== No accelerometer");
  assert.equal(h.s.status.accel, "starting");
  h.say("+++ Accelerometer appeared");
  h.run(0);
  h.say("=== Has accelerometer (orientation: left-up, tilt: vertical)");
  assert.equal(h.s.status.accel, "live");
  assert.equal(h.s.orientation, "left-up");
  assert.equal(h.timer, 0);
});

test("the daemon dies for good: failed with the reason, the process gone", () => {
  const h = new Hub();
  h.want("accel", true); h.want("light", true); h.run(0); h.say(...recorded);
  h.say("--- iio-sensor-proxy vanished, waiting for it to appear");
  h.run(sensorsWordMs);
  assert.deepEqual(h.s.status, { accel: "failed", light: "failed" });
  assert.equal(h.s.note.accel, "The sensor service stopped");
  assert.equal(h.proc, null);
  assert.equal(h.timer, 0);
});

test("no daemon, no sensor, not allowed, no binary: each says so, and ends", () => {
  let h = new Hub();
  h.want("accel", true); h.say(recorded[0]!); h.run(sensorsWordMs);
  assert.equal(h.s.note.accel, "The sensor service isn't running");
  assert.equal(h.proc, null);

  h = new Hub();
  h.want("light", true); h.say("=== No ambient light sensor"); h.run(sensorsWordMs);
  assert.equal(h.s.note.light, "No light sensor");
  assert.equal(sensorMissing(h.s, "light"), "No light sensor");
  assert.equal(h.proc, null);

  // refused for one: the other still gets its own process.
  h = new Hub();
  h.want("accel", true); h.want("light", true); h.run(0);
  h.say("** (monitor-sensor:42): WARNING **: 15:00:00.000: Failed to claim accelerometer: GDBus.Error:org.freedesktop.DBus.Error.AccessDenied: Not Authorized: Sensor claim not allowed");
  assert.equal(h.s.note.accel, "Not allowed to read the motion sensor");
  h.run(0);
  assert.equal(h.proc!.args, "--light");
  h.say("=== Has ambient light sensor (value: 3.000000, unit: lux)");
  assert.equal(h.s.status.light, "live");

  h = new Hub();
  h.want("accel", true);
  for (let i = 0; i < sensorsTries; i++) { h.exit(); h.run(5000); }
  assert.equal(h.s.status.accel, "failed");
  assert.equal(h.starts.length, sensorsTries);
  // and can be tried again.
  h.want("accel", false); h.want("accel", true);
  assert.equal(h.s.status.accel, "starting");
  assert.ok(h.proc);
});

test("a process that crashes once a day is always restarted; one that crashes at once isn't", () => {
  const h = new Hub();
  h.want("accel", true);
  for (let day = 0; day < 10; day++) { h.say(...recorded); h.run(86400_000); h.exit(); h.run(5000); }
  assert.notEqual(h.s.status.accel, "failed");
});

test("S7: one long life buys one new count of tries, not one for every crash after it", () => {
  const h = new Hub();
  h.want("accel", true); h.say(...recorded); h.run(60_000);
  const n = h.starts.length;
  for (let i = 0; i < 40 && h.proc; i++) { h.exit(); h.run(5000); }
  assert.equal(h.s.status.accel, "failed");
  assert.equal(h.s.note.accel, "The sensor service stopped");
  assert.equal(h.starts.length - n, sensorsTries - 1);
  // killed for other claims after a long life: that counts too, once.
  const k = new Hub();
  k.want("accel", true); k.say(...recorded); k.exit(); k.run(5000); k.exit(); k.run(5000);
  k.say(...recorded); k.run(60_000);
  k.want("light", true); k.run(0);
  k.exit(); k.run(5000);
  assert.notEqual(k.s.status.accel, "failed");
});

test("S10: a process with other claims has to speak for each of them", () => {
  const h = new Hub();
  h.want("accel", true); h.say(...recorded);
  h.want("light", true); h.run(0);
  h.say("=== Has ambient light sensor (value: 3.000000, unit: lux)");
  assert.deepEqual(h.s.status, { accel: "starting", light: "live" });
  h.run(sensorsWordMs);
  h.run(0);
  assert.equal(h.s.status.accel, "failed");
  assert.equal(h.proc!.args, "--light");
});

test("lines of an older process, and nonsense, change nothing", () => {
  const h = new Hub();
  h.want("light", true); h.say("=== Has ambient light sensor (value: 5.000000, unit: lux)");
  const before = h.s;
  h.feed({ kind: "line", gen: h.s.gen - 1, line: "    Light changed: 900.000000 (lux)", at: 0 });
  h.say("    Light changed: nan (lux)", "    Light changed: -1.0 (lux)", "", "    Accelerometer orientation changed: left-up", "garbage");
  assert.deepEqual(h.s, before);
});

test("the probe: what there is, and no word from the daemon", () => {
  const ask = (text: string): SensorsState => sensorsStep(sensorsInit, { kind: "probe", text }).state;
  assert.equal(sensorMissing(sensorsInit, "accel"), "");
  assert.equal(sensorMissing(ask("b true\nb false\n"), "accel"), "");
  assert.equal(sensorMissing(ask("b true\nb false\n"), "light"), "No light sensor");
  assert.equal(sensorMissing(ask(""), "accel"), "The sensor service isn't running");
});

test("random: never two processes, none for nobody, and starting always ends", () => {
  let seed = 7;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const lines = [...recorded, "--- iio-sensor-proxy vanished, waiting for it to appear", "--- Accelerometer disappeared", "+++ Accelerometer appeared", "--- Light sensor disappeared", "+++ Light sensor appeared", "=== No accelerometer", "=== No ambient light sensor", "x: Failed to claim light sensor: no"];
  for (let run = 0; run < 400; run++) {
    const h = new Hub();
    for (let i = 0; i < 60; i++) {
      const what = r(8);
      if (what === 0) h.want("accel", r(2) === 0);
      else if (what === 1) h.want("light", r(2) === 0);
      else if (what === 2 && h.proc && !h.dying) h.exit();
      else if (what === 3) h.run(r(8000));
      else h.say(lines[r(lines.length)]!);
    }
    h.run(60000);
    for (const k of ["accel", "light"] as const) {
      assert.notEqual(h.s.status[k], "starting");
      assert.equal(h.s.status[k] === "off", !h.s.want[k]);
      if (h.s.status[k] === "live") assert.ok(h.proc!.args.includes(k));
      if (h.s.status[k] === "failed") assert.notEqual(h.s.note[k], "");
    }
    assert.equal(h.timer, 0);
  }
});
