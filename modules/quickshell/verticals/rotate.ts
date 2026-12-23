/**
 * Auto-Rotate: turns the built-in panel the way it is held. `rotateStep` says
 * which way that is; the turn itself is an "auto" job on the displays queue
 * (displays.ts ctlStep), so nothing here talks to niri.
 *
 * - a way counts once it held for `rotateSettleMs` and the device isn't lying
 *   flat, where gravity says nothing about it.
 * - paused while a game or a fullscreen window is focused; it keeps listening,
 *   and turns to the way it is held once that's over.
 * - an orientation picked by hand turns it off.
 * - a sensor that fails turns it off with the reason. that isn't saved: the
 *   next start of the shell tries again.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Row, Section, Vertical } from "./vertical.ts";
import type { SensorStatus } from "./sensors.ts";
import type { Transform } from "./displays.ts";

/**
 * which edge is up, in iio-sensor-proxy's words → niri's transform (counter-
 * clockwise). THE one place to change if a side turns the wrong way: which
 * edge the sensor calls "left" depends on how it is mounted.
 */
export const rotateTable: Readonly<Record<string, Transform>> = {
  normal: "normal",
  "left-up": "90",
  "bottom-up": "180",
  "right-up": "270",
};
export const rotateSettleMs = 700;
const rotateFlat: readonly string[] = ["face-up", "face-down"];

/** why it isn't turning although it is on; "wait": niri hasn't said what is focused. */
export type RotateHold = "" | "game" | "fullscreen" | "wait";
/** the built-in panel: "" while the displays haven't been read. */
export type RotatePanel = "" | "on" | "off" | "none";
export type RotateState = {
  readonly wanted: boolean;
  readonly status: SensorStatus;
  readonly orientation: string;
  readonly tilt: string;
  /** the way it is held, once settled; and the one still settling. */
  readonly to: Transform | null;
  readonly next: Transform | null;
  readonly hold: RotateHold;
  readonly panel: RotatePanel;
  readonly request: string;
  readonly note: string;
  /** the note already went out as a request's failure. */
  readonly told: boolean;
};
export type RotateEvent =
  | { kind: "restore"; saved: unknown }
  | { kind: "enable"; request: string; on: boolean }
  | { kind: "sensor"; status: SensorStatus; note: string; orientation: string; tilt: string }
  | { kind: "hold"; hold: RotateHold }
  | { kind: "panel"; panel: RotatePanel }
  /** from the displays queue: an orientation picked by hand; a turn that didn't take. */
  | { kind: "picked" }
  | { kind: "stuck" }
  | { kind: "timer" };
export type RotateDo = {
  state: RotateState;
  timer: number;
  save: { on: boolean } | null;
  failed: string;
};

export const rotateInit: RotateState = {
  wanted: false, status: "off", orientation: "undefined", tilt: "undefined", to: null, next: null,
  hold: "wait", panel: "", request: "", note: "", told: false,
};

export function rotateStep(before: RotateState, e: RotateEvent): RotateDo {
  const s: { -readonly [K in keyof RotateState]: RotateState[K] } = Object.assign({}, before);
  const out: RotateDo = { state: s, timer: -1, save: null, failed: "" };
  const settle = (next: Transform | null): void => {
    if (next === s.next) return;
    s.next = next;
    out.timer = next === null ? 0 : rotateSettleMs;
  };
  const stop = (note: string): void => {
    s.wanted = false; s.status = "off"; s.orientation = "undefined"; s.tilt = "undefined"; s.to = null;
    settle(null);
    s.note = note; s.told = s.request !== "" && note !== "";
    if (note !== "") out.failed = s.request;
    s.request = "";
  };
  if (e.kind === "restore") s.wanted = isRecord(e.saved) && e.saved["on"] === true;
  else if (e.kind === "enable") {
    out.save = { on: e.on };
    if (e.on) { s.wanted = true; s.request = e.request; s.note = ""; s.told = false; }
    else { s.request = ""; stop(""); }
  } else if (e.kind === "sensor") {
    if (!s.wanted) return out;
    if (e.status === "failed") { stop(e.note); return out; }
    s.status = e.status; s.orientation = e.orientation; s.tilt = e.tilt;
    if (e.status === "live") s.request = "";
    const way = e.status === "live" && rotateFlat.indexOf(e.tilt) < 0 ? rotateTable[e.orientation] ?? null : null;
    settle(way === s.to ? null : way);
  } else if (e.kind === "hold") s.hold = e.hold;
  else if (e.kind === "panel") s.panel = e.panel;
  else if (e.kind === "picked") {
    if (!s.wanted) return out;
    out.save = { on: false };
    s.request = "";
    stop("Turned off: you picked an orientation");
    s.told = false;
  } else if (e.kind === "stuck") { if (s.wanted) s.note = "The screen didn't turn"; }
  else if (s.next !== null) { s.to = s.next; s.next = null; s.note = ""; }
  return out;
}

