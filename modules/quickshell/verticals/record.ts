/**
 * the record vertical: one output's picture into an mp4, with what the
 * speakers play unless that's switched off. RecordProvider.qml runs
 * `cleanshot-niri record-output` / `record-stop` and follows the encoder's
 * process; this file never does I/O. a recording the keybind started is the
 * same state: whoever started it, `live` is an encoder that runs now.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Row, Section, Settle, Vertical } from "./vertical.ts";

export type RecordReadback = {
  /** false: `cleanshot-niri` isn't there. */
  backend: boolean;
  /** `since`: ms. `sound`: what it really records, "" when unknown (the keybind's). */
  live: { since: number; path: string; sound: string } | null;
  /** the output a press now would record: the one the panel opens on; "" for none. */
  output: string;
  /** record sound next time. */
  sound: boolean;
  /** the last finished file this shell saw, "" for none. */
  last: string;
  /** the last recording ended without anyone stopping it. */
  broke: boolean;
};
export type RecordState = {
  on: boolean;
  since: number;
  file: string;
  hears: "sound" | "silent" | "";
  output: string;
  sound: boolean;
  last: string;
  broke: boolean;
};
export type RecordOps = { setRecording: boolean; setSound: boolean };

const recordName = (path: unknown): string => (typeof path === "string" ? path.slice(path.lastIndexOf("/") + 1) : "");

export function adoptRecord(raw: unknown): { state: RecordState } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as RecordReadback;
  if (!r.backend) return { unavailable: "Not installed" };
  const live = isRecord(r.live) ? r.live : null;
  const hears = live && (live.sound === "sound" || live.sound === "silent") ? live.sound : "";
  return {
    state: {
      on: live !== null,
      since: live && Number.isFinite(live.since) ? live.since : 0,
      file: live ? recordName(live.path) : "",
      hears,
      output: typeof r.output === "string" ? r.output : "",
      sound: r.sound !== false,
      last: recordName(r.last),
      broke: live === null && r.broke === true,
    },
  };
}

/** one line of the provider's watcher: pid, start in seconds, sound, path. null: not one. */
export function recordLine(line: string): { pid: string; since: number; sound: string; path: string } | null {
  const m = /^([0-9]+)\t([0-9]+)\t([a-z]*)\t(.*)$/.exec(String(line ?? ""));
  return m ? { pid: m[1]!, since: Number(m[2]) * 1000, sound: m[3]!, path: m[4]! } : null;
}

/** "14:02", in local time. */
export function recordClock(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => (n < 10 ? "0" : "") + n;
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

const recordSet = (input: boolean): Call<RecordOps> => ({ op: "setRecording", input });
const recordBool = (raw: unknown): boolean | undefined => (typeof raw === "boolean" ? raw : undefined);

const setRecording: Op<boolean, RecordState> = {
  parse: recordBool,
  check: (on, s) => (on && !s.on && s.output === "" ? "unavailable" : undefined),
  // the output and the sound as they were when pressed.
  target: (on, s) => ({ on, output: s.output, sound: s.sound }),
  noop: (on, s) => s.on === on,
  settle: (on, s): Settle => (s.on === on ? "applied" : "pending"),
  // past the slowest answer of the script: another start's lock, then its own tries.
  timeoutMs: 30000,
};
const setSound: Op<boolean, RecordState> = {
  parse: recordBool,
  noop: (on, s) => s.sound === on,
  settle: (on, s): Settle => (s.sound === on ? "applied" : "pending"),
  timeoutMs: 2000,
};

function recordRows(s: RecordState): Row<RecordOps>[] {
  const rows: Row<RecordOps>[] = [];
  if (s.on) rows.push({ key: "since", kind: "status", label: `Since ${recordClock(s.since)}`, detail: s.hears === "sound" ? "with sound" : s.hears === "silent" ? "no sound" : "" });
  else if (s.broke) rows.push({ key: "broke", kind: "status", label: "", detail: "The last one stopped early and may not play" });
  rows.push({ key: "sound", kind: "toggle", label: "System sound", detail: s.on ? "next time" : "", checked: s.sound, action: { op: "setSound", input: !s.sound } });
  rows.push({ key: "hidden", kind: "status", label: "", detail: "Panels like this one aren't recorded" });
  return rows;
}

export const record = {
  id: "record",
  title: "Record",
  symbol: "record.circle",
  keywords: ["screen", "recording", "capture", "video", "screencast"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setRecording, setSound },
  adopt: adoptRecord,
  publish: (s: RecordState) => ({ on: s.on, since: s.on ? s.since : null, file: s.file, hears: s.hears, output: s.output, sound: s.sound, last: s.last, broke: s.broke }),
  face: (s: RecordState): Face => ({
    symbol: s.on ? "stop.circle.fill" : "record.circle",
    summary: s.on ? `since ${recordClock(s.since)}` : s.broke ? "stopped early" : "off",
  }),
  toggle: (s: RecordState) => ({ on: s.on, change: recordSet }),
  explain: (op: string, reason: string, s: RecordState | undefined): string | undefined => {
    if (op !== "setRecording") return undefined;
    if (reason === "unavailable" && s && s.output === "") return "no display to record";
    if (reason === "driver") return s && s.on ? "couldn't stop" : "couldn't record";
    return undefined;
  },
  sections: (s: RecordState): readonly Section<RecordOps>[] => {
    const out: Section<RecordOps>[] = [{ title: s.on ? "Recording" : "Next recording", rows: recordRows(s) }];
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
          { id: "true", title: "start recording", icon: "record.circle" },
          { id: "false", title: "stop recording", icon: "stop.circle.fill" },
        ],
      },
      steps: [["qs", "ipc", "call", "controls", "invoke", "record", "setRecording", "{id}"]],
    },
  ],
} satisfies Vertical<RecordState, RecordOps>;
