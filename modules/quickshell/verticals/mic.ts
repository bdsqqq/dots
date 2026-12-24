/**
 * the microphone vertical: mute and choice of the default input, and the
 * bookkeeping of what is known about it (`Ear`, below), which
 * MicProvider.qml runs; this file never does I/O. a source's handle hashes its
 * node id, its name and the provider's per-appearance `gen`, as sound.ts does
 * for sinks, so an old handle is stale, never another microphone.
 *
 * on (blue) means apps may hear it. off means muted, and shows only while the
 * latest reading says so. anything less certain is "Checking…", "Can't tell" or
 * unavailable, with no switch: never "Muted". only while a press of ours is on
 * its way is there one, still on, drawn as a change in flight.
 */
import { handlePattern, isRecord, opaqueId } from "./ids.ts";
import { wpctlVolume } from "./sound.ts";
import type { Call, FailReason, Face, Op, Section, Settle, StartError, Submitted, Vertical } from "./vertical.ts";

export type MicReadback = {
  /** false: not connected to pipewire. */
  backend: boolean;
  /** `gen`: a token the provider assigns each time a node appears, never reused. */
  sources: readonly { node: number; name: string; gen: number; label: string }[];
  /** the default source's `gen`, or 0. */
  current: number;
  /** `micKnown`: what may be shown of the default source right now. */
  known: MicKnown;
};
/** `muted` null: not known. `asked`: a change of ours is under way. `unread`: gave up reading. `unsure`: gave up while quickshell and wpctl disagreed. `confirmed`: requests a reading taken after their write agrees with. */
export type MicKnown = { muted: boolean | null; asked?: boolean; unread: boolean; unsure: boolean; confirmed: readonly string[] };
export type MicSource = { id: string; label: string; node: number; gen: number };
export type Mic = { sources: readonly MicSource[]; current: MicSource; muted: boolean | null; asked: boolean; unsure: boolean; confirmed: readonly string[] };
/**
 * views and the launcher name the input the press was on, so a default that
 * changes under the finger is stale. a bare boolean (ipc only) names none: it
 * means the input that is the default when it arrives.
 */
export type MicMute = boolean | { id: string; muted: boolean };
export type MicOps = { setMuted: MicMute; selectInput: string };
type MicTarget = { id: string; gen: number; muted: boolean };

/**
 * what quickshell says of the default source: `key` is its `gen`. `muted` is
 * quickshell's cache, which takes our own write as done before pipewire has
 * it, so alone it proves nothing; a change of it makes older readings old.
 */
export type MicCue = { key: number; ready: boolean; muted: boolean } | null;
/**
 * what is known of the default source. everything hangs on `gen`: it moves on
 * when the source, its readiness or its mute changes, and with each write. a
 * reading counts only if `gen` is still what it was when the reading began.
 */
export type Ear = {
  cue: MicCue;
  gen: number;
  heard: boolean | null;
  unread: boolean;
  tries: number;
  /** the `gen` the running wpctl was started at, 0: none runs. */
  reading: number;
  /**
   * wpctl says muted, quickshell still says live, and that didn't pass.
   * quickshell can miss a mute restored as the node appears; it would then miss
   * its end as well, so "Muted" could outlive it. a press sets both right.
   */
  unsure: boolean;
  /** `sent` false: waits for quickshell to read the mute anew (`rebind`). */
  asks: readonly { request: string; muted: boolean; sent: boolean }[];
  confirmed: readonly string[];
};
export type EarEvent =
  | { type: "cue"; cue: MicCue }
  | { type: "write"; request: string; key: number; muted: boolean }
  /** wpctl ended; `ok`: by itself, with 0. `late`: it was killed for taking too long. what it printed counts only if `ok` and not `late`. */
  | { type: "read"; text: string; ok: boolean; late: boolean }
  | { type: "retry" }
  /** answers `resume`. */
  | { type: "fresh" }
  | { type: "drop"; request: string };
export type EarEffect =
  /** only ever what a request asked for: the opposite, even for a moment, could open a muted microphone. */
  | { do: "write"; key: number; muted: boolean }
  /**
   * let go of the node and take it again. quickshell drops a write of what it
   * believes already, and only this makes it look: `ready` goes and comes back.
   */
  | { do: "rebind" }
  /** `fresh`, but not from within the change of the cue: a write changes it again. */
  | { do: "resume" }
  | { do: "read" }
  | { do: "kill" }
  | { do: "retry"; ms: number }
  | { do: "fail"; request: string; reason: FailReason };

