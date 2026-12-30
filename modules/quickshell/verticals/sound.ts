/**
 * the sound vertical: output choice, mute and volume of the default sink.
 * SoundProvider.qml reads Quickshell.Services.Pipewire into a `SoundReadback`
 * and writes through wpctl; this file never does I/O. a sink's handle hashes
 * its node id, its name and the provider's per-appearance `gen`, so a
 * recycled node id, or the same node removed and re-added, is a different
 * handle and an old one is stale.
 *
 * mute and volume never come from Quickshell's PwNode cache (its setters
 * store the value before pipewire confirms and skip writes equal to it):
 * the shown state and every noop check use `heard`, the default node as
 * `wpctl get-volume` last read it, and a request settles only on its own
 * readback (`confirmed`).
 */
import { clampPercent, handlePattern, isRecord, opaqueId } from "./ids.ts";
import type { Call, Face, Op, RangeControl, Section, Settle, StartError, Vertical } from "./vertical.ts";

export type SoundReadback = {
  backend: boolean;
  /** `gen`: a token the provider assigns each time a node appears, never reused. */
  sinks: readonly { node: number; name: string; gen: number; label: string }[];
  /** node id of the default sink, or -1. */
  current: number;
  /** node id of the sink pipewire was told to prefer, or -1; not `current` while that one can't be used. */
  configured?: number;
  /**
   * the latest `wpctl get-volume` of a node, or null; it binds the default
   * sink only when `node` is `current`. volume is 0..1 and may exceed 1
   * (kept for noop and labels, clamped for the track).
   */
  heard?: { node: number; muted: boolean; volume: number } | null;
  /**
   * request id → the target node as `wpctl get-volume` read it after that
   * request's write; `final` once the provider stopped retrying. only
   * setMuted / setVolume requests have one.
   */
  confirmed?: Readonly<Record<string, Confirmed>>;
};
export type Confirmed = { node: number; muted: boolean; volume: number; final: boolean };
export type Sink = { id: string; label: string; node: number };
/** `volume` is unclamped percent (a 140% sink is 140); views clamp. */
export type Sound = { sinks: readonly Sink[]; current: string | null; configured: string | null; muted: boolean; volume: number; bound: boolean; confirmed: Readonly<Record<string, Confirmed>> };
/**
 * mute, and volume without an `id`, are the default output's when they arrive.
 * "toggle" becomes one or the other then, never in the driver. `unmute`: to be
 * heard at that level; without it a muted output stays muted.
 */
export type SoundVolume = { id?: string; percent: number; unmute?: true };
export type SoundOps = { selectOutput: string; setMuted: boolean | "toggle"; setVolume: SoundVolume };

export const sinkId = (node: number, name: string, gen: number): string => opaqueId("s", [String(node), name, String(gen)]);
const sinkPattern = handlePattern("s");

export function adoptSound(raw: unknown): { state: Sound } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as SoundReadback;
  if (!r.backend) return { unavailable: "no pipewire" };
  const sinks: Sink[] = [];
  for (const k of Array.isArray(r.sinks) ? r.sinks : []) {
    if (!isRecord(k)) continue;
    const node = k["node"], name = k["name"], gen = k["gen"], label = k["label"];
    if (typeof node !== "number" || !Number.isInteger(node) || typeof name !== "string" || typeof gen !== "number" || !Number.isInteger(gen)) continue;
    sinks.push({ id: sinkId(node, name, gen), label: typeof label === "string" && label ? label : name || "unknown", node });
  }
  const cur = sinks.find((x) => x.node === r.current);
  const confirmed: Record<string, Confirmed> = {};
  if (isRecord(r.confirmed))
    for (const k of Object.keys(r.confirmed)) {
      const c = (r.confirmed as Record<string, unknown>)[k];
      if (isRecord(c) && typeof c["node"] === "number" && typeof c["muted"] === "boolean" && typeof c["volume"] === "number" && Number.isFinite(c["volume"]))
        confirmed[k] = { node: c["node"], muted: c["muted"], volume: c["volume"], final: c["final"] === true };
    }
  const h = isRecord(r.heard) ? r.heard : null;
  const bound = cur !== undefined && h !== null && h["node"] === cur.node && typeof h["muted"] === "boolean" && typeof h["volume"] === "number" && Number.isFinite(h["volume"]);
  return {
    state: {
      sinks,
      current: cur ? cur.id : null,
      configured: sinks.find((x) => x.node === r.configured)?.id ?? null,
      muted: bound ? h["muted"] === true : false,
      volume: bound ? Math.max(0, Math.round((h["volume"] as number) * 100)) : 0,
      bound,
      confirmed,
    },
  };
}

