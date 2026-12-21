/**
 * the displays vertical: which outputs niri drives, their orientation, scale
 * and mode, and the per-monitor rules the shell remembers. DisplaysProvider.qml
 * reads `niri msg --json outputs` (on start, after every write and on udev drm
 * events) and the rules file (controlcenter/displays.json), and runs
 * `niri msg output <name> …` with argv built from resolved targets; this file
 * never does I/O.
 *
 * niri's `msg output` changes are temporary: they don't touch the config and
 * a config change to that output's block overrides them. the rules file is
 * what survives a replug or a restart: the provider replays it on connect.
 *
 * the last enabled output is never turned off (refused as "denied"): with
 * every output off there is nothing to undo it from.
 */
import { isRecord } from "./ids.ts";
import type { Call, Face, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

export const transforms = ["normal", "90", "180", "270", "flipped", "flipped-90", "flipped-180", "flipped-270"] as const;
export type Transform = (typeof transforms)[number];
/** niri's JSON spelling → its CLI spelling. */
const transformFromJson: Readonly<Record<string, Transform>> = {
  Normal: "normal",
  "90": "90",
  "180": "180",
  "270": "270",
  Flipped: "flipped",
  Flipped90: "flipped-90",
  Flipped180: "flipped-180",
  Flipped270: "flipped-270",
};
export const isTransform = (raw: unknown): raw is Transform => typeof raw === "string" && (transforms as readonly string[]).indexOf(raw) >= 0;
/** quarter turns the detail card offers; flips stay reachable through ipc. */
export const rotations: readonly Transform[] = ["normal", "90", "180", "270"];
const rotationLabels: Readonly<Record<string, string>> = { normal: "0°", "90": "90°", "180": "180°", "270": "270°" };

/** refresh in mHz, like niri. */
export type Mode = { width: number; height: number; refresh: number; preferred: boolean };
export type Output = {
  name: string;
  make: string;
  model: string;
  /** only ever kept in memory; never published, logged or written. */
  serial: string | null;
  builtin: boolean;
  enabled: boolean;
  modes: readonly Mode[];
  /** index into modes, or -1. */
  current: number;
  scale: number;
  transform: Transform;
  /** logical rect; zeros while off. */
  x: number;
  y: number;
  width: number;
  height: number;
  vrr: boolean;
};

/** one remembered monitor, keyed by make + model (never a serial). */
export type Rule = {
  make: string;
  model: string;
  /** turn the built-in panel off while this monitor is connected. */
  builtinOff: boolean;
  /** reapply transform/scale/mode on connect, and follow kept changes. */
  remember: boolean;
  transform?: Transform;
  scale?: number;
  /** "WxH@mHz" */
  mode?: string;
};
/**
 * `builtin`: the connector that is the built-in panel, overriding the name
 * guess (eDP/LVDS/DSI): for hardware (or a vkms test VM) whose panel is named
 * otherwise.
 */
export type Rules = { monitors: readonly Rule[]; builtin?: string };
export const emptyRules: Rules = { monitors: [] };

export type DisplaysReadback = { backend: boolean; outputs: unknown; rules?: unknown; error?: string; confirming?: boolean };
/** `confirming`: a change awaits keep/revert (or a restart's rollback): changes that would open another prompt are busy. */
export type Displays = { outputs: readonly Output[]; rules: Rules; confirming?: boolean };

export type OutputRef = string;
export type DisplaysOps = {
  setEnabled: { output: OutputRef; on: boolean };
  setTransform: { output: OutputRef; transform: Transform };
  setScale: { output: OutputRef; scale: number };
  setMode: { output: OutputRef; mode: string };
  swap: null;
  setRule: { output: OutputRef; key: "builtinOff" | "remember"; on: boolean };
  sendGames: { output: OutputRef };
};

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export const isBuiltinName = (name: string): boolean => /^(eDP|LVDS|DSI)-/.test(name);

export function modeKey(m: { width: number; height: number; refresh: number }): string {
  return `${m.width}x${m.height}@${m.refresh}`;
}
/** what `niri msg output <o> mode` takes: refresh in Hz with three decimals, matched to the mHz niri lists. */
export function modeArg(key: string): string | undefined {
  const m = /^(\d{2,5})x(\d{2,5})@(\d{4,6})$/.exec(key);
  if (!m) return undefined;
  return `${m[1]}x${m[2]}@${(Number(m[3]) / 1000).toFixed(3)}`;
}

/** one output of `niri msg --json outputs`, or undefined if it's not shaped like one. */
export function parseOutput(raw: unknown, builtinName?: string): Output | undefined {
  if (!isRecord(raw)) return undefined;
  const name = str(raw["name"]);
  if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) return undefined;
  const modes: Mode[] = [];
  for (const m of Array.isArray(raw["modes"]) ? raw["modes"] : []) {
    if (!isRecord(m)) continue;
    const width = num(m["width"]), height = num(m["height"]), refresh = num(m["refresh_rate"]);
    if (width > 0 && height > 0 && refresh > 0) modes.push({ width, height, refresh, preferred: m["is_preferred"] === true });
  }
  const logical = isRecord(raw["logical"]) ? raw["logical"] : null;
  const cm = raw["current_mode"];
  const serial = str(raw["serial"]);
  return {
    name,
    make: str(raw["make"]),
    model: str(raw["model"]),
    serial: serial === "" ? null : serial,
    builtin: builtinName !== undefined ? name === builtinName : isBuiltinName(name),
    enabled: logical !== null,
    modes,
    current: typeof cm === "number" && cm >= 0 && cm < modes.length ? cm : -1,
    scale: logical ? num(logical["scale"], 1) : 1,
    transform: logical ? transformFromJson[str(logical["transform"])] ?? "normal" : "normal",
    x: logical ? num(logical["x"]) : 0,
    y: logical ? num(logical["y"]) : 0,
    width: logical ? num(logical["width"]) : 0,
    height: logical ? num(logical["height"]) : 0,
    vrr: raw["vrr_enabled"] === true,
  };
}

/** niri's outputs object (keyed by name) → outputs, built-in first, then by name. */
export function parseOutputs(raw: unknown, builtinName?: string): Output[] {
  const list: Output[] = [];
  const values = Array.isArray(raw) ? raw : isRecord(raw) ? Object.keys(raw).map((k) => (raw as Record<string, unknown>)[k]) : [];
  for (const v of values) {
    const o = parseOutput(v, builtinName);
    if (o) list.push(o);
  }
  return list.sort((a, b) => (a.builtin === b.builtin ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.builtin ? -1 : 1));
}

