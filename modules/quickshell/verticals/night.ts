/**
 * Night Shift: a warm tint on every display, one warmth, no schedule
 * (../docs/CONTROLS-2.md). NightProvider.qml runs `wl-gammarelay-rs` only
 * while on; `nightStep` below decides everything it does.
 *
 * what 1.0.1 of the relay does, which shapes the checks:
 * - a display that refuses gamma is dropped, and the relay stays up. setting
 *   the temperature then still signals the new value, but a read says 6500. so
 *   "on" takes a read of the temperature and a gamma ramp on a screen we have.
 * - a display that appears while others are tinted gets their temperature; one
 *   that appears alone gets 6500. so every new ramp sets the temperature again.
 * - `watch` beside another instance only follows it, and never exits.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { Call, Face, Op, RangeControl, Row, Section, Vertical } from "./vertical.ts";

const nightMin = 10;
const nightDefault = 50;
const nightNeutral = 6500;
const nightWarmest = 2700;

/** 10–100% warmth → 6120–2700 K. */
export function nightKelvin(warmth: number): number {
  return Math.round(nightNeutral - ((nightNeutral - nightWarmest) * warmth) / 100);
}

// ---- the relay's output, stdout and stderr in one stream.

export type NightRelay = {
  /** wl_output global → its connector, and whether it has a gamma ramp. */
  readonly outputs: { readonly [global: string]: { readonly name: string; readonly ramp: boolean } };
  readonly spoke: boolean;
  /** it follows somebody else's relay. */
  readonly foreign: boolean;
  /** the compositor has no gamma control. */
  readonly unsupported: boolean;
};
export const nightRelayEmpty: NightRelay = { outputs: {}, spoke: false, foreign: false, unsupported: false };

type NightLine = { relay: NightRelay; ramp?: boolean; refused?: boolean; kelvin?: number };

export function nightLine(relay: NightRelay, line: string): NightLine {
  const put = (id: string, change: { name?: string; ramp?: boolean } | null): NightRelay => {
    const outputs: Record<string, { name: string; ramp: boolean }> = Object.assign({}, relay.outputs);
    if (change === null) delete outputs[id];
    else outputs[id] = Object.assign({ name: "", ramp: false }, outputs[id], change);
    return Object.assign({}, relay, { outputs, spoke: true });
  };
  let m = /^T(\d+)$/.exec(line);
  // our own relay names its displays before its first temperature.
  if (m) return { relay: relay.spoke ? relay : Object.assign({}, relay, { spoke: true, foreign: true }), kelvin: Number(m[1]) };
  m = /^New output: (\d+)$/.exec(line);
  if (m) return { relay: put(m[1]!, {}) };
  m = /^Output (\d+): ramp_size = (\d+)$/.exec(line);
  if (m) return { relay: put(m[1]!, { ramp: m[2] !== "0" }), ramp: true };
  m = /^Output (\d+): name = "(.*)"$/.exec(line);
  if (m) return { relay: put(m[1]!, { name: m[2]! }) };
  m = /^Output (\d+): gamma_control::Event::Failed$/.exec(line);
  if (m) return { relay: put(m[1]!, null), refused: true };
  m = /^Output (\d+) removed$/.exec(line);
  if (m) return { relay: put(m[1]!, null) };
  if (line.indexOf("does not implement the wlr-gamma-control") >= 0) return { relay: Object.assign({}, relay, { unsupported: true }) };
  return { relay };
}

/** the screens without a gamma ramp. */
function nightMissing(relay: NightRelay, screens: readonly string[]): string[] {
  const lit = Object.keys(relay.outputs).map((k) => relay.outputs[k]!).filter((o) => o.ramp).map((o) => o.name);
  return screens.filter((s) => lit.indexOf(s) < 0);
}

// ---- the machine.

export type NightState = {
  readonly phase: "off" | "starting" | "on" | "stopping";
  /** the warmth shown and saved; `want` is the one being applied. */
  readonly warmth: number;
  readonly want: number;
  /** last temperature read back; 0: none since the last change. */
  readonly kelvin: number;
  readonly relay: NightRelay;
  readonly screens: readonly string[];
  /** a relay process exists. */
  readonly alive: boolean;
  readonly tries: number;
  /** what the running timer is for. "screen": starts once there is one, no timer. */
  readonly wait: "" | "attempt" | "retry" | "loss" | "forget" | "screen";
  readonly request: string;
  readonly note: string;
  /** the note already went out as a request's failure. */
  readonly told: boolean;
  readonly unsupported: boolean;
};
export type NightEvent =
  | { kind: "restore"; saved: unknown }
  | { kind: "enable"; request: string; on: boolean }
  | { kind: "warm"; request: string; percent: number }
  | { kind: "screens"; names: readonly string[] }
  | { kind: "line"; line: string }
  | { kind: "read"; kelvin: number }
  | { kind: "exit" }
  | { kind: "timer" };