export const micReadMs = 800;
const micTries = 10;
/** a reading that hangs costs more: three of them and it's given up. */
const micLateCost = 4;

export const micEar: Ear = { cue: null, gen: 1, heard: null, unread: false, tries: 0, reading: 0, unsure: false, asks: [], confirmed: [] };

const sameCue = (a: MicCue, b: MicCue): boolean => (a === null || b === null ? a === b : a.key === b.key && a.ready === b.ready && a.muted === b.muted);
const micMoveOn = (e: Ear, over: Partial<Ear>): Ear => Object.assign({}, e, { gen: e.gen + 1, heard: null, unread: false, unsure: false, tries: 0, confirmed: [] }, over);

/** a reading that didn't settle things. `doubt`: it said muted, quickshell doesn't. */
function micMissed(e: Ear, cost: number, doubt: boolean, fx: EarEffect[]): Ear {
  const tries = e.tries + cost;
  if (tries < micTries) {
    fx.push({ do: "retry", ms: tries === 1 ? 40 : 250 });
    return Object.assign({}, e, { tries });
  }
  for (const a of e.asks) if (e.confirmed.indexOf(a.request) < 0) fx.push({ do: "fail", request: a.request, reason: "driver" });
  return Object.assign({}, e, { tries: 0, asks: [], unread: e.heard === null && !doubt, unsure: doubt });
}

function micListen(e: Ear, fx: EarEffect[]): Ear {
  if (e.reading !== 0) {
    if (e.reading !== e.gen) fx.push({ do: "kill" });
    return e;
  }
  if (e.cue === null) return e;
  if (!e.cue.ready) return micMissed(e, 1, false, fx);
  fx.push({ do: "read" });
  return Object.assign({}, e, { reading: e.gen });
}

const micSent = (e: Ear): Ear["asks"] => e.asks.map((a) => (a.sent ? a : Object.assign({}, a, { sent: true })));

const micWaits = (e: Ear): boolean => e.asks.length > 0 && !e.asks[e.asks.length - 1]!.sent;

/** the provider keeps `ear` and carries out `effects` in order, after storing it. */
export function micStep(e: Ear, ev: EarEvent): { ear: Ear; effects: EarEffect[] } {
  const effects: EarEffect[] = [];
  const next = ((): Ear => {
    switch (ev.type) {
      case "cue": {
        if (sameCue(e.cue, ev.cue)) return e;
        const moved = (e.cue ? e.cue.key : 0) !== (ev.cue ? ev.cue.key : 0);
        if (moved) for (const a of e.asks) effects.push({ do: "fail", request: a.request, reason: "disappeared" });
        const back = !moved && e.cue !== null && !e.cue.ready && ev.cue !== null && ev.cue.ready;
        const next = micMoveOn(e, moved ? { cue: ev.cue, asks: [] } : { cue: ev.cue });
        if (!back || !micWaits(next)) return micListen(next, effects);
        effects.push({ do: "resume" });
        return next;
      }
      case "write": {
        const fail = (reason: FailReason): Ear => (effects.push({ do: "fail", request: ev.request, reason }), e);
        if (e.cue === null || e.cue.key !== ev.key) return fail("disappeared");
        if (!e.cue.ready) return fail("driver");
        // quickshell believes it's so already and no reading agrees: it would drop the write.
        const sent = e.cue.muted !== ev.muted || e.heard === ev.muted;
        const cue = { key: ev.key, ready: true, muted: ev.muted };
        const asked = micMoveOn(e, { cue, asks: micSent(e).concat([{ request: ev.request, muted: ev.muted, sent }]) });
        if (sent) {
          effects.push({ do: "write", key: ev.key, muted: ev.muted });
          return micListen(asked, effects);
        }
        effects.push({ do: "rebind" });
        if (asked.reading !== 0) return micListen(asked, effects);
        // should something else hold the node, `ready` stays: then only a reading can tell.
        effects.push({ do: "retry", ms: 40 });
        return asked;
      }
      case "read": {
        const idle = Object.assign({}, e, { reading: 0 });
        if (e.reading !== e.gen || e.cue === null) return micListen(idle, effects);
        const v = ev.ok && !ev.late ? wpctlVolume(ev.text) : null;
        if (!v) return micMissed(Object.assign(idle, { heard: null }), ev.late ? micLateCost : 1, false, effects);
        // muted takes both: a cache that says live has news this reading hasn't.
        if (v.muted && !e.cue.muted) return micMissed(Object.assign(idle, { heard: null }), 1, true, effects);
        const confirmed = e.asks.filter((a) => a.muted === v.muted).map((a) => a.request);
        // one that turned out so already needs no write any more.
        const heard = Object.assign(idle, { heard: v.muted, confirmed, asks: e.asks.map((a) => (a.muted === v.muted && !a.sent ? Object.assign({}, a, { sent: true }) : a)) });
        return confirmed.length < e.asks.length ? micMissed(heard, 1, false, effects) : Object.assign(heard, { tries: 0 });
      }
      case "fresh": {
        // the source was read anew: what waited for that is written, unless it's so already.
        if (e.cue === null || !e.cue.ready || !micWaits(e)) return e;
        const muted = e.asks[e.asks.length - 1]!.muted;
        if (muted !== e.cue.muted) effects.push({ do: "write", key: e.cue.key, muted });
        return micListen(micMoveOn(e, { cue: { key: e.cue.key, ready: true, muted }, asks: micSent(e) }), effects);
      }
      case "retry":
        return e.heard === null || e.confirmed.length < e.asks.length ? micListen(e, effects) : e;
      case "drop":
        return Object.assign({}, e, { asks: e.asks.filter((a) => a.request !== ev.request), confirmed: e.confirmed.filter((r) => r !== ev.request) });
    }
  })();
  return { ear: next, effects };
}