export const validScale = (s: number): boolean => Number.isFinite(s) && s >= 0.5 && s <= 4;

export function parseRules(raw: unknown): Rules {
  if (!isRecord(raw)) return emptyRules;
  const builtin = typeof raw["builtin"] === "string" && /^[A-Za-z0-9-]{1,32}$/.test(raw["builtin"]) ? raw["builtin"] : undefined;
  const monitors: Rule[] = [];
  if (!Array.isArray(raw["monitors"])) return builtin ? { monitors, builtin } : emptyRules;
  for (const m of raw["monitors"]) {
    if (!isRecord(m)) continue;
    const make = str(m["make"]), model = str(m["model"]);
    if (make === "" && model === "") continue;
    const r: Rule = { make, model, builtinOff: m["builtinOff"] === true, remember: m["remember"] === true };
    if (isTransform(m["transform"])) r.transform = m["transform"];
    if (typeof m["scale"] === "number" && validScale(m["scale"])) r.scale = m["scale"];
    if (typeof m["mode"] === "string" && modeArg(m["mode"])) r.mode = m["mode"];
    monitors.push(r);
  }
  return builtin ? { monitors, builtin } : { monitors };
}

/** the rules file's text: stable key order, one monitor per entry. */
export function rulesText(rules: Rules): string {
  return JSON.stringify(rules.builtin ? { builtin: rules.builtin, monitors: rules.monitors } : { monitors: rules.monitors }, null, 2) + "\n";
}

export function adoptDisplays(raw: unknown): { state: Displays } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as DisplaysReadback;
  if (!r.backend) return { unavailable: r.error ? r.error : "no niri" };
  if (r.outputs === undefined || r.outputs === null) return undefined;
  const rules = parseRules(r.rules);
  return { state: { outputs: parseOutputs(r.outputs, rules.builtin), rules, confirming: r.confirming === true } };
}

export const scalePresets: readonly number[] = [1, 1.25, 1.5, 1.75, 2];

export const builtinOf = (s: Displays): Output | undefined => s.outputs.find((o) => o.builtin);
export const externalsOf = (s: Displays): Output[] => s.outputs.filter((o) => !o.builtin);

/**
 * an output reference: a connector name, or "builtin" (the panel),
 * "external" (the first external), "main" (the first enabled external, else
 * the panel). the launcher uses the aliases.
 */
export function resolve(ref: OutputRef, s: Displays): Output | undefined {
  if (ref === "builtin") return builtinOf(s);
  if (ref === "external") return externalsOf(s)[0];
  if (ref === "main") return externalsOf(s).filter((o) => o.enabled)[0] ?? builtinOf(s);
  return s.outputs.find((o) => o.name === ref);
}

const refPattern = /^[A-Za-z0-9-]{1,32}$/;
const parseRef = (raw: unknown): OutputRef | undefined => (typeof raw === "string" && refPattern.test(raw) ? raw : undefined);

/** whether turning `name` off would leave nothing enabled. */
export function isLastEnabled(s: Displays, name: string): boolean {
  const on = s.outputs.filter((o) => o.enabled);
  return on.length === 1 && on[0]!.name === name;
}

export type Step = { output: string; action: "on" | "off" | "transform" | "scale" | "mode" | "position"; value?: string };

/** the argv one step runs. values come from resolved targets, never caller text. */
export function stepArgv(step: Step): string[] {
  const base = ["niri", "msg", "output", step.output];
  if (step.action === "on" || step.action === "off") return base.concat([step.action]);
  if (step.action === "position") return base.concat(["position", "set"], String(step.value ?? "0 0").split(" "));
  return base.concat([step.action, String(step.value ?? "")]);
}

/**
 * side by side, top-aligned: the panel at 0,0, enabled externals to its right
 * in name order. returns the position steps for outputs that aren't there yet.
 */
export function positionSteps(s: Displays): Step[] {
  const steps: Step[] = [];
  let x = 0;
  for (const o of s.outputs) {
    if (!o.enabled) continue;
    if (o.x !== x || o.y !== 0) steps.push({ output: o.name, action: "position", value: `${x} 0` });
    x += o.width;
  }
  return steps;
}

const targetName = (ref: OutputRef, s: Displays): string | undefined => resolve(ref, s)?.name;

/** the output a submitted step list named, as the readback has it now. */
const targetOutput = (s: Displays, t: unknown): Output | undefined => {
  const steps = t as Step[];
  return steps.length > 0 ? s.outputs.find((x) => x.name === steps[0]!.output) : undefined;
};
/** settle for a property of an enabled output. */
const settleOn = (s: Displays, t: unknown, matches: (o: Output) => boolean): Settle => {
  const o = targetOutput(s, t);
  if (!o || !o.enabled) return { failed: "disappeared" };
  return matches(o) ? "applied" : "pending";
};
/** a change that would open a prompt while one is open: busy (the open one keeps its rollback). */
const promptBusy = (op: string, input: unknown, s: Displays): StartError | undefined => (s.confirming === true && revertFor(op, input, s, "", 0) !== null ? "busy" : undefined);

const dispSetEnabled: Op<DisplaysOps["setEnabled"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && typeof raw["on"] === "boolean" ? { output, on: raw["on"] } : undefined;
  },
  check: (i, s) => {
    const o = resolve(i.output, s);
    if (!o) return "stale";
    if (!i.on && o.enabled && isLastEnabled(s, o.name)) return "denied";
    return promptBusy("setEnabled", i, s);
  },
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: i.on ? "on" : "off" }],
  noop: (i, s) => resolve(i.output, s)?.enabled === i.on,
  settle: (i, s, r): Settle => {
    const o = targetOutput(s, r.target);
    if (!o) return { failed: "disappeared" };
    return o.enabled === i.on ? "applied" : "pending";
  },
  timeoutMs: 8000,
};