export type NightDo = {
  state: NightState;
  /** the relay should be running. */
  run: boolean;
  /** set this temperature and read it back; 0: nothing. */
  apply: number;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
  save: { on?: boolean; warmth?: number } | null;
  /** a request to fail. */
  failed: string;
};

export const nightTries = 3;
export const nightAttemptMs = 4000;
const nightRetryMs = 500;
/** a relay that dies with the whole session must not be saved as off: by then we're gone too. */
const nightForgetMs = 1000;

export const nightInit: NightState = {
  phase: "off", warmth: nightDefault, want: nightDefault, kelvin: 0, relay: nightRelayEmpty, screens: [], alive: false,
  tries: 0, wait: "", request: "", note: "", told: false, unsupported: false,
};

const nightWarmth = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= nightMin && raw <= 100 ? Math.round(raw) : undefined;

export function nightStep(before: NightState, e: NightEvent): NightDo {
  const s: { -readonly [K in keyof NightState]: NightState[K] } = Object.assign({}, before);
  const out: NightDo = { state: s, run: false, apply: 0, timer: -1, save: null, failed: "" };

  const wait = (what: NightState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const start = (): void => {
    s.phase = "starting"; s.relay = nightRelayEmpty; s.kelvin = 0; s.alive = true;
    wait("attempt", nightAttemptMs);
  };
  const apply = (): void => { s.kelvin = 0; out.apply = nightKelvin(s.want); };
  const giveUp = (note: string): void => {
    s.phase = s.alive ? "stopping" : "off";
    s.note = note; s.told = s.request !== "";
    s.want = s.warmth;
    out.failed = s.request; s.request = "";
    wait("forget", nightForgetMs);
  };
  const attemptFailed = (note: string): void => {
    s.tries += 1;
    if (s.unsupported || s.tries >= nightTries) giveUp(note);
    else wait("retry", nightRetryMs);
  };
  // on = the temperature reads back, and a screen shows it (or there's none to show it).
  const check = (): void => {
    if (s.phase !== "on" && !(s.phase === "starting" && s.wait === "attempt")) return;
    const missing = nightMissing(s.relay, s.screens);
    const shown = s.screens.length === 0 ? s.phase === "on" : missing.length < s.screens.length && s.kelvin === nightKelvin(s.want);
    if (shown) {
      if (s.phase === "starting" || s.warmth !== s.want) out.save = { on: true, warmth: s.want };
      s.phase = "on"; s.warmth = s.want; s.note = ""; s.told = false; s.request = "";
      if (s.wait !== "") wait("", 0);
    } else if (s.phase === "on" && s.wait === "") wait("loss", nightAttemptMs);
  };

  if (e.kind === "restore") {
    const saved = isRecord(e.saved) ? e.saved : {};
    s.warmth = s.want = nightWarmth(saved["warmth"]) ?? nightDefault;
    if (saved["on"] === true) {
      if (s.screens.length > 0) start();
      else { s.phase = "starting"; s.wait = "screen"; }
    }
  } else if (e.kind === "enable") {
    s.request = e.request; s.note = ""; s.told = false; s.tries = 0;
    if (e.on && s.phase === "off") start();
    // still going away: start over once it's gone.
    else if (e.on && s.phase === "stopping") { s.phase = "starting"; wait("retry", nightRetryMs); }
    else if (!e.on) {
      s.request = ""; s.want = s.warmth;
      s.phase = s.alive ? "stopping" : "off";
      wait("", 0);
      out.save = { on: false };
    }
  } else if (e.kind === "warm") {
    s.want = e.percent;
    if (s.phase === "on") { s.request = e.request; apply(); check(); }
    else {
      s.warmth = e.percent;
      out.save = { warmth: e.percent };
      if (s.phase === "starting" && s.wait === "attempt") apply();
    }
  } else if (e.kind === "screens") {
    s.screens = e.names;
    if (s.phase === "starting" && s.wait === "screen" && e.names.length > 0) start();
    else check();
  } else if (e.kind === "line" && (s.phase === "starting" || s.phase === "on")) {
    const got = nightLine(s.relay, e.line);
    s.relay = got.relay;
    if (got.relay.unsupported) { s.unsupported = true; giveUp("Not supported here"); }
    else if (s.phase === "starting" && s.wait !== "attempt") { /* a relay on its way out */ }
    else if (got.relay.foreign) attemptFailed("Another app is tinting the screen");
    else if (s.phase === "starting" && got.refused && Object.keys(got.relay.outputs).length === 0) attemptFailed("The screen refused the tint");
    else {
      // somebody else wrote to our relay, or a display just got its ramp.
      if (got.ramp || (s.phase === "on" && got.kelvin !== undefined && got.kelvin !== nightKelvin(s.want))) apply();
      check();
    }
  } else if (e.kind === "read") {
    s.kelvin = e.kelvin;
    check();
  } else if (e.kind === "exit") {
    s.alive = false; s.relay = nightRelayEmpty; s.kelvin = 0;
    if (s.phase === "stopping") s.phase = "off";
    else if (s.phase === "on") giveUp("Night Shift stopped");
    else if (s.phase === "starting" && s.wait === "attempt") attemptFailed("Night Shift couldn't start");
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "attempt") attemptFailed("The screen refused the tint");
    else if (was === "retry") { if (s.alive) wait("retry", nightRetryMs); else start(); }
    else if (was === "loss") giveUp("The screen dropped the tint");
    else if (was === "forget") out.save = { on: false };
  }
  out.run = s.phase === "on" || (s.phase === "starting" && s.wait === "attempt");
  return out;
}