/** what the displays queue is to hold the panel at; `to` null: leave it as it is. */
export function rotateAsk(s: RotateState): { on: boolean; to: Transform | null } {
  return { on: s.wanted, to: s.wanted && s.status === "live" && s.hold === "" ? s.to : null };
}

// ---- the vertical.

export type RotateReadback = { missing: string; on: boolean; busy: boolean; paused: string; note: string; told: boolean };
export type Rotate = RotateReadback;
export type RotateOps = { setEnabled: boolean };

/** `missing`: why there's no sensor to use (sensors.ts sensorMissing). */
export function rotateReadback(s: RotateState, missing: string): RotateReadback {
  const on = s.wanted && s.status === "live";
  const paused = s.hold === "game" ? "Paused: game open" : s.hold === "fullscreen" ? "Paused: full screen" : s.panel === "off" ? "Paused: built-in display off" : "";
  return {
    missing: s.panel === "none" ? "No built-in display" : s.wanted || s.note !== "" ? "" : missing,
    on, busy: s.wanted && !on, paused: on ? paused : "", note: s.note, told: s.told,
  };
}

const rotateEnable: Op<boolean, Rotate> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (on, s) => s.on === on && !s.busy,
  settle: (on, s) => (s.on === on && !s.busy ? "applied" : "pending"),
  // sensors.ts gives up well before.
  timeoutMs: 25000,
};
const rotatePower = (on: boolean): Call<RotateOps> => ({ op: "setEnabled", input: on });
const rotateInvoke = (input: string): readonly string[] => ["qs", "ipc", "call", "controls", "invoke", "rotate", "setEnabled", input];

export const rotate = {
  id: "rotate",
  title: "Auto-Rotate",
  symbol: "lock.rotation",
  keywords: ["rotate", "rotation", "orientation", "portrait", "landscape", "auto-rotate"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: rotateEnable },
  adopt: (raw) => {
    if (!isRecord(raw)) return undefined;
    const r = raw as RotateReadback;
    return r.missing !== "" ? { unavailable: r.missing } : { state: r };
  },
  publish: (s: Rotate) => ({ on: s.on, busy: s.busy, paused: s.paused, note: s.note }),
  face: (s: Rotate): Face => ({
    symbol: s.on ? "lock.open.rotation" : "lock.rotation",
    summary: s.note !== "" ? s.note : s.busy ? "Turning on" : !s.on ? "Off" : s.paused !== "" ? s.paused : "On",
  }),
  toggle: (s: Rotate) => ({ on: s.on, pending: s.busy, change: rotatePower }),
  explain: (_op, reason, s) => (reason === "driver" && s !== undefined && s.note !== "" ? s.note : undefined),
  sections: (s: Rotate): readonly Section<RotateOps>[] => {
    const now: Row<RotateOps> = { key: "now", kind: "status", label: "", detail: s.note !== "" && !s.told ? s.note : s.on ? (s.paused !== "" ? s.paused : "Turns the built-in display") : "The screen stays as it is" };
    return [
      { title: "Auto-Rotate", rows: [{ key: "power", kind: "toggle", label: "Auto-Rotate", checked: s.on, action: rotatePower(!s.on) }] },
      { title: "", rows: [now, { key: "hand", kind: "status", label: "", detail: "Picking an orientation turns this off" }] },
    ];
  },
  commands: [
    { id: "rotate-on", kind: "run", title: "turn on auto-rotate", icon: "lock.open.rotation", tags: ["display"], keywords: ["rotation", "orientation"], steps: [rotateInvoke("true")] },
    { id: "rotate-off", kind: "run", title: "turn off auto-rotate", icon: "lock.rotation", tags: ["display"], keywords: ["rotation lock", "orientation"], steps: [rotateInvoke("false")] },
  ],
} satisfies Vertical<Rotate, RotateOps>;