const enabledMatches = (ref: OutputRef, s: Displays, matches: (o: Output) => boolean): boolean => {
  const o = resolve(ref, s);
  return o !== undefined && o.enabled && matches(o);
};
const offRefused = (ref: OutputRef, s: Displays): StartError | undefined => {
  const o = resolve(ref, s);
  return !o ? "stale" : !o.enabled ? "unavailable" : undefined;
};
const currentMode = (o: Output): string => (o.current >= 0 ? modeKey(o.modes[o.current]!) : "");

const dispSetTransform: Op<DisplaysOps["setTransform"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && isTransform(raw["transform"]) ? { output, transform: raw["transform"] } : undefined;
  },
  check: (i, s) => offRefused(i.output, s) ?? promptBusy("setTransform", i, s),
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: "transform", value: i.transform }],
  noop: (i, s) => enabledMatches(i.output, s, (o) => o.transform === i.transform),
  settle: (i, s, r) => settleOn(s, r.target, (o) => o.transform === i.transform),
  timeoutMs: 8000,
};

const sameScale = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
const dispSetScale: Op<DisplaysOps["setScale"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    const scale = raw["scale"];
    return output && typeof scale === "number" && validScale(scale) ? { output, scale: Math.round(scale * 100) / 100 } : undefined;
  },
  check: (i, s) => offRefused(i.output, s) ?? promptBusy("setScale", i, s),
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: "scale", value: String(i.scale) }],
  noop: (i, s) => enabledMatches(i.output, s, (o) => sameScale(o.scale, i.scale)),
  settle: (i, s, r) => settleOn(s, r.target, (o) => sameScale(o.scale, i.scale)),
  timeoutMs: 8000,
};

const dispSetMode: Op<DisplaysOps["setMode"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && typeof raw["mode"] === "string" && modeArg(raw["mode"]) ? { output, mode: raw["mode"] } : undefined;
  },
  check: (i, s) => {
    const refused = offRefused(i.output, s);
    if (refused) return refused;
    return resolve(i.output, s)!.modes.some((m) => modeKey(m) === i.mode) ? promptBusy("setMode", i, s) : "stale";
  },
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: "mode", value: modeArg(i.mode)! }],
  noop: (i, s) => enabledMatches(i.output, s, (o) => currentMode(o) === i.mode),
  settle: (i, s, r) => settleOn(s, r.target, (o) => currentMode(o) === i.mode),
  timeoutMs: 10000,
};

/**
 * the tile's tap: move to the other side. with the panel on and an external
 * connected, the external turns on (if it isn't) and the panel off; else the
 * panel turns on. on goes before off, so something always shows.
 */
export function swapPlan(s: Displays): { steps: Step[]; builtinOn: boolean } | undefined {
  const b = builtinOf(s);
  const ext = externalsOf(s);
  if (!b || ext.length === 0) return undefined;
  if (!b.enabled) return { steps: [{ output: b.name, action: "on" }], builtinOn: true };
  const steps: Step[] = [];
  for (const e of ext) if (!e.enabled) steps.push({ output: e.name, action: "on" });
  steps.push({ output: b.name, action: "off" });
  return { steps, builtinOn: false };
}
const dispSwap: Op<null, Displays> = {
  parse: (raw) => (raw === null ? null : undefined),
  check: (_i, s) => (swapPlan(s) ? promptBusy("swap", null, s) : "unavailable"),
  target: (_i, s) => swapPlan(s)!.steps,
  settle: (_i, s, r): Settle => {
    for (const step of r.target as Step[]) {
      const o = s.outputs.find((x) => x.name === step.output);
      if (!o) return { failed: "disappeared" };
      if (o.enabled !== (step.action === "on")) return "pending";
    }
    return "applied";
  },
  timeoutMs: 10000,
};

export const sameMonitor = (r: { make: string; model: string }, o: { make: string; model: string }): boolean => r.make === o.make && r.model === o.model;
export const ruleFor = (rules: Rules, o: Output): Rule | undefined => rules.monitors.find((r) => sameMonitor(r, o));

/** a rule snapshotting the output's current transform/scale/mode. */
function snapshot(base: Rule, o: Output): Rule {
  const r: Rule = { make: base.make, model: base.model, builtinOff: base.builtinOff, remember: base.remember };
  if (!r.remember) return r;
  r.transform = o.transform;
  r.scale = o.scale;
  if (o.current >= 0) r.mode = modeKey(o.modes[o.current]!);
  return r;
}

/** the rules with one monitor's flag changed; a monitor with nothing left to remember is dropped. */
export function withRule(rules: Rules, o: Output, key: "builtinOff" | "remember", on: boolean): Rules {
  const prev = ruleFor(rules, o) ?? { make: o.make, model: o.model, builtinOff: false, remember: false };
  const next = snapshot(Object.assign({}, prev, key === "builtinOff" ? { builtinOff: on } : { remember: on }), o);
  const rest = rules.monitors.filter((r) => !sameMonitor(r, o));
  const monitors = next.builtinOff || next.remember ? rest.concat([next]) : rest;
  return rules.builtin ? { monitors, builtin: rules.builtin } : { monitors };
}

const dispSetRule: Op<DisplaysOps["setRule"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    const key = raw["key"];
    return output && (key === "builtinOff" || key === "remember") && typeof raw["on"] === "boolean" ? { output, key, on: raw["on"] } : undefined;
  },
  check: (i, s) => {
    const o = resolve(i.output, s);
    return !o ? "stale" : o.builtin ? "invalid" : undefined;
  },
  // the driver writes exactly this text; settle reads the file back.
  target: (i, s) => ({ text: rulesText(withRule(s.rules, resolve(i.output, s)!, i.key, i.on)) }),
  noop: (i, s) => {
    const r = ruleFor(s.rules, resolve(i.output, s)!);
    return (r ? r[i.key] : false) === i.on;
  },
  settle: (_i, s, r): Settle => (rulesText(s.rules) === (r.target as { text: string }).text ? "applied" : "pending"),
  timeoutMs: 5000,
};

