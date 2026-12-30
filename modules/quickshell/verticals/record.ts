/**
 * the record vertical: the focused output's picture into an mp4, with what the
 * speakers play unless that's switched off. RecordProvider.qml runs
 * `cleanshot-niri record-output` / `record-stop` / `record-state`, over one
 * systemd unit; this file never does I/O. a recording the keybind started is
 * the same unit, so the same state.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Request, Row, Section, Settle, Vertical } from "./vertical.ts";

export type RecordPhase = "off" | "starting" | "on" | "stopping";
export type RecordReadback = {
  /** false: `cleanshot-niri` isn't there. */
  backend: boolean;
  /** what `record-state` last said. */
  seen: RecordSeen;
  /** a start or a stop this shell asked for and hasn't seen through. */
  asked: "" | "start" | "stop";
  /** the output a press now would record: the focused one; "" for none. */
  output: string;
  /** outputs as the displays control names them. */
  labels: Record<string, string>;
  /** record sound next time. */
  sound: boolean;
  /** design/Compositor.qml panelsRecorded. */
  panels: string;
};
/** `since`: ms. `output`: "" for an area (the keybind's). `sound`: what it really records. */
export type RecordSeen = {
  phase: RecordPhase;
  since: number;
  path: string;
  output: string;
  sound: string;
  /** how the last one ended. early: it plays, but nobody stopped it. */
  last: { path: string; outcome: string } | null;
};
export type RecordState = {
  phase: RecordPhase;
  since: number;
  file: string;
  hears: "sound" | "silent" | "";
  /** what is being recorded, in words. */
  picture: string;
  /** the output being recorded; "" for an area, or nothing. */
  recording: string;
  output: string;
  outputLabel: string;
  sound: boolean;
  last: string;
  broke: "" | "early" | "broken";
  /** whether the shell's own panels are in a recording. "": not known. */
  panels: "" | "shown" | "hidden";
};
export type RecordOps = { setRecording: boolean; stopRecording: null; setSound: boolean };

const recordName = (path: unknown): string => (typeof path === "string" ? path.slice(path.lastIndexOf("/") + 1) : "");
const recordText = (v: unknown): string => (typeof v === "string" ? v : "");

/** `record-state`'s line. null: not one, so nothing is known. */
export function recordSeen(text: string): RecordSeen | null {
  let raw: unknown;
  try {
    raw = JSON.parse(String(text ?? ""));
  } catch (_) {
    return null;
  }
  if (!isRecord(raw)) return null;
  const r = raw as Record<string, unknown>;
  const phase = r["phase"];
  if (phase !== "off" && phase !== "starting" && phase !== "on" && phase !== "stopping") return null;
  const last = isRecord(r["last"]) ? (r["last"] as Record<string, unknown>) : null;
  const since = r["since"];
  return {
    phase,
    since: typeof since === "number" && Number.isFinite(since) ? since : 0,
    path: recordText(r["path"]),
    output: recordText(r["output"]),
    sound: recordText(r["sound"]),
    last: last ? { path: recordText(last["path"]), outcome: recordText(last["outcome"]) } : null,
  };
}

/** what was asked for shows until it's seen: a stop until the unit is gone, a start until it records. */
function recordPhase(asked: string, seen: RecordPhase): RecordPhase {
  if (asked === "stop") return "stopping";
  return asked === "start" && seen !== "on" ? "starting" : seen;
}

export function adoptRecord(raw: unknown): { state: RecordState } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as RecordReadback;
  if (!r.backend) return { unavailable: "Not installed" };
  if (!r.seen) return undefined;
  const seen = r.seen;
  const phase = recordPhase(r.asked, seen.phase);
  const live = seen.phase === "on" || seen.phase === "stopping";
  const labels = isRecord(r.labels) ? (r.labels as Record<string, string>) : {};
  const named = (output: string): string => labels[output] || output;
  const outcome = seen.last ? seen.last.outcome : "";
  const broke = outcome === "early" || outcome === "broken" ? outcome : "";
  return {
    state: {
      phase,
      since: live ? seen.since : 0,
      file: live ? recordName(seen.path) : "",
      hears: live && (seen.sound === "sound" || seen.sound === "silent") ? seen.sound : "",
      picture: live ? (seen.output === "" ? "Part of the screen" : named(seen.output)) : "",
      recording: live ? seen.output : "",
      output: recordText(r.output),
      outputLabel: named(recordText(r.output)),
      sound: r.sound !== false,
      last: seen.last && broke !== "broken" ? recordName(seen.last.path) : "",
      broke: phase === "off" ? broke : "",
      panels: r.panels === "shown" || r.panels === "hidden" ? r.panels : "",
    },
  };
}