/** `cue` is quickshell's present one: an ear that hasn't been told of it yet knows nothing. */
export function micKnown(e: Ear, cue: MicCue): MicKnown {
  if (!sameCue(e.cue, cue)) return { muted: null, asked: e.asks.length > 0 && cue !== null && e.cue !== null && cue.key === e.cue.key, unread: false, unsure: false, confirmed: [] };
  return { muted: e.heard, asked: e.asks.length > 0, unread: e.unread, unsure: e.unsure, confirmed: e.confirmed };
}

export const sourceId = (node: number, name: string, gen: number): string => opaqueId("m", [String(node), name, String(gen)]);
const sourcePattern = handlePattern("m");

export function adoptMic(raw: unknown): { state: Mic } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw["backend"] !== true) return { unavailable: "Sound isn't running" };
  const sources: MicSource[] = [];
  for (const k of Array.isArray(raw["sources"]) ? raw["sources"] : []) {
    if (!isRecord(k)) continue;
    const node = k["node"], name = k["name"], gen = k["gen"], label = k["label"];
    if (typeof node !== "number" || !Number.isInteger(node) || typeof name !== "string" || typeof gen !== "number" || !Number.isInteger(gen)) continue;
    sources.push({ id: sourceId(node, name, gen), label: typeof label === "string" && label ? label : name || "Unknown", node, gen });
  }
  const current = sources.find((x) => x.gen === raw["current"]);
  if (!current) return { unavailable: "No microphone" };
  const k = raw["known"];
  if (!isRecord(k)) return undefined;
  if (k["unread"] === true) return { unavailable: "Can't read the microphone" };
  const confirmed = Array.isArray(k["confirmed"]) ? k["confirmed"].filter((x): x is string => typeof x === "string") : [];
  return { state: { sources, current, muted: typeof k["muted"] === "boolean" ? k["muted"] : null, asked: k["asked"] === true, unsure: k["unsure"] === true, confirmed } };
}

// no noop: "already muted" would be a claim from before the press. the write
// changes nothing then, and a reading taken after it still confirms it.
const micSetMuted: Op<MicMute, Mic> = {
  parse: (raw) => {
    if (typeof raw === "boolean") return raw;
    return isRecord(raw) && typeof raw["id"] === "string" && sourcePattern.test(raw["id"]) && typeof raw["muted"] === "boolean" ? { id: raw["id"], muted: raw["muted"] } : undefined;
  },
  check: (input, s): StartError | undefined => (typeof input === "boolean" || input.id === s.current.id ? undefined : "stale"),
  target: (input, s): MicTarget => ({ id: s.current.id, gen: s.current.gen, muted: typeof input === "boolean" ? input : input.muted }),
  settle: (_input, s, r: Submitted): Settle => {
    const t = r.target as MicTarget;
    // the default moved on: what's shown is no longer what was asked about.
    if (s.current.id !== t.id) return { failed: "disappeared" };
    // a write that doesn't take is the provider's to report (micMissed).
    return s.confirmed.indexOf(r.id) >= 0 ? "applied" : "pending";
  },
  timeoutMs: 4000,
};