/** games (gamescope, Steam's big picture) to one output: the driver finds the windows. */
const dispSendGames: Op<DisplaysOps["sendGames"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output ? { output } : undefined;
  },
  check: (i, s) => offRefused(i.output, s),
  target: (i, s) => ({ output: targetName(i.output, s)! }),
  // a move has no readback in outputs: the next readback (the driver rereads after) settles it.
  settle: (): Settle => "applied",
  timeoutMs: 5000,
};
/** app ids "send games here" moves. */
export const gameAppIds: readonly string[] = ["gamescope", "steam"];
/** window ids to move, from `niri msg --json windows`. */
export function gameWindows(raw: unknown): number[] {
  const ids: number[] = [];
  for (const w of Array.isArray(raw) ? raw : []) {
    if (!isRecord(w) || typeof w["id"] !== "number") continue;
    const app = str(w["app_id"]);
    if (gameAppIds.indexOf(app) >= 0 || /^steam_app_\d+$/.test(app)) ids.push(w["id"]);
  }
  return ids;
}

// ---- the revert prompt: a change you can't see to undo undoes itself.

export const revertMs = 15000;
/** `undo` runs through the reconciler's queue: its offs are guarded like any other. */
export type Revert = { request: string; output: string; label: string; undo: Step[]; deadline: number };

/** the panel back on, at the orientation it had. */
const panelBack = (b: Output): Step[] => (b.transform !== "normal" ? [{ output: b.name, action: "on" }, { output: b.name, action: "transform", value: b.transform }] : [{ output: b.name, action: "on" }]);

/**
 * the prompt an accepted change opens, or null. transform, scale and mode
 * changes revert to what was; turning the panel off (alone or by the swap)
 * reverts by turning it back on.
 */
export function revertFor(op: string, input: unknown, before: Displays, request: string, now: number): Revert | null {
  if (op === "swap") return revertForSwap(before, request, now);
  if (!isRecord(input) || typeof input["output"] !== "string") return null;
  const o = resolve(input["output"], before);
  if (!o) return null;
  const make = (undo: Step[], label: string): Revert => ({ request, output: o.name, label, undo, deadline: now + revertMs });
  if (op === "setTransform" && o.enabled) return make([{ output: o.name, action: "transform", value: o.transform }], "orientation");
  if (op === "setScale" && o.enabled) return make([{ output: o.name, action: "scale", value: String(o.scale) }], "scale");
  if (op === "setMode" && o.enabled && o.current >= 0) return make([{ output: o.name, action: "mode", value: modeArg(modeKey(o.modes[o.current]!))! }], "resolution");
  if (op === "setEnabled" && o.builtin && o.enabled && input["on"] === false) return make(panelBack(o), "built-in display off");
  return null;
}
/** the swap turning the panel off: the panel back on, then the externals it turned on off again. */
export function revertForSwap(before: Displays, request: string, now: number): Revert | null {
  const plan = swapPlan(before);
  const b = builtinOf(before);
  if (!plan || plan.builtinOn || !b) return null;
  const undo = panelBack(b);
  for (const s of plan.steps) if (s.action === "on") undo.push({ output: s.output, action: "off" });
  return { request, output: b.name, label: "built-in display off", undo, deadline: now + revertMs };
}
export const revertLeft = (r: Revert, now: number): number => Math.max(0, Math.ceil((r.deadline - now) / 1000));

// ---- the reconciler: one state machine for everything that changes outputs.
//
// DisplaysProvider.qml is a thin executor: it feeds events in (reads, step
// exits, udev, screens, ConfigLoaded, the rules file, ops, the prompt) and
// runs the effects that come out (one niri step, one read, single-shot
// timers, the rules write, the pending-change file). every mutation (a tap,
// ipc, the launcher, a monitor's rule, the failsafe, an undo) is a job in one
// queue: one step at a time, each followed by a read.
//
// the invariant: `off` is only sent when the read right before it (after the
// last step finished) shows another output enabled; and whenever no external
// is enabled the built-in is turned back on (retried with backoff while it
// stays off). timers only run while something is unsafe, unconfirmed or
// settling after an event: nothing polls while nothing changes.

export type CtlJob = { request: string; kind: "user" | "rule" | "safety" | "undo" | "place"; steps: Step[]; i: number; tries: number;
  /** the step whose off a fresh read was asked for: off checks the read after it. */
  checked: number;
};
export type Ctl = {
  /** last good `niri msg --json outputs`, as read; null before the first. */
  outputs: unknown;
  state: Displays | null;
  /** the last read finished after the last step: guards may trust it. */
  fresh: boolean;
  reading: boolean;
  readWanted: boolean;
  readFails: number;
  /** settle reads left after an event (an unplug niri hasn't seen yet). */
  followups: number;
  error: string;
  rules: Rules;
  rulesLoaded: boolean;
  /** a rules write in flight; `saved` once the write landed (the next load is its readback). */
  saving: { request: string; text: string; saved: boolean } | null;
  /** connected monitors (name|make|model) whose rules have been applied. */
  known: string[];
  queue: CtlJob[];
  job: CtlJob | null;
  running: boolean;
  revert: Revert | null;
  /** an unconfirmed change found at start: undone after the first read. */
  rollback: Step[] | null;
  panelTries: number;
  panelWait: boolean;
  panelDue: boolean;
  notified: boolean;
  watcherDelay: number;
  watcherSince: number;
  builtinTransform: Transform;
  lastPlaced: string;
};

export type CtlEvent =
  | { kind: "start"; now: number; persisted: unknown }
  | { kind: "read"; now: number; ok: boolean; outputs?: unknown }
  | { kind: "ran"; now: number; ok: boolean; detail?: string }
  | { kind: "udev"; now: number }
  | { kind: "screens"; now: number }
  | { kind: "configLoaded"; now: number }
  | { kind: "watcherExited"; now: number }
  | { kind: "timer"; now: number; name: string }
  | { kind: "rulesLoaded"; now: number; ok: boolean; text?: string }
  | { kind: "rulesSaved"; now: number; ok: boolean }
  | { kind: "op"; now: number; request: string; op: string; input: unknown; target: unknown }
  | { kind: "keep"; now: number }
  | { kind: "revert"; now: number }
  | { kind: "tick"; now: number };

export type CtlEffect =
  | { kind: "read" }
  | { kind: "run"; argv: string[]; step: Step }
  | { kind: "timer"; name: "read" | "panel" | "watcher"; ms: number }
  | { kind: "watch" }
  | { kind: "writeRules"; text: string }
  | { kind: "reloadRules" }
  | { kind: "persist"; revert: Revert | null }
  | { kind: "failed"; request: string; reason: "denied" | "disappeared" | "driver" }
  | { kind: "notify"; text: string }
  | { kind: "games"; request: string; output: string }
  | { kind: "log"; text: string };

