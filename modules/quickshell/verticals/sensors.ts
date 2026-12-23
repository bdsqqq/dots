/**
 * the motion and light sensors, for auto-rotate (rotate.ts) and
 * auto-brightness (ambient.ts): one `monitor-sensor` for both, running only
 * while one of them is on, asking only for what is on. SensorsProvider.qml
 * runs what `sensorsStep` decides.
 *
 * what iio-sensor-proxy 3.9's `monitor-sensor` does, which shapes the checks:
 * - it prints a sensor's state once claimed, then only changes.
 * - it outlives the daemon: it says "vanished", waits, and claims again when
 *   the daemon is back. started without one it waits without an end.
 * - a refused claim is a line on stderr.
 * so "live" takes a sensor's own line, and every wait for one has an end.
 */
export type SensorName = "accel" | "light";
export type SensorStatus = "off" | "starting" | "live" | "failed";
type SensorMap<T> = { readonly accel: T; readonly light: T };
export type SensorsState = {
  readonly want: SensorMap<boolean>;
  readonly status: SensorMap<SensorStatus>;
  /** why a sensor is "failed", or will be if it says no more. */
  readonly note: SensorMap<string>;
  /** whether the machine has one; null: not known. */
  readonly present: SensorMap<boolean | null>;
  /** the daemon was asked what there is, and answered or didn't. */
  readonly probed: boolean;
  /** the arguments of the process there is, "" for none, and which one, counted. */
  readonly args: string;
  readonly gen: number;
  /** that process was told to go; what it still says doesn't count. */
  readonly ending: boolean;
  readonly wait: "" | "word" | "retry";
  readonly tries: number;
  /** when this process last had every wanted sensor live; 0: it hasn't. */
  readonly since: number;
  /** one was live since the control was turned on. */
  readonly seen: boolean;
  readonly orientation: string;
  readonly tilt: string;
  readonly lux: number | null;
};
export type SensorsEvent =
  | { kind: "want"; sensor: SensorName; on: boolean }
  | { kind: "line"; gen: number; line: string; at: number }
  /** the process is gone, or never came to be. */
  | { kind: "exit"; gen: number; at: number }
  | { kind: "timer" }
  /** `sensorsProbe`'s output, "" when it failed. */
  | { kind: "probe"; text: string };
export type SensorsDo = {
  state: SensorsState;
  /** the arguments to start one with, now; "" for no start. */
  start: string;
  kill: boolean;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
};

export const sensorsProbe: readonly string[] = ["busctl", "--timeout=3", "get-property", "net.hadess.SensorProxy", "/net/hadess/SensorProxy", "net.hadess.SensorProxy", "HasAccelerometer", "HasAmbientLight"];
/** for a sensor's first line, and for a daemon that went away to come back. */
export const sensorsWordMs = 6000;
export const sensorsTries = 3;
const sensorsRetryMs = 500;
/** a process that ran this long starts the count of tries over. */
const sensorsSettledMs = 30000;

export const sensorsInit: SensorsState = {
  want: { accel: false, light: false }, status: { accel: "off", light: "off" }, note: { accel: "", light: "" },
  present: { accel: null, light: null }, probed: false, args: "", gen: 0, ending: false, wait: "", tries: 0, since: 0, seen: false,
  orientation: "undefined", tilt: "undefined", lux: null,
};

const sensorNames: readonly SensorName[] = ["accel", "light"];
const sensorWords: SensorMap<string> = { accel: "motion sensor", light: "light sensor" };

