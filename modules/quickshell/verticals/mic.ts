/**
 * the microphone vertical: mute and choice of the default input.
 * MicProvider.qml reads Quickshell.Services.Pipewire into a `MicReadback` and
 * writes mute through wpctl; this file never does I/O. a source's handle
 * hashes its node id, its name and the provider's per-appearance `gen`, as
 * sound.ts does for sinks, so an old handle is stale, never another microphone.
 *
 * on (blue) means live: apps can hear it. off means muted, and only wpctl's
 * own reading says so: until the default input has been read the vertical is
 * loading, and one that can't be read is unavailable.
 */
import { handlePattern, isRecord, opaqueId } from "./ids.ts";
import type { Call, Face, Op, Section, Settle, StartError, Submitted, Vertical } from "./vertical.ts";

export type MicReadback = {
  /** false: not connected to pipewire. */
  backend: boolean;
  /** `gen`: a token the provider assigns each time a node appears, never reused. */
  sources: readonly { node: number; name: string; gen: number; label: string }[];
  /** node id of the default source, or -1. */
  current: number;
  /** the latest `wpctl get-volume` of a node; it counts only while `node` is `current`. */
  heard: { node: number; muted: boolean } | null;
  /** the provider gave up reading `current`. */
  unread: boolean;
  /** request id → the node as read after that request's write; `final` once retrying stopped. */
  confirmed: Readonly<Record<string, MicConfirmed>>;
};
export type MicConfirmed = { node: number; muted: boolean; final: boolean };
export type MicSource = { id: string; label: string; node: number };
export type Mic = { sources: readonly MicSource[]; current: MicSource; muted: boolean; confirmed: Readonly<Record<string, MicConfirmed>> };
/**
 * a view names the input its press was on, so a default that changes under
 * the finger is stale. a bare boolean (ipc, launcher) means the input that is
 * the default when it arrives.
 */
export type MicMute = boolean | { id: string; muted: boolean };
export type MicOps = { setMuted: MicMute; selectInput: string };
type MicTarget = { id: string; node: number; muted: boolean };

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
    sources.push({ id: sourceId(node, name, gen), label: typeof label === "string" && label ? label : name || "Unknown", node });
  }
  const current = sources.find((x) => x.node === raw["current"]);
  if (!current) return { unavailable: "No microphone" };
  const h = raw["heard"];
  if (!isRecord(h) || h["node"] !== current.node || typeof h["muted"] !== "boolean") return raw["unread"] === true ? { unavailable: "Can't read the microphone" } : undefined;
  const confirmed: Record<string, MicConfirmed> = {};
  const c = raw["confirmed"];
  if (isRecord(c))
    for (const k of Object.keys(c)) {
      const x = c[k];
      if (isRecord(x) && typeof x["node"] === "number" && typeof x["muted"] === "boolean") confirmed[k] = { node: x["node"], muted: x["muted"], final: x["final"] === true };
    }
  return { state: { sources, current, muted: h["muted"], confirmed } };
}

const micMuted = (input: MicMute): boolean => (typeof input === "boolean" ? input : input.muted);

// no noop: "already muted" would be a claim from before the press. the write
// changes nothing then, and its own readback still confirms it.
const micSetMuted: Op<MicMute, Mic> = {
  parse: (raw) => {
    if (typeof raw === "boolean") return raw;
    return isRecord(raw) && typeof raw["id"] === "string" && sourcePattern.test(raw["id"]) && typeof raw["muted"] === "boolean" ? { id: raw["id"], muted: raw["muted"] } : undefined;
  },
  check: (input, s): StartError | undefined => (typeof input === "boolean" || input.id === s.current.id ? undefined : "stale"),
  target: (input, s): MicTarget => ({ id: s.current.id, node: s.current.node, muted: micMuted(input) }),
  settle: (_input, s, r: Submitted): Settle => {
    const t = r.target as MicTarget;
    // the default moved on: what's shown is no longer what was asked about.
    if (s.current.id !== t.id) return { failed: "disappeared" };
    const c = s.confirmed[r.id];
    if (!c || c.node !== t.node) return "pending";
    if (c.muted === t.muted) return "applied";
    return c.final ? { failed: "driver" } : "pending";
  },
  timeoutMs: 4000,
};

const micSelectInput: Op<string, Mic> = {
  parse: (raw) => (typeof raw === "string" && sourcePattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => (s.sources.some((x) => x.id === id) ? undefined : "stale"),
  target: (id, s) => ({ id, node: s.sources.find((x) => x.id === id)?.node }),
  noop: (id, s) => s.current.id === id,
  settle: (id, s): Settle => (s.current.id === id ? "applied" : s.sources.some((x) => x.id === id) ? "pending" : { failed: "disappeared" }),
  timeoutMs: 5000,
};

const micCall = <K extends keyof MicOps>(op: K, input: MicOps[K]): Call<MicOps> => ({ op, input }) as Call<MicOps>;
const micWord = (s: Mic): string => (s.muted ? "Muted" : "On");

export const mic = {
  id: "mic",
  title: "Microphone",
  symbol: "microphone.fill",
  keywords: ["microphone", "mic", "input", "mute", "audio", "recording"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setMuted: micSetMuted, selectInput: micSelectInput },
  adopt: adoptMic,
  publish: (s: Mic) => ({ muted: s.muted, current: s.current.id, inputs: s.sources.map(({ id, label }) => ({ id, label })) }),
  face: (s: Mic): Face => ({ symbol: s.muted ? "microphone.slash.fill" : "microphone.fill", summary: micWord(s) }),
  // the toggle is "microphone on": checked while live, like sound's.
  toggle: (s: Mic) => ({ on: !s.muted, change: (next: boolean) => micCall("setMuted", { id: s.current.id, muted: !next }) }),
  explain(op: string, reason: string): string | undefined {
    if (reason === "stale" || reason === "disappeared") return op === "selectInput" ? "That microphone is gone" : "The microphone changed, try again";
    if (reason === "timeout" || reason === "driver") return op === "selectInput" ? "Didn't switch, try again" : "Didn't change, try again";
    return undefined;
  },
  choices: (s: Mic) => s.sources.map((k) => ({ id: k.id, title: k.label, current: k.id === s.current.id })),
  commands: [
    {
      id: "mic-mute",
      kind: "choose",
      title: "mute microphone",
      icon: "microphone.slash.fill",
      tags: ["sound", "system"],
      keywords: ["mic", "unmute", "input", "silence"],
      source: {
        options: [
          { id: "true", title: "mute", icon: "microphone.slash.fill" },
          { id: "false", title: "unmute", icon: "microphone.fill" },
        ],
      },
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
    {
      title: "Input",
      rows: s.sources.map((k) => {
        const checked = k.id === s.current.id;
        return Object.assign({ key: k.id, kind: "choice" as const, label: k.label, checked, action: micCall("selectInput", k.id) }, checked ? { detail: micWord(s) } : {});
      }),
    },
  ],
} satisfies Vertical<Mic, MicOps>;