/** reads after a drm event or a screen change: the first is the debounce. */
export const settleReadsMs: readonly number[] = [400, 1200, 3000];
/** off waits this long (doubling) for a read that shows another output on. */
export const offWaitMs = 250;
export const offTries = 4;
/** the failsafe's fast retries; then one notice and one try a minute while it stays unsafe. */
export const panelFastTries = 5;
export const panelSlowMs = 60000;
export const readRetryMaxMs = 30000;
export const readTriesCold = 5;
export const watcherRetryMaxMs = 60000;

export function ctlInit(): Ctl {
  return {
    outputs: null,
    state: null,
    fresh: false,
    reading: false,
    readWanted: false,
    readFails: 0,
    followups: 0,
    error: "",
    rules: emptyRules,
    rulesLoaded: false,
    saving: null,
    known: [],
    queue: [],
    job: null,
    running: false,
    revert: null,
    rollback: null,
    panelTries: 0,
    panelWait: false,
    panelDue: false,
    notified: false,
    watcherDelay: 0,
    watcherSince: 0,
    builtinTransform: "normal",
    lastPlaced: "",
  };
}

/** an undo queued or running: still not a settled state to build on. */
const undoing = (c: Ctl): boolean => (c.job !== null && c.job.kind === "undo") || c.queue.some((j) => j.kind === "undo");

/** what the registry reads: outputs + last-good rules, and whether a change awaits confirmation. */
export function ctlReadback(c: Ctl): DisplaysReadback | null {
  if (c.outputs === null) return c.error !== "" ? { backend: false, outputs: null, error: c.error } : null;
  return { backend: true, outputs: c.outputs, rules: c.rules, confirming: c.revert !== null || c.rollback !== null || undoing(c) };
}

const stepPattern = /^[A-Za-z0-9-]{1,32}$/;
const stepActions = ["on", "off", "transform", "scale", "mode", "position"];
function parseStep(raw: unknown): Step | undefined {
  if (!isRecord(raw)) return undefined;
  const output = raw["output"], action = raw["action"], value = raw["value"];
  if (typeof output !== "string" || !stepPattern.test(output) || typeof action !== "string" || stepActions.indexOf(action) < 0) return undefined;
  const step: Step = { output, action: action as Step["action"] };
  if (value !== undefined) {
    if (typeof value !== "string" || !/^[A-Za-z0-9 .@x-]{1,32}$/.test(value)) return undefined;
    step.value = value;
  }
  return step;
}
/** the pending-change file's content, or null if it isn't one. */
export function parseRevert(raw: unknown): Revert | null {
  if (!isRecord(raw) || !Array.isArray(raw["undo"])) return null;
  const undo: Step[] = [];
  for (const s of raw["undo"]) {
    const step = parseStep(s);
    if (!step) return null;
    undo.push(step);
  }
  if (undo.length === 0) return null;
  return { request: str(raw["request"]), output: str(raw["output"]), label: str(raw["label"]), undo, deadline: num(raw["deadline"]) };
}

/** no external on and the panel off (or, without a panel, nothing on): the failsafe's trigger. */
export function isDark(s: Displays): boolean {
  const b = builtinOf(s);
  if (b) return !b.enabled && !externalsOf(s).some((o) => o.enabled);
  return s.outputs.length > 0 && !s.outputs.some((o) => o.enabled);
}

const monitorKey = (o: Output): string => `${o.name}|${o.make}|${o.model}`;
const otherEnabled = (s: Displays, name: string): boolean => s.outputs.some((o) => o.enabled && o.name !== name);

/**
 * the steps a newly connected monitor's rule calls for: its remembered mode,
 * scale and transform, then the panel off if asked (only with it on; the off
 * step is still guarded when it runs).
 */
export function ruleSteps(s: Displays, fresh: readonly Output[]): Step[] {
  const steps: Step[] = [];
  const b = builtinOf(s);
  let panelOff = false;
  for (const o of fresh) {
    const r = ruleFor(s.rules, o);
    if (!r || !o.enabled) continue;
    if (r.remember) {
      if (r.mode && (o.current < 0 || modeKey(o.modes[o.current]!) !== r.mode) && o.modes.some((m) => modeKey(m) === r.mode))
        steps.push({ output: o.name, action: "mode", value: modeArg(r.mode)! });
      if (r.scale !== undefined && !sameScale(o.scale, r.scale)) steps.push({ output: o.name, action: "scale", value: String(r.scale) });
      if (r.transform && o.transform !== r.transform) steps.push({ output: o.name, action: "transform", value: r.transform });
    }
    if (r.builtinOff) panelOff = true;
  }
  if (panelOff && b && b.enabled) steps.push({ output: b.name, action: "off" });
  return steps;
}

/**
 * rules that follow a confirmed change: every remembered, enabled monitor
 * whose rules already applied gets its snapshot updated. null: no change.
 */
export function followRules(s: Displays, known: readonly string[]): Rules | null {
  let changed = false;
  const monitors = s.rules.monitors.map((r) => {
    if (!r.remember) return r;
    const o = s.outputs.find((x) => !x.builtin && x.enabled && sameMonitor(r, x));
    if (!o || known.indexOf(monitorKey(o)) < 0) return r;
    const snap = snapshot(r, o);
    if (JSON.stringify(snap) === JSON.stringify(r)) return r;
    changed = true;
    return snap;
  });
  return changed ? (s.rules.builtin ? { monitors, builtin: s.rules.builtin } : { monitors }) : null;
}