const micSelectInput: Op<string, Mic> = {
  parse: (raw) => (typeof raw === "string" && sourcePattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => (s.sources.some((x) => x.id === id) ? undefined : "stale"),
  target: (id, s) => ({ id, gen: s.sources.find((x) => x.id === id)?.gen }),
  noop: (id, s) => s.current.id === id,
  settle: (id, s): Settle => (s.current.id === id ? "applied" : s.sources.some((x) => x.id === id) ? "pending" : { failed: "disappeared" }),
  timeoutMs: 5000,
};

const micCall = <K extends keyof MicOps>(op: K, input: MicOps[K]): Call<MicOps> => ({ op, input }) as Call<MicOps>;
const micWord = (s: Mic): string => (s.muted === null ? (s.unsure ? "Can't tell" : "Checking…") : s.muted ? "Muted" : "On");

export const mic = {
  id: "mic",
  // the default one: muting it says nothing about the others.
  title: "Default microphone",
  symbol: "microphone.fill",
  keywords: ["microphone", "mic", "input", "mute", "audio", "recording"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setMuted: micSetMuted, selectInput: micSelectInput },
  adopt: adoptMic,
  publish: (s: Mic) => ({ muted: s.muted, current: s.current.id, inputs: s.sources.map(({ id, label }) => ({ id, label })) }),
  face: (s: Mic): Face => ({ symbol: s.muted ? "microphone.slash.fill" : "microphone.fill", summary: micWord(s) }),
  sign: (s: Mic) => (s.muted === true ? { symbol: "microphone.slash.fill" as const, label: "microphone muted" } : null),
  // the toggle is "microphone on".
  toggle: (s: Mic) => (s.muted === null && !s.asked ? null : { on: s.muted !== true, pending: s.muted === null, change: (next: boolean) => micCall("setMuted", { id: s.current.id, muted: !next }) }),
  explain(op: string, reason: string): string | undefined {
    if (reason === "stale" || reason === "disappeared") return op === "selectInput" ? "That microphone is gone" : "The microphone changed, try again";
    if (reason === "timeout" || reason === "driver") return op === "selectInput" ? "Didn't switch, try again" : "Didn't change, try again";
    return undefined;
  },
  // "mute" names the microphone in the row and in the call, so a row picked
  // after the default changed is stale. its ids are the op's input as JSON.
  choices: (s: Mic, list: string) =>
    list === "mute"
      ? [true, false].map((muted) => ({
          id: JSON.stringify({ id: s.current.id, muted }),
          title: (muted ? "mute " : "unmute ") + s.current.label,
          icon: muted ? ("microphone.slash.fill" as const) : ("microphone.fill" as const),
        }))
      : s.sources.map((k) => ({ id: k.id, title: k.label, current: k.id === s.current.id })),
  commands: [
    {
      id: "mic-mute",
      kind: "choose",
      title: "mute microphone",
      icon: "microphone.slash.fill",
      tags: ["sound", "system"],
      keywords: ["mic", "unmute", "input", "silence"],
      source: { provider: "vertical:mic:mute" },
      steps: [["qs", "ipc", "call", "controls", "invoke", "mic", "setMuted", "{id}"]],
    },
    {
      id: "mic-input",
      kind: "choose",
      title: "input device",
      icon: "microphone.fill",
      tags: ["sound", "system"],
      keywords: ["mic", "microphone", "audio", "recording"],
      source: { provider: "vertical:mic" },
      // the op's input is JSON: a quoted handle.
      steps: [["qs", "ipc", "call", "controls", "invoke", "mic", "selectInput", '"{id}"']],
    },
  ],
  sections: (s: Mic): readonly Section<MicOps>[] => [
    // no reading will tell, so no switch: this says what it does, whatever it is now.
    ...(s.muted === null && s.unsure && !s.asked ? [{ title: "", rows: [{ key: "mute", kind: "button" as const, label: "Mute", action: micCall("setMuted", { id: s.current.id, muted: true }) }] }] : []),
    {
      // above the inputs it speaks of: the card's switch is only the default's.
      title: "Other inputs may still be on.",
      rows: s.sources.map((k) => {
        const checked = k.id === s.current.id;
        return Object.assign({ key: k.id, kind: "choice" as const, label: k.label, checked, action: micCall("selectInput", k.id) }, checked ? { detail: micWord(s) } : {});
      }),
    },
  ],
} satisfies Vertical<Mic, MicOps>;