// ---- the vertical.

export type NightReadback = { unsupported: boolean; on: boolean; busy: boolean; warmth: number; kelvin: number; missing: readonly string[]; note: string; told: boolean };
export type Night = NightReadback;
export type NightOps = { setEnabled: boolean; setWarmth: number };

export function nightReadback(s: NightState): NightReadback {
  const on = s.phase === "on" || (s.phase === "stopping" && s.note === "");
  return {
    unsupported: s.unsupported, on, busy: s.phase === "starting" || s.phase === "stopping", warmth: s.warmth, kelvin: on ? s.kelvin : 0,
    missing: s.phase === "on" ? nightMissing(s.relay, s.screens) : [], note: s.note, told: s.told,
  };
}

const nightEnable: Op<boolean, Night> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (on, s) => s.on === on && !s.busy,
  settle: (on, s) => (s.on === on && !s.busy ? "applied" : "pending"),
  // every attempt running out of time, and the pauses between.
  timeoutMs: nightTries * (nightAttemptMs + 2 * nightRetryMs),
};
const nightSetWarmth: Op<number, Night> = {
  parse: nightWarmth,
  noop: (p, s) => s.warmth === p,
  settle: (p, s) => (s.warmth === p ? "applied" : "pending"),
  timeoutMs: nightAttemptMs + 1000,
};

const nightPower = (on: boolean): Call<NightOps> => ({ op: "setEnabled", input: on });
const nightRange = (s: Night): RangeControl<NightOps> => ({
  percent: s.warmth, min: nightMin, max: 100, change: (p) => ({ op: "setWarmth", input: clampPercent(p, nightMin) }),
});

function nightSections(s: Night): Section<NightOps>[] {
  const rows: Row<NightOps>[] = [{ key: "warmth", kind: "range", label: "Warmth", detail: `${s.warmth}%`, control: nightRange(s) }];
  for (const name of s.missing) rows.push({ key: `missing:${name}`, kind: "status", label: name, detail: "Can't be tinted" });
  if (s.note !== "" && !s.told) rows.push({ key: "note", kind: "status", label: s.note });
  return [
    { title: "Night Shift", rows: [{ key: "power", kind: "toggle", label: "Night Shift", checked: s.on, action: nightPower(!s.on) }] },
    { title: "Warmth", rows },
  ];
}

const nightInvoke = (op: string, input: string): readonly string[] => ["qs", "ipc", "call", "controls", "invoke", "night", op, input];

export const night = {
  id: "night",
  title: "Night Shift",
  symbol: "sun.horizon",
  keywords: ["night shift", "night light", "warm", "blue light", "color temperature", "tint"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: nightEnable, setWarmth: nightSetWarmth },
  adopt: (raw) => {
    if (!isRecord(raw)) return undefined;
    return raw["unsupported"] === true ? { unavailable: "Not supported here" } : { state: raw as Night };
  },
  publish: (s: Night) => ({ on: s.on, busy: s.busy, warmth: s.warmth, kelvin: s.kelvin, missing: s.missing, note: s.note }),
  face: (s: Night): Face => ({
    symbol: s.on ? "sun.horizon.fill" : "sun.horizon",
    summary: s.on ? `${s.warmth}% warm` : s.busy ? "Turning on" : s.note !== "" ? s.note : "Off",
  }),
  toggle: (s: Night) => ({ on: s.on, change: nightPower }),
  explain: (_op, reason, s) => (reason !== "driver" ? undefined : s === undefined ? "Not supported here" : s.note !== "" ? s.note : undefined),
  sections: nightSections,
  commands: [
    { id: "night-on", kind: "run", title: "turn on night shift", icon: "sun.horizon.fill", tags: ["display"], keywords: ["night light", "warm", "blue light"], steps: [nightInvoke("setEnabled", "true")] },
    { id: "night-off", kind: "run", title: "turn off night shift", icon: "sun.horizon", tags: ["display"], keywords: ["night light", "warm", "blue light"], steps: [nightInvoke("setEnabled", "false")] },
    { id: "night-warmth", kind: "percent", title: "night shift warmth", icon: "sun.horizon.fill", tags: ["display"], keywords: ["color temperature", "tint"], min: nightMin, max: 100, presets: [25, 50, 75, 100], steps: [nightInvoke("setWarmth", "{percent}")] },
  ],
} satisfies Vertical<Night, NightOps>;