/** "14:02", in local time. */
export function recordClock(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => (n < 10 ? "0" : "") + n;
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

const recordSet = (input: boolean): Call<RecordOps> => ({ op: "setRecording", input });
const recordBool = (raw: unknown): boolean | undefined => (typeof raw === "boolean" ? raw : undefined);
const recordStarting = (pending: Request): boolean => pending.op === "setRecording" && pending.input === true;
/** past the script's slowest answer: a start's own tries (45 s), a stop writing out a long file (90 s). */
const recordTimeoutMs = 100000;

/** what a start would record is already being recorded. */
const recordSame = (s: RecordState, output: string): boolean => s.phase === "on" && output !== "" && s.recording === output;
const setRecording: Op<boolean, RecordState> = {
  parse: recordBool,
  // one at a time: a start doesn't pass off another picture as its own.
  check: (on, s) => (!on || recordSame(s, s.output) ? undefined : s.phase === "on" ? "busy" : s.output === "" ? "unavailable" : undefined),
  // the output and the sound as they were when pressed.
  target: (on, s) => ({ on, output: s.output, sound: s.sound }),
  noop: (on, s) => (on ? recordSame(s, s.output) : s.phase === "off"),
  // another's that came first: the script says ours didn't start.
  settle: (on, s, r): Settle => ((on ? recordSame(s, (r.target as { output: string }).output) : s.phase === "off") ? "applied" : "pending"),
  replaces: (on, pending) => !on && recordStarting(pending),
  timeoutMs: recordTimeoutMs,
};
/** setRecording false under its own name: a tile whose start is pending draws that op busy, and must still take a press. */
const stopRecording: Op<null, RecordState> = {
  parse: (raw) => (raw === null ? null : undefined),
  target: () => ({ on: false }),
  noop: (_, s) => s.phase === "off",
  settle: (_, s): Settle => (s.phase === "off" ? "applied" : "pending"),
  replaces: (_, pending) => recordStarting(pending),
  timeoutMs: recordTimeoutMs,
};
const setSound: Op<boolean, RecordState> = {
  parse: recordBool,
  noop: (on, s) => s.sound === on,
  settle: (on, s): Settle => (s.sound === on ? "applied" : "pending"),
  timeoutMs: 2000,
};

function recordRows(s: RecordState): Row<RecordOps>[] {
  const rows: Row<RecordOps>[] = [];
  if (s.phase === "on" || s.phase === "stopping") {
    rows.push({ key: "since", kind: "status", label: `Since ${recordClock(s.since)}`, detail: s.hears === "sound" ? "with sound" : s.hears === "silent" ? "no sound" : "" });
    rows.push({ key: "screen", kind: "status", label: "Screen", detail: s.picture });
  } else {
    if (s.broke !== "") rows.push({ key: "broke", kind: "status", label: "", detail: s.broke === "early" ? "The last one stopped early" : "The last one stopped early and doesn't play" });
    rows.push({ key: "screen", kind: "status", label: "Screen", detail: s.output === "" ? "none" : s.outputLabel });
  }
  rows.push({ key: "sound", kind: "toggle", label: "System sound", detail: s.phase === "off" ? "" : "next time", checked: s.sound, action: { op: "setSound", input: !s.sound } });
  const notice = s.panels === "shown" ? "Includes panels and notifications"
    : s.panels === "hidden" ? "Panels like this one aren't recorded"
    : "May include panels and notifications";
  rows.push({ key: "panels", kind: "status", label: "", detail: notice });
  return rows;
}

const recordSummary = (s: RecordState): string => {
  if (s.phase === "on") return `since ${recordClock(s.since)}`;
  if (s.phase === "starting") return "starting…";
  if (s.phase === "stopping") return "saving…";
  return s.broke !== "" ? "stopped early" : "off";
};
/** on until it's really over: `stopping` still holds a picture of the screen. */
const recordOn = (s: RecordState): boolean => s.phase === "on" || s.phase === "stopping";

export const record = {
  id: "record",
  title: "Record",
  symbol: "record.circle",
  keywords: ["screen", "recording", "capture", "video", "screencast"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setRecording, stopRecording, setSound },
  adopt: adoptRecord,
  publish: (s: RecordState) => ({ on: recordOn(s), phase: s.phase, since: recordOn(s) ? s.since : null, file: s.file, hears: s.hears, picture: s.picture, output: s.output, sound: s.sound, last: s.last, broke: s.broke }),
  face: (s: RecordState): Face => ({ symbol: recordOn(s) ? "stop.circle.fill" : "record.circle", summary: recordSummary(s) }),
  // a stop is the recording's, wherever it is; a start is of the output it says.
  toggle: (s: RecordState) => ({ on: recordOn(s), of: s.phase === "off" ? s.output : "", change: (next: boolean): Call<RecordOps> => (s.phase === "starting" ? { op: "stopRecording", input: null } : recordSet(next)) }),
  explain: (op: string, reason: string, s: RecordState | undefined): string | undefined => {
    if (op !== "setRecording" && op !== "stopRecording") return undefined;
    if (reason === "busy" && op === "setRecording" && s && s.phase === "on") return `already recording ${s.recording === "" ? "part of the screen" : s.picture}`;
    if (reason === "unavailable" && s && s.output === "") return "no display to record";
    if (reason === "replaced") return "stopped";
    if (reason === "driver") return op === "setRecording" && !(s && recordOn(s)) ? "couldn't record" : "couldn't stop";
    return undefined;
  },
  sections: (s: RecordState): readonly Section<RecordOps>[] => {
    const out: Section<RecordOps>[] = [{ title: s.phase === "off" ? "Next recording" : "Recording", rows: recordRows(s) }];
    if (s.last !== "") out.push({ title: "Last file", rows: [{ key: "last", kind: "status", label: "", detail: s.last }] });
    return out;
  },
  commands: [
    {
      id: "screen-recording",
      kind: "choose",
      title: "screen recording",
      icon: "record.circle",
      tags: ["shell", "system"],
      keywords: ["record screen", "capture", "video"],
      source: {
        options: [
          { id: "true", title: "start recording", icon: "record.circle", call: { vertical: "record", op: "setRecording", input: true } },
          { id: "false", title: "stop recording", icon: "stop.circle.fill", call: { vertical: "record", op: "setRecording", input: false } },
        ],
      },
      steps: [],
    },
  ],
} satisfies Vertical<RecordState, RecordOps>;