/** one event in, the next state and what to do out. never throws on odd input. */
export function ctlStep(prev: Ctl, e: CtlEvent): { ctl: Ctl; effects: CtlEffect[] } {
  const c: Ctl = Object.assign({}, prev);
  c.queue = prev.queue.slice();
  c.known = prev.known.slice();
  if (prev.job) c.job = Object.assign({}, prev.job);
  const fx: CtlEffect[] = [];
  const log = (text: string): void => {
    fx.push({ kind: "log", text });
  };

  const requestRead = (): void => {
    if (c.reading || c.running) {
      c.readWanted = true;
      return;
    }
    c.reading = true;
    c.readWanted = false;
    fx.push({ kind: "read" });
  };

  const persist = (r: Revert | null): void => {
    fx.push({ kind: "persist", revert: r });
  };

  const startUndo = (undo: Step[]): void => {
    c.queue.unshift({ request: "", kind: "undo", steps: undo, i: 0, tries: 0, checked: -1 });
  };

  const follow = (): void => {
    if (!c.state || !c.rulesLoaded || c.saving) return;
    const next = followRules(Object.assign({}, c.state, { rules: c.rules }), c.known);
    if (next) {
      const text = rulesText(next);
      c.saving = { request: "", text, saved: false };
      fx.push({ kind: "writeRules", text });
    }
  };

  const finishJob = (ok: boolean): void => {
    const job = c.job;
    c.job = null;
    if (!job) return;
    if (job.kind === "undo") persist(null);
    if (c.revert !== null && job.request !== "" && job.request === c.revert.request && !ok) {
      // the change didn't go through as asked: go back to what was.
      log(`displays: ${c.revert.label} didn't apply, reverting`);
      const undo = c.revert.undo;
      c.revert = null;
      startUndo(undo);
    } else if (ok && job.kind === "user" && (c.revert === null || c.revert.request !== job.request)) follow();
  };

  /** the next safe step of the current job, or a read/wait before it. */
  const advance = (): void => {
    const job = c.job!;
    const s = c.state!;
    while (job.i < job.steps.length) {
      const step = job.steps[job.i]!;
      const o = s.outputs.find((x) => x.name === step.output);
      if (!o) {
        if (job.request !== "") fx.push({ kind: "failed", request: job.request, reason: "disappeared" });
        if (job.kind === "user") {
          finishJob(false);
          return;
        }
        job.i += 1;
        continue;
      }
      if (step.action === "off") {
        if (!o.enabled) {
          job.i += 1;
          continue;
        }
        if (job.checked !== job.i || !c.fresh) {
          job.checked = job.i;
          c.fresh = false;
          requestRead();
          return;
        }
        if (!otherEnabled(s, o.name)) {
          if (job.tries < offTries) {
            job.tries += 1;
            c.fresh = false;
            fx.push({ kind: "timer", name: "read", ms: offWaitMs * Math.pow(2, job.tries - 1) });
            return;
          }
          log(`displays: not turning ${o.name} off: nothing else is on`);
          if (job.request !== "") fx.push({ kind: "failed", request: job.request, reason: "denied" });
          finishJob(false);
          return;
        }
      }
      if (step.action === "on" && o.enabled) {
        job.i += 1;
        continue;
      }
      if (step.action !== "on" && step.action !== "off" && !o.enabled) {
        // a property of an output that's off now: nothing to set.
        if (job.kind === "user") {
          if (job.request !== "") fx.push({ kind: "failed", request: job.request, reason: "disappeared" });
          finishJob(false);
          return;
        }
        job.i += 1;
        continue;
      }
      c.running = true;
      job.tries = 0;
      fx.push({ kind: "run", argv: stepArgv(step), step });
      return;
    }
    finishJob(true);
  };

  /** what the readback calls for on its own; jobs it adds go to the queue. */
  const reconcile = (): void => {
    const s = c.state!;
    const b = builtinOf(s);
    const connected = externalsOf(s);
    // a monitor that left forgets its applied rules: plugging it back applies them again.
    c.known = c.known.filter((k) => connected.some((o) => monitorKey(o) === k));
    // 1. the failsafe: no external on → the panel on. no panel: something on.
    if (!isDark(s)) {
      c.panelTries = 0;
      c.panelWait = false;
      c.panelDue = false;
      c.notified = false;
    } else if (!c.queue.some((j) => j.kind === "safety")) {
      if (c.panelWait) return;
      if (c.panelTries > 0 && !c.panelDue) {
        if (c.panelTries >= panelFastTries && !c.notified) {
          c.notified = true;
          fx.push({ kind: "notify", text: "The built-in display won't turn on. Plug in a monitor or restart niri." });
          log("displays: the failsafe keeps failing, retrying once a minute");
        }
        c.panelWait = true;
        fx.push({ kind: "timer", name: "panel", ms: c.panelTries >= panelFastTries ? panelSlowMs : 500 * Math.pow(2, c.panelTries - 1) });
        return;
      }
      c.panelDue = false;
      c.panelTries += 1;
      const target = b ?? s.outputs[0]!;
      const steps: Step[] = [{ output: target.name, action: "on" }];
      if (b && c.builtinTransform !== "normal") steps.push({ output: b.name, action: "transform", value: c.builtinTransform });
      log(`displays: nothing else on, turning ${target.name} on (try ${c.panelTries})`);
      c.queue.unshift({ request: "", kind: "safety", steps, i: 0, tries: 0, checked: -1 });
      return;
    }
    if (c.queue.length > 0) return;
    // 2. a change that was never confirmed before a restart: undo it.
    if (c.rollback !== null) {
      log("displays: undoing a change that was never kept");
      startUndo(c.rollback);
      c.rollback = null;
      return;
    }
    // a change awaiting keep/revert: nothing automatic on top of it.
    if (c.revert !== null) return;
    // 3. monitors connected since their rules last applied (needs the rules).
    if (!c.rulesLoaded) return;
    const fresh = connected.filter((o) => c.known.indexOf(monitorKey(o)) < 0);
    if (fresh.length > 0) {
      for (const o of fresh) c.known.push(monitorKey(o));
      const steps = ruleSteps(Object.assign({}, s, { rules: c.rules }), fresh);
      if (steps.length > 0) {
        log("displays: applying " + steps.map((x) => x.output + " " + x.action + (x.value ? " " + x.value : "")).join(", "));
        c.queue.push({ request: "", kind: "rule", steps, i: 0, tries: 0, checked: -1 });
        return;
      }
    }
    // 4. side by side, once per layout: a compositor placing differently can't loop us.
    const place = positionSteps(s);
    const key = JSON.stringify(place);
    if (place.length > 0 && key !== c.lastPlaced) {
      c.lastPlaced = key;
      c.queue.push({ request: "", kind: "place", steps: place, i: 0, tries: 0, checked: -1 });
    }
  };

  const pump = (): void => {
    if (c.running || c.reading || c.state === null) return;
    // dark mid-job (an unplug): drop the job, the failsafe goes first.
    if (c.job !== null && c.job.kind !== "safety" && isDark(c.state)) {
      log("displays: no display on, dropping the change in progress");
      if (c.job.request !== "") fx.push({ kind: "failed", request: c.job.request, reason: "disappeared" });
      finishJob(false);
    }
    if (c.job === null) {
      reconcile();
      const next = c.queue.shift();
      if (!next) return;
      c.job = Object.assign({}, next);
    }
    advance();
    // a job that finished without running anything: look again.
    if (c.job === null && !c.running && !c.reading && c.queue.length > 0) pump();
  };

  const settleReads = (): void => {
    c.followups = settleReadsMs.length - 1;
    fx.push({ kind: "timer", name: "read", ms: settleReadsMs[0]! });
  };

  switch (e.kind) {
    case "start": {
      const r = parseRevert(e.persisted);
      if (r) c.rollback = r.undo;
      c.watcherSince = e.now;
      fx.push({ kind: "watch" });
      requestRead();
      break;
    }
    case "read": {
      c.reading = false;
      if (!e.ok) {
        c.readFails += 1;
        if (c.outputs === null) c.error = "no niri";
        // never read anything: no niri here; stop after a few tries (a udev event or a screen change tries again).
        if (c.outputs === null && c.readFails > readTriesCold) break;
        fx.push({ kind: "timer", name: "read", ms: Math.min(readRetryMaxMs, 500 * Math.pow(2, c.readFails - 1)) });
        break;
      }
      const adopted = adoptDisplays({ backend: true, outputs: e.outputs, rules: c.rules });
      if (!adopted || !("state" in adopted)) {
        c.readFails += 1;
        fx.push({ kind: "timer", name: "read", ms: Math.min(readRetryMaxMs, 500 * Math.pow(2, c.readFails - 1)) });
        break;
      }
      c.readFails = 0;
      c.error = "";
      c.outputs = e.outputs;
      c.state = adopted.state;
      c.fresh = true;
      const b = builtinOf(c.state);
      if (b && b.enabled) c.builtinTransform = b.transform;
      if (c.followups > 0) {
        const delay = settleReadsMs[settleReadsMs.length - c.followups]!;
        c.followups -= 1;
        fx.push({ kind: "timer", name: "read", ms: delay });
      }
      if (c.readWanted) {
        requestRead();
        break;
      }
      pump();
      break;
    }
    case "ran": {
      c.running = false;
      c.fresh = false;
      const job = c.job;
      if (!e.ok) {
        log("displays: step failed" + (e.detail ? ": " + e.detail : ""));
        if (job && job.request !== "") fx.push({ kind: "failed", request: job.request, reason: "driver" });
        finishJob(false);
      } else if (job) job.i += 1;
      requestRead();
      break;
    }
    case "udev":
    case "screens":
      settleReads();
      break;
    case "configLoaded":
      // a reload resets transient output settings: apply rules again.
      c.known = [];
      c.lastPlaced = "";
      settleReads();
      break;
    case "watcherExited": {
      c.watcherDelay = e.now - c.watcherSince > 30000 || c.watcherDelay === 0 ? 1000 : Math.min(watcherRetryMaxMs, c.watcherDelay * 2);
      log(`displays: udev watcher exited, restarting in ${c.watcherDelay} ms`);
      fx.push({ kind: "timer", name: "watcher", ms: c.watcherDelay });
      requestRead();
      break;
    }
    case "timer":
      if (e.name === "watcher") {
        c.watcherSince = e.now;
        fx.push({ kind: "watch" });
        requestRead();
      } else if (e.name === "panel") {
        c.panelWait = false;
        c.panelDue = true;
        requestRead();
      } else requestRead();
      break;
    case "rulesLoaded": {
      let raw: unknown = undefined;
      if (e.ok && typeof e.text === "string") {
        try {
          raw = JSON.parse(e.text);
        } catch (_) {
          raw = undefined;
        }
      }
      if (raw !== undefined && isRecord(raw)) {
        c.rules = parseRules(raw);
        if (c.saving && rulesText(c.rules) === c.saving.text) c.saving = null;
        else if (c.saving && c.saving.saved) {
          // our write landed but the file says something else: it didn't stick.
          if (c.saving.request !== "") fx.push({ kind: "failed", request: c.saving.request, reason: "driver" });
          c.saving = null;
        }
      } else if (e.ok) log("displays: the rules file isn't JSON, keeping the last good rules");
      else if (c.saving && c.saving.saved) {
        if (c.saving.request !== "") fx.push({ kind: "failed", request: c.saving.request, reason: "driver" });
        c.saving = null;
      }
      c.rulesLoaded = true;
      if (c.state) c.state = Object.assign({}, c.state, { rules: c.rules });
      pump();
      break;
    }
    case "rulesSaved":
      if (!c.saving) break;
      if (e.ok) {
        c.saving = Object.assign({}, c.saving, { saved: true });
        fx.push({ kind: "reloadRules" });
      }
      else {
        log("displays: couldn't write the rules file, keeping the last good rules");
        if (c.saving.request !== "") fx.push({ kind: "failed", request: c.saving.request, reason: "driver" });
        c.saving = null;
      }
      break;
    case "op": {
      if (e.op === "setRule") {
        const text = isRecord(e.target) && typeof e.target["text"] === "string" ? e.target["text"] : "";
        if (text === "" || c.saving) {
          fx.push({ kind: "failed", request: e.request, reason: "driver" });
          break;
        }
        c.saving = { request: e.request, text, saved: false };
        fx.push({ kind: "writeRules", text });
        break;
      }
      if (e.op === "sendGames") {
        const output = isRecord(e.target) && typeof e.target["output"] === "string" ? e.target["output"] : "";
        fx.push({ kind: "games", request: e.request, output });
        break;
      }
      const steps: Step[] = [];
      for (const raw of Array.isArray(e.target) ? e.target : []) {
        const st = parseStep(raw);
        if (st) steps.push(st);
      }
      if (steps.length === 0 || c.state === null) {
        fx.push({ kind: "failed", request: e.request, reason: "driver" });
        break;
      }
      const r = revertFor(e.op, e.input, c.state, e.request, e.now);
      if (r) {
        if (c.revert !== null || c.rollback !== null) {
          fx.push({ kind: "failed", request: e.request, reason: "denied" });
          break;
        }
        // written before the change runs: a restart mid-change undoes it.
        c.revert = r;
        persist(r);
      }
      c.queue.push({ request: e.request, kind: "user", steps, i: 0, tries: 0, checked: -1 });
      pump();
      break;
    }
    case "keep":
      if (c.revert === null) break;
      c.revert = null;
      persist(null);
      follow();
      pump();
      break;
    case "revert":
    case "tick": {
      if (c.revert === null) break;
      if (e.kind === "tick" && e.now < c.revert.deadline) break;
      const undo = c.revert.undo;
      log(`displays: reverting ${c.revert.label}`);
      // the change itself stops at the step it's on.
      if (c.job && c.job.request === c.revert.request) c.job.steps = c.job.steps.slice(0, c.running ? c.job.i + 1 : c.job.i);
      c.revert = null;
      startUndo(undo);
      pump();
      break;
    }
  }
  return { ctl: c, effects: fx };
}