export function sensorsStep(before: SensorsState, e: SensorsEvent): SensorsDo {
  const s: { -readonly [K in keyof SensorsState]: SensorsState[K] } = Object.assign({}, before);
  const out: SensorsDo = { state: s, start: "", kill: false, timer: -1 };
  const set = <T>(m: SensorMap<T>, k: SensorName, v: T): SensorMap<T> => ({ accel: k === "accel" ? v : m.accel, light: k === "light" ? v : m.light });
  const wait = (what: SensorsState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const forget = (k: SensorName): void => {
    if (k === "accel") { s.orientation = "undefined"; s.tilt = "undefined"; } else s.lux = null;
  };
  const mark = (k: SensorName, status: SensorStatus, note = ""): void => {
    s.status = set(s.status, k, status);
    s.note = set(s.note, k, note);
    if (status === "off" || status === "failed") forget(k);
  };
  const wanted = (): SensorName[] => sensorNames.filter((k) => s.want[k] && s.status[k] !== "failed");
  const starting = (): boolean => wanted().some((k) => s.status[k] === "starting");
  const start = (): void => {
    s.args = wanted().map((k) => "--" + k).join(" ");
    s.since = 0;
    // what the last process said, this one has to say again.
    for (const k of wanted()) if (s.status[k] === "live") mark(k, "starting");
    s.gen += 1;
    s.ending = false;
    out.start = s.args;
    wait("word", sensorsWordMs);
  };
  const kill = (): void => { s.ending = true; out.kill = true; wait("", 0); };
  /** the process that matches what is wanted now; a new one waits for the old one's exit. */
  const sync = (): void => {
    const args = wanted().map((k) => "--" + k).join(" ");
    if (s.ending) return;
    if (s.args === "") {
      if (args === "") { if (s.wait !== "") wait("", 0); }
      else if (s.wait !== "retry") start();
    } else if (s.args !== args) kill();
    else if (!starting()) {
      if (s.wait !== "") wait("", 0);
    } else if (s.wait === "") wait("word", sensorsWordMs);
  };
  const failAll = (why: string): void => {
    for (const k of wanted()) if (s.status[k] === "starting") mark(k, "failed", s.note[k] || why);
  };
  const serviceNote = (): string => (s.seen ? "The sensor service stopped" : "The sensor service isn't running");

  if (e.kind === "want") {
    if (s.want[e.sensor] === e.on) return out;
    s.want = set(s.want, e.sensor, e.on);
    mark(e.sensor, e.on ? "starting" : "off");
    if (e.on && !s.want[e.sensor === "accel" ? "light" : "accel"]) { s.tries = 0; s.seen = false; }
    sync();
  } else if (e.kind === "probe") {
    const m = /^b (true|false)\s+b (true|false)\s*$/.exec(e.text);
    s.probed = true;
    // no answer says nothing new about a sensor already seen.
    if (m) s.present = { accel: m[1] === "true", light: m[2] === "true" };
  } else if (e.kind === "exit") {
    if (e.gen !== s.gen || s.args === "") return out;
    s.args = "";
    if (s.since > 0 && e.at - s.since > sensorsSettledMs) s.tries = 0;
    s.since = 0;
    if (s.ending) { s.ending = false; sync(); return out; }
    for (const k of wanted()) mark(k, "starting");
    s.tries += 1;
    if (s.tries >= sensorsTries) { failAll(serviceNote()); wait("", 0); }
    else wait("retry", sensorsRetryMs * s.tries);
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "retry") sync();
    else if (was === "word") { failAll(serviceNote()); sync(); }
  } else {
    if (e.gen !== s.gen || s.ending || s.args === "") return out;
    const line = e.line.trim();
    const live = (k: SensorName): boolean => {
      if (!s.want[k] || s.status[k] === "failed") return false;
      const was = starting();
      if (s.status[k] !== "live") { mark(k, "live"); s.present = set(s.present, k, true); }
      if (was && !starting()) { s.since = Math.max(1, e.at); s.seen = true; }
      return true;
    };
    const lux = (value: string, unit: string): void => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) return;
      if (unit !== "lux") { if (s.want.light) mark("light", "failed", "The light sensor doesn't report lux"); }
      else if (live("light")) s.lux = n;
    };
    let m: RegExpExecArray | null;
    if ((m = /^=== Has accelerometer \(orientation: ([a-z-]+)(?:, tilt: ([a-z-]+))?\)$/.exec(line))) {
      if (live("accel")) { s.orientation = m[1]!; s.tilt = m[2] ?? "undefined"; }
    } else if ((m = /^Accelerometer orientation changed: ([a-z-]+)$/.exec(line))) {
      if (live("accel")) s.orientation = m[1]!;
    } else if ((m = /^Tilt changed: ([a-z-]+)$/.exec(line))) {
      if (live("accel")) s.tilt = m[1]!;
    } else if ((m = /^=== Has ambient light sensor \(value: ([0-9.]+), unit: ([a-z]+)\)$/.exec(line))) lux(m[1]!, m[2]!);
    else if ((m = /^Light changed: ([0-9.]+) \(([a-z]+)\)$/.exec(line))) lux(m[1]!, m[2]!);
    else if (line === "=== No accelerometer" || line === "=== No ambient light sensor") {
      const k = line === "=== No accelerometer" ? "accel" : "light";
      // a daemon that just came up may still be looking for it.
      if (s.want[k] && s.status[k] !== "failed") { s.present = set(s.present, k, false); mark(k, "starting", `No ${sensorWords[k]}`); }
    } else if ((m = /^(?:.*)Failed to claim (accelerometer|light sensor): /.exec(line))) {
      const k = m[1] === "accelerometer" ? "accel" : "light";
      if (s.want[k]) mark(k, "failed", `Not allowed to read the ${sensorWords[k]}`);
    } else if (line.indexOf("--- iio-sensor-proxy vanished") === 0) {
      for (const k of wanted()) mark(k, "starting");
    } else if (line === "--- Accelerometer disappeared" || line === "--- Light sensor disappeared") {
      const k = line === "--- Accelerometer disappeared" ? "accel" : "light";
      if (s.want[k] && s.status[k] === "live") mark(k, "starting");
    } else if (line === "+++ Accelerometer appeared" || line === "+++ Light sensor appeared") {
      // it's claimed only at the start of a process.
      if (starting()) { kill(); return out; }
    }
    sync();
  }
  return out;
}

/** what a control sees of its sensor. `missing`: why there's nothing to turn on, "" if there is or it isn't known. */
export function sensorMissing(s: SensorsState, k: SensorName): string {
  if (s.present[k] === false) return `No ${sensorWords[k]}`;
  return s.probed && s.present[k] === null ? "The sensor service isn't running" : "";
}
/** whether to ask again what there is: not while everything is known to be there. */
export const sensorsIncomplete = (s: SensorsState): boolean => s.present.accel !== true || s.present.light !== true;
