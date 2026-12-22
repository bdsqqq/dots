/**
 * Keep Awake: nothing puts the device to sleep or dims the screen for being
 * idle. a sleep someone asks for still works: AwakeProvider.qml holds logind's
 * `idle` lock, never `sleep`, which would refuse `systemctl suspend` and
 * niri's power key too.
 *
 * `on` is a readback: both of the provider's locks are held. a time limit is a
 * wall-clock deadline, so time spent asleep counts.
 */
import { isRecord } from "./ids.ts";
import type { Command } from "../launcher/results.ts";
import type { Call, Face, Op, Section, Vertical } from "./vertical.ts";

export type AwakeReadback = {
  on: boolean;
  /** the logind lock's process is alive, also while starting or stopping. */
  holding: boolean;
  /** the limit asked for and when it ends (epoch ms); 0: until turned off. */
  minutes: number;
  until: number;
  /** the request that set all this. */
  by: string;
  /** a lock was lost without anyone turning it off. */
  lost: boolean;
};
export type Awake = AwakeReadback;
export type AwakeOps = { setEnabled: boolean; setFor: number };

const awakeLimits = [15, 60, 180] as const;
const awakeMaxMinutes = 24 * 60;

const awakeSpan = (m: number): string => (m % 60 !== 0 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);

/** "15:04", local time. */
export function awakeClock(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => (n < 10 ? `0${n}` : String(n));
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function adoptAwake(raw: unknown): { state: Awake } | undefined {
  if (!isRecord(raw)) return undefined;
  const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return {
    state: {
      on: raw["on"] === true,
      holding: raw["holding"] === true,
      minutes: count(raw["minutes"]),
      until: count(raw["until"]),
      by: typeof raw["by"] === "string" ? raw["by"] : "",
      lost: raw["lost"] === true,
    },
  };
}

const awakeSetEnabled: Op<boolean, Awake> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (next, s) => (next ? s.on && s.until === 0 : !s.on && !s.holding),
  settle: (next, s, r) => ((next ? s.on && s.by === r.id : !s.on && !s.holding) ? "applied" : "pending"),
  timeoutMs: 5000,
};

const awakeSetFor: Op<number, Awake> = {
  parse: (raw) => (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= awakeMaxMinutes ? raw : undefined),
  // no noop: asking for an hour again starts a new hour.
  settle: (_, s, r) => (s.on && s.by === r.id ? "applied" : "pending"),
  timeoutMs: 5000,
};

const awakeCall = <K extends keyof AwakeOps>(op: K, input: AwakeOps[K]): Call<AwakeOps> => ({ op, input }) as Call<AwakeOps>;

const awakeCommands: readonly Command[] = [
  {
    id: "keep-awake",
    kind: "choose",
    title: "keep awake",
    icon: "cup.and.saucer.fill",
    tags: ["power", "system"],
    keywords: ["caffeine", "don't sleep", "stay on", "idle", "inhibit"],
    source: {
      options: [
        { id: "true", title: "on", icon: "cup.and.saucer.fill" },
        { id: "false", title: "off", icon: "cup.and.saucer" },
      ],
    },
    steps: [["qs", "ipc", "call", "controls", "invoke", "awake", "setEnabled", "{id}"]],
  },
  {
    id: "keep-awake-for",
    kind: "choose",
    title: "keep awake for",
    icon: "cup.and.saucer.fill",
    tags: ["power", "system"],
    keywords: ["caffeine", "don't sleep", "timer", "15 minutes", "1 hour"],
    source: { options: awakeLimits.map((m) => ({ id: String(m), title: awakeSpan(m) })) },
    steps: [["qs", "ipc", "call", "controls", "invoke", "awake", "setFor", "{id}"]],
  },
];

export const awake = {
  id: "awake",
  title: "Keep Awake",
  symbol: "cup.and.saucer",
  keywords: ["awake", "caffeine", "sleep", "idle", "dim", "stay on"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: awakeSetEnabled, setFor: awakeSetFor },
  adopt: adoptAwake,
  publish: (s: Awake) => ({ enabled: s.on, until: s.on && s.until > 0 ? new Date(s.until).toISOString() : null }),
  face: (s: Awake): Face => ({
    symbol: s.on ? "cup.and.saucer.fill" : "cup.and.saucer",
    summary: s.on ? (s.until > 0 ? `until ${awakeClock(s.until)}` : "on") : s.lost ? "stopped" : "off",
  }),
  toggle: (s: Awake) => ({ on: s.on, change: (next: boolean) => awakeCall("setEnabled", next) }),
  // the shared wording doesn't fit beside "Until I turn it off".
  explain: (_op: string, reason: string) => (reason === "driver" || reason === "timeout" ? "didn't work · retry" : undefined),
  commands: awakeCommands,
  sections: (s: Awake): readonly Section<AwakeOps>[] => [
    {
      title: "Keep awake",
      rows: [
        { key: "always", kind: "choice", label: "Until I turn it off", checked: s.on && s.until === 0, action: awakeCall("setEnabled", true) },
        ...awakeLimits.map((m) => {
          const checked = s.on && s.until > 0 && s.minutes === m;
          return { key: `for-${m}`, kind: "choice" as const, label: `For ${awakeSpan(m)}`, checked, detail: checked ? `until ${awakeClock(s.until)}` : "", action: awakeCall("setFor", m) };
        }),
      ],
    },
    {
      title: "What it does",
      rows: [
        { key: "blocks", kind: "status", label: "Stops", detail: "sleep and dimming when idle" },
        { key: "allows", kind: "status", label: "Still works", detail: "the power button and Sleep" },
      ],
    },
  ],
} satisfies Vertical<Awake, AwakeOps>;