// ---- presentation.

export function outputLabel(o: Output): string {
  if (o.builtin) return "Built-in";
  return o.model !== "" ? o.model : o.make !== "" ? o.make : o.name;
}
export function modeLabel(m: Mode): string {
  return `${m.width}×${m.height} · ${Math.round(m.refresh / 1000)} Hz`;
}
/** distinct modes, largest first, then fastest; at most `limit`, the current one always in. */
export function modeChoices(o: Output, limit: number): Mode[] {
  const seen: Record<string, boolean> = {};
  const all: Mode[] = [];
  for (const m of o.modes) {
    const k = modeKey(m);
    if (seen[k]) continue;
    seen[k] = true;
    all.push(m);
  }
  all.sort((a, b) => b.width * b.height - a.width * a.height || b.refresh - a.refresh);
  const cur = o.current >= 0 ? modeKey(o.modes[o.current]!) : "";
  const picked = all.slice(0, limit);
  if (cur !== "" && !picked.some((m) => modeKey(m) === cur)) {
    const c = all.find((m) => modeKey(m) === cur);
    if (c) picked[picked.length - 1] = c;
  }
  return picked;
}

/** the tile shows only with more than one output connected. */
export const tileShown = (s: Displays | null): boolean => s !== null && s.outputs.length >= 2;