const sinkTarget = (id: string, s: Sound) => {
  const k = s.sinks.find((x) => x.id === id);
  return k ? { node: k.node } : undefined;
};

/** one `wpctl get-volume` line ("Volume: 0.42" / "Volume: 0.42 [MUTED]"), or null. */
export function wpctlVolume(text: string): { muted: boolean; volume: number } | null {
  const m = /^\s*Volume:\s*([0-9]+(?:\.[0-9]+)?)(\s+\[MUTED\])?\s*$/.exec(String(text ?? "").split("\n")[0] ?? "");
  if (!m) return null;
  const volume = Number(m[1]);
  return Number.isFinite(volume) ? { muted: m[2] !== undefined, volume } : null;
}
/** how often and how long the provider rereads a written node. */
export const confirmEveryMs = 250;
export const confirmTries = 10;

type NodeTarget = { id: string; node: number };
/**
 * a write's settlement: the handle it was sent to must still be the default
 * (a recycled node id under another name is another handle), and only the
 * request's own wpctl readback of that node counts.
 */
function settleWrite(t: NodeTarget | undefined, s: Sound, id: string, matches: (c: Confirmed) => boolean): Settle {
  if (!t || s.current !== t.id || !s.sinks.some((x) => x.id === t.id)) return { failed: "disappeared" };
  const c = s.confirmed[id];
  if (!c || c.node !== t.node) return "pending";
  if (matches(c)) return "applied";
  return c.final ? { failed: "driver" } : "pending";
}

const selectOutput: Op<string, Sound> = {
  parse: (raw) => (typeof raw === "string" && sinkPattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => (s.sinks.some((x) => x.id === id) ? undefined : "stale"),
  target: sinkTarget,
  // in use only because the preferred one is away isn't chosen: that one would take over again.
  noop: (id, s) => s.current === id && s.configured === id,
  settle: (id, s): Settle => {
    if (s.current === id && s.configured === id) return "applied";
    return s.sinks.some((x) => x.id === id) ? "pending" : { failed: "disappeared" };
  },
  timeoutMs: 5000,
};

type MuteTarget = NodeTarget & { muted: boolean };
const setMuted: Op<boolean | "toggle", Sound> = {
  parse: (raw) => (typeof raw === "boolean" || raw === "toggle" ? raw : undefined),
  check: (_, s): StartError | undefined => (s.bound ? undefined : "unavailable"),
  // the sink it was sent to: a default that changes meanwhile isn't this one.
  target: (next, s): MuteTarget | undefined => {
    const k = s.current ? sinkTarget(s.current, s) : undefined;
    return k && s.current ? { id: s.current, node: k.node, muted: next === "toggle" ? !s.muted : next } : undefined;
  },
  // `muted` is wpctl's reading: a rejected write left no optimistic value here.
  noop: (next, s) => s.muted === next,
  settle: (_, s, r): Settle => {
    const t = r.target as MuteTarget | undefined;
    return settleWrite(t, s, r.id, (c) => c.muted === t?.muted);
  },
  // right after a volume: replacing that could kill its writer halfway.
  during: "wait",
  timeoutMs: 3000,
};

const setVolume: Op<SoundVolume, Sound> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const id = raw["id"], percent = raw["percent"], unmute = raw["unmute"];
    if (id !== undefined && !(typeof id === "string" && sinkPattern.test(id))) return undefined;
    if (typeof percent !== "number" || !(percent >= 0 && percent <= 100)) return undefined;
    if (unmute !== undefined && typeof unmute !== "boolean") return undefined;
    const input: SoundVolume = { percent: Math.round(percent) };
    if (id !== undefined) input.id = id;
    if (unmute) input.unmute = true;
    return input;
  },
  // volume only for the default sink: the one whose audio is bound.
  check: (input, s): StartError | undefined => {
    if (input.id !== undefined && !s.sinks.some((x) => x.id === input.id)) return "stale";
    if ((input.id ?? s.current) !== s.current || !s.bound) return "unavailable";
    return undefined;
  },
  target: (input, s) => {
    const id = input.id ?? s.current ?? "";
    const k = sinkTarget(id, s);
    return k ? Object.assign({ id, node: k.node, percent: input.percent }, input.unmute ? { unmute: true } : {}) : undefined;
  },
  // unclamped: a 140% sink asked for 100% still needs the write.
  noop: (input, s) => (input.id ?? s.current) === s.current && s.volume === input.percent && !(input.unmute && s.muted),
  // the latest drag wins over one not confirmed yet; one to be heard also over a mute asked for before it.
  replaces: (input, pending) => pending.op === "setVolume" || (input.unmute === true && pending.op === "setMuted"),
  settle: (input, s, r): Settle => settleWrite(r.target as NodeTarget | undefined, s, r.id, (c) => Math.round(c.volume * 100) === input.percent && !(input.unmute && c.muted)),
  timeoutMs: 3000,
};

