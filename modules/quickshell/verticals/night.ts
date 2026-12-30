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
 * - `watch` beside another instance only follows it, and never exits. it asks
 *   for the bus name before it says anything, so from its first line on, the
 *   name's owner is our process or somebody else's.
 */
import { clampPercent, isRecord } from "./ids.ts";
import type { OpCall } from "../launcher/results.ts";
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
  /** the compositor has no gamma control. */
  readonly unsupported: boolean;
};
export const nightRelayEmpty: NightRelay = { outputs: {}, spoke: false, unsupported: false };

type NightLine = { relay: NightRelay; ramp?: boolean; refused?: boolean; kelvin?: number };

export function nightLine(relay: NightRelay, line: string): NightLine {
  const put = (id: string, change: { name?: string; ramp?: boolean } | null): NightRelay => {
    const outputs: Record<string, { name: string; ramp: boolean }> = Object.assign({}, relay.outputs);
    if (change === null) delete outputs[id];
    else outputs[id] = Object.assign({ name: "", ramp: false }, outputs[id], change);
    return Object.assign({}, relay, { outputs, spoke: true });
  };
  let m = /^T(\d+)$/.exec(line);
  if (m) return { relay: Object.assign({}, relay, { spoke: true }), kelvin: Number(m[1]) };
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
  /**
   * our relay process: none, not proven to tint yet, proven, told to go. there
   * is one exactly while this isn't "off".
   */
  readonly phase: "off" | "starting" | "confirmed" | "stopping";
  /** which process that is, counted; lines and exits of an older one don't count. */
  readonly gen: number;
  /** its own bus name (":1.42"), once the bus says that's our process. every write goes there. */
  readonly bus: string;
  /** the one bus call whose answer still counts; 0: none. */
  readonly ask: number;
  readonly asked: number;
  /** what it should end up as, whatever the process is doing now. */
  readonly wanted: boolean;
  /** stopping a relay that was confirmed: its tint is there until it's gone. */
  readonly leaving: boolean;
  /** the warmth shown and saved; `want` is the one being applied. */
  readonly warmth: number;
  readonly want: number;
  /** last temperature read back; 0: none since the last change. */
  readonly kelvin: number;
  readonly relay: NightRelay;
  readonly screens: readonly string[];
  readonly tries: number;
  /** when we last put back a temperature somebody else wrote, no older than `nightFixWindowMs`. */
  readonly fixes: readonly number[];
  /** what the one timer is for. "screen": starts once there is one, no timer. */
  readonly wait: "" | "attempt" | "retry" | "loss" | "forget" | "term" | "kill" | "screen";
  /** it gave up by itself: save that once we outlive the relay. */
  readonly forget: boolean;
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
  /** `at`: ms, on any clock. */
  | { kind: "line"; gen: number; line: string; at: number }
  /** a call's output; `child` is the pid of our relay. */
  | { kind: "reply"; ask: number; text: string; child: number }
  /** the process is gone, or never came to be. */
  | { kind: "exit"; gen: number }
  | { kind: "timer" };
/** bus "": who owns rs.wl-gammarelay, and its pid. else: set this temperature there and read it back. */
export type NightCall = { ask: number; bus: string; kelvin: number };
export function nightCommand(c: NightCall): string[] {
  const bus = "busctl --user --timeout=2";
  const ask = `${bus} call org.freedesktop.DBus / org.freedesktop.DBus`;
  const temperature = '"$1" / rs.wl.gammarelay Temperature';
  return c.bus === ""
    ? ["sh", "-c", `own=$(${ask} GetNameOwner s rs.wl-gammarelay | cut -d'"' -f2) && [ -n "$own" ] && echo "$own" && ${ask} GetConnectionUnixProcessID s "$own"`]
    // set, then read: the relay signals a new temperature even when no display took it.
    : ["sh", "-c", `${bus} set-property ${temperature} q "$2" && ${bus} get-property ${temperature}`, "sh", c.bus, String(c.kelvin)];
}
export type NightDo = {
  state: NightState;
  /** the relay should be running; false: ask it to end. */
  run: boolean;
  /** it didn't end when asked: kill it. */
  kill: boolean;
  /** replaces any call not made yet. */
  call: NightCall | null;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
  save: { on?: boolean; warmth?: number } | null;
  /** a request to fail. */
  failed: string;
};

export const nightTries = 3;
export const nightAttemptMs = 4000;
const nightRetryMs = 500;
/** to end after being asked, and again after being killed. */
export const nightStopMs = 1000;
/** a relay that dies with the whole session must not be saved as off: by then we're gone too. */
const nightForgetMs = 1000;
/** another program's writes put back within any such window; one more and Night Shift stops. */
export const nightFixes = 5;
export const nightFixWindowMs = 30000;

export const nightInit: NightState = {
  phase: "off", gen: 0, bus: "", ask: 0, asked: 0, wanted: false, leaving: false,
  warmth: nightDefault, want: nightDefault, kelvin: 0, relay: nightRelayEmpty, screens: [],
  tries: 0, fixes: [], wait: "", forget: false, request: "", note: "", told: false, unsupported: false,
};

const nightWarmth = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= nightMin && raw <= 100 ? Math.round(raw) : undefined;

/** the last temperature read is the one wanted, and a screen shows it. */
const nightShown = (s: NightState): boolean =>
  s.kelvin === nightKelvin(s.want) && nightMissing(s.relay, s.screens).length < s.screens.length;

export function nightStep(before: NightState, e: NightEvent): NightDo {
  const s: { -readonly [K in keyof NightState]: NightState[K] } = Object.assign({}, before);
  const out: NightDo = { state: s, run: false, kill: false, call: null, timer: -1, save: null, failed: "" };

  const wait = (what: NightState["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  const call = (bus: string, kelvin: number): void => {
    s.ask = s.asked = s.asked + 1;
    out.call = { ask: s.ask, bus, kelvin };
  };
  const start = (): void => {
    s.phase = "starting"; s.gen += 1; s.relay = nightRelayEmpty; s.kelvin = 0; s.fixes = [];
    wait("attempt", nightAttemptMs);
  };
  const stop = (leaving: boolean): void => {
    s.phase = "stopping"; s.leaving = leaving; s.bus = ""; s.ask = 0;
    wait("term", nightStopMs);
  };
  const kill = (): void => { out.kill = true; wait("kill", nightStopMs); };
  const ramped = (): boolean => Object.keys(s.relay.outputs).some((k) => s.relay.outputs[k]!.ramp);
  // a display takes a temperature only once it has a ramp; until the relay is
  // proven ours there's nowhere to send it. either one arriving comes back here.
  const apply = (): void => {
    if (s.bus === "" || (s.phase === "starting" && !ramped())) return;
    s.kelvin = 0;
    call(s.bus, nightKelvin(s.want));
  };
  const giveUp = (note: string): void => {
    s.wanted = false; s.forget = true;
    s.note = note; s.told = s.request !== "";
    s.want = s.warmth;
    out.failed = s.request; s.request = "";
    if (s.phase === "off") wait("forget", nightForgetMs);
    else stop(false);
  };
  const attemptFailed = (note: string): void => {
    s.tries += 1;
    if (s.tries >= nightTries) giveUp(note);
    else if (s.phase === "off") wait("retry", nightRetryMs);
    else stop(false);
  };
  // with every screen gone there's nothing to confirm on: it stays pending,
  // without a timer, until one is back.
  const check = (): void => {
    if (s.phase !== "starting" && s.phase !== "confirmed") return;
    if (nightShown(s)) {
      if (s.phase === "starting" || s.warmth !== s.want) out.save = { on: true, warmth: s.want };
      s.phase = "confirmed"; s.warmth = s.want; s.note = ""; s.told = false; s.request = "";
      if (s.wait !== "") wait("", 0);
    } else if (s.phase === "confirmed") {
      if (s.screens.length === 0) { if (s.wait !== "") wait("", 0); }
      else if (s.wait === "") wait("loss", nightAttemptMs);
    }
  };

  if (e.kind === "restore") {
    const saved = isRecord(e.saved) ? e.saved : {};
    s.warmth = s.want = nightWarmth(saved["warmth"]) ?? nightDefault;
    if (saved["on"] === true) {
      s.wanted = true;
      if (s.screens.length > 0) start();
      else s.wait = "screen";
    }
  } else if (e.kind === "enable") {
    s.wanted = e.on; s.request = e.request; s.note = ""; s.told = false; s.forget = false; s.tries = 0;
    if (!e.on) out.save = { on: false, warmth: s.want };
    if (s.phase === "stopping") {
      // it wouldn't die the last time.
      if (s.wait === "") kill();
    } else if (e.on) {
      if (s.phase === "off") start();
      else check();
    } else if (s.phase === "off") { s.request = ""; wait("", 0); }
    else stop(s.phase === "confirmed");
  } else if (e.kind === "warm") {
    s.want = e.percent;
    if (s.phase === "confirmed") { s.request = e.request; apply(); check(); }
    else {
      out.save = { warmth: e.percent };
      // a relay on its way out may still show the old one.
      if (s.phase !== "stopping") s.warmth = e.percent;
      apply();
    }
  } else if (e.kind === "screens") {
    s.screens = e.names;
    if (s.wait === "screen" && e.names.length > 0) start();
    else check();
  } else if (e.kind === "line") {
    const live = s.phase === "starting" || s.phase === "confirmed";
    // the reason it ended can come after the end.
    if (e.gen === s.gen && (live || (s.phase === "off" && s.wanted))) {
      const got = nightLine(s.relay, e.line);
      const first = got.relay.spoke && !s.relay.spoke;
      if (got.relay.unsupported) { s.unsupported = true; giveUp("Not supported here"); }
      else if (live) {
        s.relay = got.relay;
        if (!ramped()) s.kelvin = 0;
        const theirs = s.bus !== "" && got.kelvin !== undefined && got.kelvin !== nightKelvin(s.want);
        if (theirs) s.fixes = s.fixes.filter((t) => t <= e.at && e.at - t < nightFixWindowMs).concat([e.at]);
        if (first) call("", 0);
        if (s.phase === "starting" && got.refused && Object.keys(got.relay.outputs).length === 0) attemptFailed("The screen refused the tint");
        else if (s.fixes.length > nightFixes) giveUp("Another app is changing the screen colour");
        else {
          // a display just got its ramp, or somebody else wrote to our relay:
          // an answer still on its way may be from before that.
          if (got.ramp || theirs) apply();
          check();
        }
      }
    }
  } else if (e.kind === "reply") {
    if (e.ask === s.ask && s.ask !== 0) {
      s.ask = 0;
      if (s.bus === "") {
        const m = /^(:\S+)\s+u (\d+)\s*$/.exec(e.text);
        if (m === null) attemptFailed("Night Shift couldn't start");
        else if (Number(m[2]) !== e.child) attemptFailed("Another app is tinting the screen");
        else { s.bus = m[1]!; apply(); }
      } else {
        const m = /^q (\d+)\s*$/.exec(e.text);
        s.kelvin = m === null ? 0 : Number(m[1]);
        check();
      }
    }
  } else if (e.kind === "exit") {
    if (e.gen === s.gen && s.phase !== "off") {
      const was = s.phase;
      s.phase = "off"; s.bus = ""; s.ask = 0; s.relay = nightRelayEmpty; s.kelvin = 0; s.leaving = false;
      if (was === "confirmed") giveUp("Night Shift stopped");
      else if (was === "starting") attemptFailed("Night Shift couldn't start");
      else {
        s.warmth = s.want;
        if (s.wanted) wait("retry", nightRetryMs);
        else {
          s.request = "";
          if (s.forget) wait("forget", nightForgetMs);
          else { wait("", 0); s.note = ""; }
        }
      }
    }
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "attempt") attemptFailed("The screen refused the tint");
    else if (was === "retry") start();
    else if (was === "loss") giveUp("The screen dropped the tint");
    else if (was === "forget") { s.forget = false; out.save = { on: false }; }
    else if (was === "term") kill();
    else if (was === "kill") {
      // nothing left to try: say so, and wait for its exit without a timer.
      s.wanted = false; s.forget = false; s.note = "Night Shift won't stop"; s.told = s.request !== "";
      out.failed = s.request; s.request = "";
      out.save = { on: false };
    }
  }
  out.run = s.phase === "starting" || s.phase === "confirmed";
  return out;
}

// ---- the vertical.

/** `on` with `busy`: it was confirmed, and now it's going, or being confirmed again. */
export type NightReadback = { unsupported: boolean; on: boolean; busy: boolean; wanted: boolean; warmth: number; kelvin: number; missing: readonly string[]; note: string; told: boolean };
export type Night = NightReadback;
export type NightOps = { setEnabled: boolean; setWarmth: number };

export function nightReadback(s: NightState): NightReadback {
  const on = s.phase === "confirmed" || s.leaving;
  const busy = s.phase === "starting" || s.phase === "stopping" || (s.phase === "off" && s.wanted)
    || (s.phase === "confirmed" && !nightShown(s));
  return {
    unsupported: s.unsupported, on, busy, wanted: s.wanted, warmth: s.warmth, kelvin: on ? s.kelvin : 0,
    missing: s.phase === "confirmed" ? nightMissing(s.relay, s.screens) : [], note: s.note, told: s.told,
  };
}

const nightEnable: Op<boolean, Night> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (on, s) => s.on === on && !s.busy,
  settle: (on, s) => (s.on === on && !s.busy ? "applied" : "pending"),
  // the last relay going, then every attempt running out of time, its relay killed, and the pauses between.
  timeoutMs: 2 * nightStopMs + nightTries * (nightRetryMs + nightAttemptMs + 2 * nightStopMs),
};
const nightSetWarmth: Op<number, Night> = {
  parse: nightWarmth,
  // off, it's only a setting; on, the screen has to show it.
  noop: (p, s) => s.warmth === p && !(s.on && s.busy),
  settle: (p, s) => (s.warmth === p && !(s.on && s.busy) ? "applied" : "pending"),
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

const nightInvoke = (op: keyof NightOps, input: unknown): OpCall => ({ vertical: "night", op, input });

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
    // a note is why it failed, also while a relay that won't end is still there.
    summary: s.note !== "" ? s.note : s.busy ? (s.wanted ? "Turning on" : "Turning off") : s.on ? `${s.warmth}% warm` : "Off",
  }),
  toggle: (s: Night) => ({ on: s.on, change: nightPower }),
  explain: (_op, reason, s) => (reason !== "driver" ? undefined : s === undefined ? "Not supported here" : s.note !== "" ? s.note : undefined),
  sections: nightSections,
  commands: [
    { id: "night-on", kind: "run", title: "turn on night shift", icon: "sun.horizon.fill", tags: ["display"], keywords: ["night light", "warm", "blue light"], steps: [nightInvoke("setEnabled", true)] },
    { id: "night-off", kind: "run", title: "turn off night shift", icon: "sun.horizon", tags: ["display"], keywords: ["night light", "warm", "blue light"], steps: [nightInvoke("setEnabled", false)] },
    { id: "night-warmth", kind: "percent", title: "night shift warmth", icon: "sun.horizon.fill", tags: ["display"], keywords: ["color temperature", "tint"], min: nightMin, max: 100, presets: [25, 50, 75, 100], steps: [nightInvoke("setWarmth", null)] },
  ],
} satisfies Vertical<Night, NightOps>;
