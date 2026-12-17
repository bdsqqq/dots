/**
 * the sound vertical: output choice, mute and volume of the default sink.
 * SoundProvider.qml reads Quickshell.Services.Pipewire into a `SoundReadback`
 * and writes through the same objects; this file never does I/O. a sink's
 * handle hashes its node id with its name, so a recycled node id under
 * another sink is a different handle and an old one is stale.
 */
import { clampPercent, handlePattern, isRecord, opaqueId } from "./ids.ts";
import type { Call, Face, Op, RangeControl, Section, Settle, StartError, Vertical } from "./vertical.ts";

export type SoundReadback = {
  backend: boolean;
  sinks: readonly { node: number; name: string; label: string }[];
  /** node id of the default sink, or -1. */
  current: number;
  /** the default sink's audio, once bound; null until then. */
  muted: boolean | null;
  /** 0..1 (pipewire may report above 1; clamped). */
  volume: number | null;
};
export type Sink = { id: string; label: string; node: number };
export type Sound = { sinks: readonly Sink[]; current: string | null; muted: boolean; volume: number; bound: boolean };
export type SoundOps = { selectOutput: string; setMuted: boolean; setVolume: { id: string; percent: number } };

export const sinkId = (node: number, name: string): string => opaqueId("s", [String(node), name]);
const sinkPattern = handlePattern("s");

export function adoptSound(raw: unknown): { state: Sound } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as SoundReadback;
  if (!r.backend) return { unavailable: "no pipewire" };
  const sinks: Sink[] = [];
  for (const k of Array.isArray(r.sinks) ? r.sinks : []) {
    if (!isRecord(k)) continue;
    const node = k["node"], name = k["name"], label = k["label"];
    if (typeof node !== "number" || !Number.isInteger(node) || typeof name !== "string") continue;
    sinks.push({ id: sinkId(node, name), label: typeof label === "string" && label ? label : name || "unknown", node });
  }
  const cur = sinks.find((x) => x.node === r.current);
  const bound = cur !== undefined && typeof r.muted === "boolean" && typeof r.volume === "number" && Number.isFinite(r.volume);
  return {
    state: {
      sinks,
      current: cur ? cur.id : null,
      muted: bound ? !!r.muted : false,
      volume: bound ? clampPercent((r.volume as number) * 100) : 0,
      bound,
    },
  };
}

const sinkTarget = (id: string, s: Sound) => {
  const k = s.sinks.find((x) => x.id === id);
  return k ? { node: k.node } : undefined;
};

const selectOutput: Op<string, Sound> = {
  parse: (raw) => (typeof raw === "string" && sinkPattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => (s.sinks.some((x) => x.id === id) ? undefined : "stale"),
  target: sinkTarget,
  noop: (id, s) => s.current === id,
  settle: (id, s): Settle => {
    if (s.current === id) return "applied";
    return s.sinks.some((x) => x.id === id) ? "pending" : { failed: "disappeared" };
  },
  timeoutMs: 5000,
};

const setMuted: Op<boolean, Sound> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  check: (_, s): StartError | undefined => (s.bound ? undefined : "unavailable"),
  // the sink it was sent to: a default that changes meanwhile isn't this one.
  target: (next, s) => {
    const k = s.current ? sinkTarget(s.current, s) : undefined;
    return k ? { node: k.node, muted: next } : undefined;
  },
  noop: (next, s) => s.muted === next,
  settle: (next, s, r): Settle => {
    const t = r.target as { node: number } | undefined;
    const cur = s.sinks.find((x) => x.id === s.current);
    if (!t || !cur || cur.node !== t.node) return { failed: "disappeared" };
    return s.bound && s.muted === next ? "applied" : "pending";
  },
  timeoutMs: 3000,
};

const setVolume: Op<{ id: string; percent: number }, Sound> = {
  parse: (raw) =>
    isRecord(raw) && typeof raw["id"] === "string" && sinkPattern.test(raw["id"]) && typeof raw["percent"] === "number" && Number.isFinite(raw["percent"]) && raw["percent"] >= 0 && raw["percent"] <= 100
      ? { id: raw["id"], percent: Math.round(raw["percent"]) }
      : undefined,
  // volume only for the default sink: the one whose audio is bound.
  check: (input, s): StartError | undefined => {
    if (!s.sinks.some((x) => x.id === input.id)) return "stale";
    if (input.id !== s.current || !s.bound) return "unavailable";
    return undefined;
  },
  target: (input, s) => {
    const k = sinkTarget(input.id, s);
    return k ? { node: k.node, percent: input.percent } : undefined;
  },
  noop: (input, s) => s.current === input.id && s.volume === input.percent,
  settle: (input, s): Settle => {
    if (s.current !== input.id) return { failed: "disappeared" };
    return s.bound && Math.abs(s.volume - input.percent) <= 1 ? "applied" : "pending";
  },
  timeoutMs: 3000,
};

const soundCall = <K extends keyof SoundOps>(op: K, input: SoundOps[K]): Call<SoundOps> => ({ op, input }) as Call<SoundOps>;

function soundRange(s: Sound): RangeControl<SoundOps> {
  const id = s.current ?? "";
  return { percent: s.volume, min: 0, max: 100, change: (p: number) => soundCall("setVolume", { id, percent: clampPercent(p) }) };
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
    volume: s.bound ? s.volume : null,
    outputs: s.sinks.map(({ id, label }) => ({ id, label })),
  }),
  face(s: Sound): Face {
    const name = s.sinks.find((x) => x.id === s.current)?.label ?? "no output";
    if (!s.bound) return { symbol: "speaker.slash.fill", summary: name };
    return { symbol: s.muted ? "speaker.slash.fill" : "speaker.wave.3.fill", value: s.volume / 100, summary: s.muted ? "muted" : `${s.volume}%` };
  },
  // the toggle is "sound on": checked while unmuted.
  toggle: (s: Sound) => ({ on: s.bound && !s.muted, change: (next: boolean) => soundCall("setMuted", !next) }),
  range: soundRange,
  sections(s: Sound, _view: "detail" | "settings"): readonly Section<SoundOps>[] {
    const out: Section<SoundOps>[] = [];
    if (s.bound) out.push({ title: "Volume", rows: [{ key: "volume", kind: "range", label: "Volume", detail: s.muted ? "muted" : `${s.volume}%`, control: soundRange(s) }] });
    out.push({ title: "Output", rows: s.sinks.map((k) => ({ key: k.id, kind: "choice", label: k.label, checked: k.id === s.current, action: soundCall("selectOutput", k.id) })) });
    return out;
  },
} satisfies Vertical<Sound, SoundOps>;
