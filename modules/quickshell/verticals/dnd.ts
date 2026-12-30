/**
 * the do not disturb vertical: whether an arrival pops up or only goes to the
 * notification center. DndProvider.qml keeps the switch; NotificationPopups.qml
 * asks `dndGate` once per arrival and per update. this file never does I/O.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Section, Settle, Vertical } from "./vertical.ts";

export type Dnd = { on: boolean };
export type DndOps = { setEnabled: boolean };

/** null until the saved switch has been read: loading, never a guess. */
export function adoptDnd(raw: unknown): { state: Dnd } | undefined {
  return isRecord(raw) && typeof raw["on"] === "boolean" ? { state: { on: raw["on"] } } : undefined;
}

/**
 * what an arrival does. "pop": a popup. "hush": the center only. "hold": the
 * switch isn't known yet, so ask again once it is. critical never waits.
 */
export function dndGate(on: boolean | null | undefined, critical: boolean): "pop" | "hush" | "hold" {
  if (critical || on === false) return "pop";
  return on === true ? "hush" : "hold";
}

const dndSet = (input: boolean): Call<DndOps> => ({ op: "setEnabled", input });

const setDnd: Op<boolean, Dnd> = {
  parse: (raw) => (typeof raw === "boolean" ? raw : undefined),
  noop: (on, s) => s.on === on,
  settle: (on, s): Settle => (s.on === on ? "applied" : "pending"),
  timeoutMs: 2000,
};

export const dnd = {
  id: "dnd",
  title: "Do Not Disturb",
  symbol: "moon",
  keywords: ["focus", "quiet", "silence", "notifications"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: setDnd },
  adopt: adoptDnd,
  publish: (s: Dnd) => ({ on: s.on }),
  // the full name wraps in a pill; the detail card and the launcher have it.
  face: (s: Dnd): Face => ({ title: "Quiet", symbol: s.on ? "moon.fill" : "moon", summary: s.on ? "on" : "off" }),
  toggle: (s: Dnd) => ({ on: s.on, change: dndSet }),
  sections: (): readonly Section<DndOps>[] => [
    {
      title: "",
      rows: [{ key: "critical", kind: "status", label: "", detail: "When on, only critical alerts pop up" }],
    },
  ],
  commands: [
    {
      id: "do-not-disturb",
      kind: "choose",
      title: "do not disturb",
      icon: "moon.fill",
      tags: ["shell", "system"],
      keywords: ["dnd", "focus", "quiet", "silence", "notifications", "mute notifications"],
      source: {
        options: [
          { id: "true", title: "on", icon: "moon.fill", call: { vertical: "dnd", op: "setEnabled", input: true } },
          { id: "false", title: "off", icon: "moon", call: { vertical: "dnd", op: "setEnabled", input: false } },
        ],
      },
      steps: [],
    },
  ],
} satisfies Vertical<Dnd, DndOps>;