const soundCall = <K extends keyof SoundOps>(op: K, input: SoundOps[K]): Call<SoundOps> => ({ op, input }) as Call<SoundOps>;

function soundRange(s: Sound): RangeControl<SoundOps> {
  const id = s.current ?? "";
  return { percent: clampPercent(s.volume), min: 0, max: 100, change: (p: number) => soundCall("setVolume", { id, percent: clampPercent(p) }) };
}

export const sound = {
  id: "sound",
  title: "Sound",
  keywords: ["sound", "volume", "audio", "output", "speaker", "mute", "headphones"],
  supports: ["disc", "pill", "member", "card"],
  ops: { selectOutput, setMuted, setVolume },
  adopt: adoptSound,
  publish: (s: Sound) => ({
    current: s.current,
    muted: s.muted,
    volume: s.bound ? clampPercent(s.volume) : null,
    outputs: s.sinks.map(({ id, label }) => ({ id, label })),
  }),
  face(s: Sound): Face {
    const name = s.sinks.find((x) => x.id === s.current)?.label ?? "no output";
    if (!s.bound) return { symbol: "speaker.slash.fill", summary: name };
    return { symbol: s.muted ? "speaker.slash.fill" : "speaker.wave.3.fill", value: clampPercent(s.volume) / 100, summary: s.muted ? "muted" : `${s.volume}%` };
  },
  // the toggle is "sound on": checked while unmuted. none until that was read.
  toggle: (s: Sound) => (s.bound ? { on: !s.muted, of: s.current ?? "", change: (next: boolean) => soundCall("setMuted", !next) } : null),
  range: soundRange,
  choices: (s: Sound) => s.sinks.map((k) => ({ id: k.id, title: k.label, current: k.id === s.current, call: { vertical: "sound", op: "selectOutput", input: k.id } })),
  sections(s: Sound, _view: "detail" | "settings"): readonly Section<SoundOps>[] {
    const out: Section<SoundOps>[] = [];
    if (s.bound) out.push({ title: "Volume", rows: [{ key: "volume", kind: "range", label: "Volume", detail: s.muted ? "muted" : `${s.volume}%`, control: soundRange(s) }] });
    out.push({ title: "Output", rows: s.sinks.map((k) => ({ key: k.id, kind: "choice", label: k.label, checked: k.id === s.current, action: soundCall("selectOutput", k.id) })) });
    return out;
  },
} satisfies Vertical<Sound, SoundOps>;
