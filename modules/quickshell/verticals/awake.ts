/**
 * Keep Awake: nothing puts the device to sleep or dims the screen for being
 * idle. a sleep someone asks for still works: AwakeProvider.qml holds logind's
 * `idle` lock, never `sleep`, which would refuse `systemctl suspend` and
 * niri's power key too.
 *
 * `on` is a readback: both locks are held. a time limit is the wall-clock time
 * the tile shows ("until 15:04"): time spent asleep counts, and it follows a
 * clock that is set.
 */
import { isRecord } from "./ids.ts";
import type { Command } from "../launcher/results.ts";
import type { Call, Face, Op, Section, Vertical } from "./vertical.ts";

export type AwakeReadback = {
  on: boolean;
  /** the helper that holds the locks is alive, also while starting or stopping. */
  holding: boolean;
  /** the limit in force and when it ends (epoch ms); 0: until turned off. */
  minutes: number;
  until: number;
  /** the request that set all this, once the helper confirmed it. */
  by: string;
  /** a lock was lost without anyone turning it off. */
  lost: boolean;
};
export type Awake = AwakeReadback;
/** `setFor`: minutes; 0 for no limit. */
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
  parse: (raw) => (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= awakeMaxMinutes ? raw : undefined),
  // asking for an hour again starts a new hour.
  noop: (m, s) => m === 0 && s.on && s.until === 0,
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
        { id: "true", title: "on", icon: "cup.and.saucer.fill", call: { vertical: "awake", op: "setEnabled", input: true } },
        { id: "false", title: "off", icon: "cup.and.saucer", call: { vertical: "awake", op: "setEnabled", input: false } },
      ],
    },
    steps: [],
  },
  {
    id: "keep-awake-for",
    kind: "choose",
    title: "keep awake for",
    icon: "cup.and.saucer.fill",
    tags: ["power", "system"],
    keywords: ["caffeine", "don't sleep", "timer", "15 minutes", "1 hour"],
    source: { options: awakeLimits.map((m) => ({ id: String(m), title: awakeSpan(m), call: { vertical: "awake", op: "setFor", input: m } })) },
    steps: [],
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
        // not the header switch's own call, or a failure of either shows on both.
        { key: "always", kind: "choice", label: "Until I turn it off", checked: s.on && s.until === 0, action: awakeCall("setFor", 0) },
        ...awakeLimits.map((m) => {
          const checked = s.on && s.until > 0 && s.minutes === m;
          return { key: `for-${m}`, kind: "choice" as const, label: `For ${awakeSpan(m)}`, checked, detail: checked ? `until ${awakeClock(s.until)}` : "", action: awakeCall("setFor", m) };
        }),
      ],
    },
    {
      title: "No sleep or dimming when idle",
      rows: [
        { key: "allows", kind: "status", label: "The power button and Sleep still work" },
      ],
    },
  ],
} satisfies Vertical<Awake, AwakeOps>;