export function displaysSummary(s: Displays): string {
  const n = s.outputs.length;
  const b = builtinOf(s);
  const parts = [n === 1 ? "1 display" : `${n} displays`];
  if (b && !b.enabled) parts.push("built-in off");
  else if (n > 1 && externalsOf(s).every((o) => !o.enabled)) parts.push("external off");
  return parts.join(" · ");
}

const dispCall = <K extends keyof DisplaysOps>(op: K, input: DisplaysOps[K]): Call<DisplaysOps> => ({ op, input }) as Call<DisplaysOps>;

function outputSection(s: Displays, o: Output): Section<DisplaysOps> {
  const rows: Row<DisplaysOps>[] = [];
  rows.push({ key: `${o.name}:on`, kind: "toggle", label: "On", checked: o.enabled, action: dispCall("setEnabled", { output: o.name, on: !o.enabled }) });
  if (o.enabled) {
    rows.push({
      key: `${o.name}:rotate`,
      kind: "segments",
      label: "Orientation",
      options: rotations.map((t) => ({ key: t, label: rotationLabels[t]!, checked: o.transform === t, action: dispCall("setTransform", { output: o.name, transform: t }) })),
    });
    const presets = scalePresets.some((p) => sameScale(p, o.scale)) ? scalePresets : scalePresets.concat([o.scale]).sort((a, b) => a - b);
    rows.push({
      key: `${o.name}:scale`,
      kind: "segments",
      label: "Scale",
      options: presets.map((p) => ({ key: String(p), label: `${p}×`, checked: sameScale(p, o.scale), action: dispCall("setScale", { output: o.name, scale: p }) })),
    });
    const cur = o.current >= 0 ? modeKey(o.modes[o.current]!) : "";
    for (const m of modeChoices(o, 5)) {
      const k = modeKey(m);
      rows.push({ key: `${o.name}:mode:${k}`, kind: "choice", label: modeLabel(m), checked: k === cur, action: dispCall("setMode", { output: o.name, mode: k }) });
    }
  }
  if (!o.builtin) {
    const r = ruleFor(s.rules, o);
    rows.push({ key: `${o.name}:builtinOff`, kind: "toggle", label: "Turn off built-in while connected", checked: !!r && r.builtinOff, action: dispCall("setRule", { output: o.name, key: "builtinOff", on: !(r && r.builtinOff) }) });
    rows.push({ key: `${o.name}:remember`, kind: "toggle", label: "Remember orientation and scale", checked: !!r && r.remember, action: dispCall("setRule", { output: o.name, key: "remember", on: !(r && r.remember) }) });
    if (o.enabled) rows.push({ key: `${o.name}:games`, kind: "button", label: "Move games here", action: dispCall("sendGames", { output: o.name }) });
  }
  return { title: `${outputLabel(o)} · ${o.name}`, rows };
}

export const displays = {
  id: "displays",
  title: "Displays",
  keywords: ["displays", "monitor", "screen", "external", "rotate", "orientation", "resolution", "scale", "built-in"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: dispSetEnabled, setTransform: dispSetTransform, setScale: dispSetScale, setMode: dispSetMode, swap: dispSwap, setRule: dispSetRule, sendGames: dispSendGames },
  adopt: adoptDisplays,
  publish: (s: Displays) => ({
    outputs: s.outputs.map((o) => ({
      name: o.name,
      make: o.make,
      model: o.model,
      builtin: o.builtin,
      enabled: o.enabled,
      mode: o.current >= 0 ? modeKey(o.modes[o.current]!) : null,
      modes: modeChoices(o, 64).map(modeKey),
      scale: o.scale,
      transform: o.transform,
      logical: o.enabled ? { x: o.x, y: o.y, width: o.width, height: o.height } : null,
      vrr: o.vrr,
    })),
    rules: s.rules.monitors,
  }),
  face: (s: Displays): Face => ({ symbol: s.outputs.length > 1 ? "display.2" : "display", summary: displaysSummary(s) }),
  sections: (s: Displays): readonly Section<DisplaysOps>[] => s.outputs.map((o) => outputSection(s, o)),
} satisfies Vertical<Displays, DisplaysOps>;
