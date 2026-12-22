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
import type { Call, Confirm, Face, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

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
/** niri turns counter-clockwise; Qt's rotation is clockwise. */
const rotationDegrees: Readonly<Record<string, number>> = { normal: 0, "90": -90, "180": 180, "270": 90 };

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
  /** whether the output can do variable refresh rate: the mode's rate is then a maximum. */
  vrrSupported: boolean;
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
  setVrr: { output: OutputRef; on: boolean };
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
    vrrSupported: raw["vrr_supported"] === true,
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

export type Step = { output: string; action: "on" | "off" | "transform" | "scale" | "mode" | "position" | "vrr"; value?: string };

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
 * variable refresh rate: `niri msg output <o> vrr on|off` (no --on-demand:
 * always on, like the config's `variable-refresh-rate`). no keep/revert
 * prompt: the picture stays, only the rate below the mode's maximum varies.
 */
const dispSetVrr: Op<DisplaysOps["setVrr"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && typeof raw["on"] === "boolean" ? { output, on: raw["on"] } : undefined;
  },
  check: (i, s) => {
    const refused = offRefused(i.output, s);
    if (refused) return refused;
    return resolve(i.output, s)!.vrrSupported ? undefined : "unavailable";
  },
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: "vrr", value: i.on ? "on" : "off" }],
  noop: (i, s) => enabledMatches(i.output, s, (o) => o.vrr === i.on),
  settle: (i, s, r) => settleOn(s, r.target, (o) => o.vrr === i.on),
  timeoutMs: 8000,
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
    // a snapshot only ever records kept, verified settings: not while a change awaits keep/revert.
    return !o ? "stale" : o.builtin ? "invalid" : s.confirming === true && i.key === "remember" && i.on ? "busy" : undefined;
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


// ---- the reconciler.
//
// DisplaysProvider.qml is a thin executor: it feeds events in (reads, step
// exits, udev, screens, ConfigLoaded, the rules file, ops, the prompt, the
// pending file's writes) and runs the effects that come out.
//
// three layers, in the order every fresh readback meets them:
//
// 1. safety (safetyPlan): no queue, no rules, no pending file. whenever no
//    output is on, or no external is on, the built-in is turned on, on its
//    own process, and reread after a backoff (1 s, 2 s, … 60 s) until a
//    readback shows it on; then the timer is cancelled.
// 2. freshness: every topology or config event bumps `gen`. a read started
//    under an older gen is thrown away and read again. an `off` runs only on
//    a readback of the current gen, taken after the last step, that shows
//    another output on.
// 3. jobs: one at a time (a tap, ipc, the launcher, a monitor's rule, an
//    undo). a change that opens the keep/revert prompt captures its undo when
//    it starts, writes it to the pending file and waits for the write before
//    its first step. the file is cleared on keep, or once a readback shows
//    the undo applied.

export type CtlJob = {
  request: string;
  kind: "user" | "rule" | "undo" | "place" | "wake";
  op: string;
  input: unknown;
  steps: Step[];
  i: number;
  tries: number;
  /** a rule's built-in off: the external its prompt shows on. "" for none. */
  promptOn: string;
  /** c.revert is this job's: a failure undoes it. */
  prompting: boolean;
};
export type Safety = { tries: number; armed: boolean; notified: boolean };
export const safetyIdle: Safety = { tries: 0, armed: false, notified: false };
/** an undo not yet seen applied by a readback: the pending file stays until it is. */
export type Rollback = { undo: Step[]; ran: boolean; tries: number; wait: boolean };
/** the pending file: bound to the niri session and to each output's identity. */
export type Pending = { session: string; ids: { name: string; id: string }[]; revert: Revert };
export type Ctl = {
  /** last good `niri msg --json outputs`; null before the first. */
  outputs: unknown;
  state: Displays | null;
  /** topology/config generation: bumps on udev, screens, ConfigLoaded. */
  gen: number;
  /** the last read is of the current gen and came after the last step. */
  fresh: boolean;
  reading: boolean;
  readWanted: boolean;
  readFails: number;
  followups: number;
  error: string;
  rules: Rules;
  rulesLoaded: boolean;
  saving: { request: string; text: string; saved: boolean } | null;
  known: string[];
  queue: CtlJob[];
  job: CtlJob | null;
  running: boolean;
  revert: Revert | null;
  rollback: Rollback | null;
  /** the pending file found at start, checked against the first readback. */
  found: Pending | null;
  session: string;
  /** the pending write the current job waits for; 0: none. */
  persisting: number;
  token: number;
  safety: Safety;
  rescuing: boolean;
  /** a kept change: rules follow it once its job is done ("" for none; the request while it runs). */
  follow: string | null;
  watcherDelay: number;
  watcherSince: number;
  lastPlaced: string;
  /** the tap-to-wake watcher runs (see wakeWanted). */
  waking: boolean;
  /** "none" once the watcher said there's no touchscreen (until a drm/config event). */
  touch: "unknown" | "none";
  wakeFails: number;
  /** a crashed watcher's restart backoff is running. */
  wakeHold: boolean;
};

export type CtlEvent =
  | { kind: "start"; now: number; persisted: unknown; session?: string }
  | { kind: "read"; now: number; ok: boolean; outputs?: unknown; gen?: number }
  | { kind: "ran"; now: number; ok: boolean; detail?: string }
  | { kind: "rescued"; now: number; ok: boolean }
  | { kind: "persisted"; now: number; token: number; ok: boolean }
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
  | { kind: "tick"; now: number }
  /** the tap-to-wake watcher saw a finger go down on the built-in's touchscreen. */
  | { kind: "touched"; now: number }
  /** the watcher exited; code 3: no touchscreen. */
  | { kind: "wakeExited"; now: number; code: number };

export type TimerName = "read" | "safety" | "rollback" | "watcher" | "wake";
export type CtlEffect =
  | { kind: "read"; gen: number }
  | { kind: "run"; argv: string[]; step: Step }
  | { kind: "rescue"; argv: string[]; step: Step }
  | { kind: "timer"; name: TimerName; ms: number }
  | { kind: "cancel"; name: TimerName }
  | { kind: "watch" }
  | { kind: "wakeWatch" }
  | { kind: "wakeStop" }
  | { kind: "writeRules"; text: string }
  | { kind: "reloadRules" }
  | { kind: "persist"; pending: Pending | null; token: number }
  | { kind: "failed"; request: string; reason: "denied" | "disappeared" | "driver" }
  | { kind: "notify"; text: string }
  | { kind: "games"; request: string; output: string }
  | { kind: "log"; text: string };

/** reads after a drm event or a screen change: the first is the debounce. */
export const settleReadsMs: readonly number[] = [400, 1200, 3000];
/** off waits this long (doubling) for a read that shows another output on. */
export const offWaitMs = 250;
export const offTries = 4;
/** the failsafe's backoff: 1 s doubling, capped; a notice after this many tries. */
export const safetyFirstMs = 1000;
export const safetyMaxMs = 60000;
export const safetyNotifyAfter = 5;
export const rollbackMaxMs = 60000;
export const readRetryMaxMs = 30000;
export const readTriesCold = 5;
export const watcherRetryMaxMs = 60000;

export function ctlInit(): Ctl {
  return {
    outputs: null,
    state: null,
    gen: 0,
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
    found: null,
    session: "",
    persisting: 0,
    token: 0,
    safety: safetyIdle,
    rescuing: false,
    follow: null,
    watcherDelay: 0,
    watcherSince: 0,
    lastPlaced: "",
    waking: false,
    touch: "unknown",
    wakeFails: 0,
    wakeHold: false,
  };
}

/** exit code of the wake watcher when there's no touchscreen. */
export const wakeNoTouch = 3;
/** after a touch, the watcher stays off this long for the panel to come on. */
export const wakeRetryMs = 5000;
/**
 * tap-to-wake: the watcher on the built-in's touchscreen runs iff the
 * built-in is off and a touchscreen exists (or might: not yet looked). it
 * grabs the device, so touches on the dark panel go nowhere else; the first
 * touch turns the panel on. nothing runs while the panel is on.
 */
export function wakeWanted(s: Displays | null, touch: Ctl["touch"]): boolean {
  if (s === null || touch === "none") return false;
  const b = builtinOf(s);
  return b !== undefined && !b.enabled;
}

/** what the registry reads: outputs + last-good rules, and whether a change awaits confirmation. */
export function ctlReadback(c: Ctl): DisplaysReadback | null {
  if (c.outputs === null) return c.error !== "" ? { backend: false, outputs: null, error: c.error } : null;
  return { backend: true, outputs: c.outputs, rules: c.rules, confirming: c.revert !== null || c.rollback !== null || c.found !== null || c.persisting !== 0 };
}

const stepPattern = /^[A-Za-z0-9-]{1,32}$/;
const stepActions = ["on", "off", "transform", "scale", "mode", "position", "vrr"];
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
/** a revert's content, or null if it isn't one. */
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
/** the pending file's content, or null if it isn't one. */
export function parsePending(raw: unknown): Pending | null {
  if (!isRecord(raw) || typeof raw["session"] !== "string" || !Array.isArray(raw["ids"])) return null;
  const revert = parseRevert(raw["revert"]);
  if (!revert) return null;
  const ids: { name: string; id: string }[] = [];
  for (const x of raw["ids"]) {
    if (!isRecord(x) || typeof x["name"] !== "string" || typeof x["id"] !== "string") return null;
    ids.push({ name: x["name"], id: x["id"] });
  }
  return { session: raw["session"], ids, revert };
}

/** an output's identity, hashed: the serial itself is never written. */
export function fingerprint(o: Output): string {
  const text = `${o.make}|${o.model}|${o.serial ?? ""}`;
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}
export function pendingFor(s: Displays, session: string, revert: Revert): Pending {
  const ids: { name: string; id: string }[] = [];
  for (const st of revert.undo) {
    const o = s.outputs.find((x) => x.name === st.output);
    if (o && !ids.some((x) => x.name === o.name)) ids.push({ name: o.name, id: fingerprint(o) });
  }
  return { session, ids, revert };
}
/** a pending file written in this niri session for these very monitors. */
export function pendingMatches(p: Pending, s: Displays, session: string): boolean {
  if (p.session !== session) return false;
  return p.ids.every((x) => {
    const o = s.outputs.find((y) => y.name === x.name);
    return o !== undefined && fingerprint(o) === x.id;
  });
}

const otherEnabled = (s: Displays, name: string): boolean => s.outputs.some((o) => o.enabled && o.name !== name);

/** what the safety rule turns on, or null when the layout is safe. */
export function rescueStep(s: Displays): Step | null {
  const anyOn = s.outputs.some((o) => o.enabled);
  const b = builtinOf(s);
  if (b) return !b.enabled && !externalsOf(s).some((o) => o.enabled) ? { output: b.name, action: "on" } : null;
  return !anyOn && s.outputs.length > 0 ? { output: s.outputs[0]!.name, action: "on" } : null;
}
/** no external on and the panel off (or, without a panel, nothing on). */
export const isDark = (s: Displays): boolean => rescueStep(s) !== null;

/**
 * the safety rule, on every fresh readback, whatever else is in flight: the
 * built-in on while unsafe, a reread after the backoff, cancelled once safe.
 */
export function safetyPlan(s: Displays, prev: Safety): { safety: Safety; effects: CtlEffect[] } {
  const step = rescueStep(s);
  if (!step) {
    if (prev.armed) return { safety: safetyIdle, effects: [{ kind: "cancel", name: "safety" }] };
    return { safety: prev.tries > 0 ? safetyIdle : prev, effects: [] };
  }
  if (prev.armed) return { safety: prev, effects: [] };
  const tries = prev.tries + 1;
  const fx: CtlEffect[] = [
    { kind: "log", text: `displays: nothing else on, turning ${step.output} on (try ${tries})` },
    { kind: "rescue", argv: stepArgv(step), step },
    { kind: "timer", name: "safety", ms: Math.min(safetyMaxMs, safetyFirstMs * Math.pow(2, tries - 1)) },
  ];
  let notified = prev.notified;
  if (tries >= safetyNotifyAfter && !notified) {
    notified = true;
    fx.push({ kind: "notify", text: "The built-in display won't turn on. Plug in a monitor or restart niri." });
  }
  return { safety: { tries, armed: true, notified }, effects: fx };
}

/** whether a readback shows an undo applied (outputs gone count as done). */
export function undoApplied(s: Displays, steps: readonly Step[]): boolean {
  for (const st of steps) {
    const o = s.outputs.find((x) => x.name === st.output);
    if (!o) continue;
    if (st.action === "on" && !o.enabled) return false;
    if (st.action === "off" && o.enabled && otherEnabled(s, o.name)) return false;
    if (!o.enabled) continue;
    if (st.action === "transform" && o.transform !== st.value) return false;
    if (st.action === "scale" && !sameScale(o.scale, Number(st.value))) return false;
    if (st.action === "mode" && modeArg(currentMode(o)) !== st.value) return false;
    if (st.action === "vrr" && o.vrr !== (st.value === "on")) return false;
  }
  return true;
}

const monitorKey = (o: Output): string => `${o.name}|${o.make}|${o.model}`;

/** a newly connected monitor's remembered mode, scale and transform. */
export function ruleSteps(s: Displays, fresh: readonly Output[]): Step[] {
  const steps: Step[] = [];
  for (const o of fresh) {
    const r = ruleFor(s.rules, o);
    if (!r || !o.enabled || !r.remember) continue;
    if (r.mode && (o.current < 0 || modeKey(o.modes[o.current]!) !== r.mode) && o.modes.some((m) => modeKey(m) === r.mode))
      steps.push({ output: o.name, action: "mode", value: modeArg(r.mode)! });
    if (r.scale !== undefined && !sameScale(o.scale, r.scale)) steps.push({ output: o.name, action: "scale", value: String(r.scale) });
    if (r.transform && o.transform !== r.transform) steps.push({ output: o.name, action: "transform", value: r.transform });
  }
  return steps;
}
/** the enabled, newly connected external whose rule turns the built-in off, if the built-in is on. */
export function ruleOffFor(s: Displays, fresh: readonly Output[]): Output | undefined {
  const b = builtinOf(s);
  if (!b || !b.enabled) return undefined;
  return fresh.find((o) => o.enabled && (ruleFor(s.rules, o)?.builtinOff ?? false));
}

/** rules that follow a kept change: remembered, enabled monitors get their snapshot updated. null: no change. */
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

const newJob = (kind: CtlJob["kind"], steps: Step[], request = "", op = "", input: unknown = null, promptOn = ""): CtlJob => ({ request, kind, op, input, steps, i: 0, tries: 0, promptOn, prompting: false });

/** one event in, the next state and what to do out. never throws on odd input. */
export function ctlStep(prev: Ctl, e: CtlEvent): { ctl: Ctl; effects: CtlEffect[] } {
  const c: Ctl = Object.assign({}, prev);
  c.queue = prev.queue.slice();
  c.known = prev.known.slice();
  if (prev.job) c.job = Object.assign({}, prev.job);
  if (prev.rollback) c.rollback = Object.assign({}, prev.rollback);
  const fx: CtlEffect[] = [];
  const log = (text: string): void => {
    fx.push({ kind: "log", text });
  };
  const fail = (request: string, reason: "denied" | "disappeared" | "driver"): void => {
    if (request !== "") fx.push({ kind: "failed", request, reason });
  };

  const requestRead = (): void => {
    if (c.reading || c.running) {
      c.readWanted = true;
      return;
    }
    c.reading = true;
    c.readWanted = false;
    fx.push({ kind: "read", gen: c.gen });
  };
  const persist = (p: Pending | null): number => {
    c.token += 1;
    fx.push({ kind: "persist", pending: p, token: c.token });
    return c.token;
  };
  /** an undo to run and verify; the pending file stays until a readback shows it applied. */
  const startRollback = (undo: Step[]): void => {
    c.rollback = { undo, ran: false, tries: 0, wait: false };
  };
  /** queued jobs on the reverted outputs go too (S15). */
  const dropQueuedFor = (outputs: readonly string[]): void => {
    c.queue = c.queue.filter((j) => {
      const hit = j.kind !== "undo" && (j.steps.some((st) => outputs.indexOf(st.output) >= 0) || outputs.indexOf(j.promptOn) >= 0);
      if (hit) fail(j.request, "denied");
      return !hit;
    });
  };

  const finishJob = (ok: boolean): void => {
    const job = c.job;
    c.job = null;
    if (!job) return;
    if (!ok && c.follow !== null && c.follow === job.request) c.follow = null;
    if (!ok && job.prompting && c.revert !== null) {
      log(`displays: ${c.revert.label} didn't apply, reverting`);
      const undo = c.revert.undo;
      c.revert = null;
      startRollback(undo);
    }
  };

  /** the prompt a job opens when it starts, from the readback it starts on. */
  const promptFor = (job: CtlJob, s: Displays, now: number): Revert | null => {
    if (job.kind === "user") return revertFor(job.op, job.input, s, job.request, now);
    if (job.kind === "rule" && job.promptOn !== "") {
      const r = revertFor("setEnabled", { output: "builtin", on: false }, s, "", now);
      if (r) r.output = job.promptOn;
      return r;
    }
    return null;
  };

  /** a job about to run its first step: capture its undo now; false if it has to wait or was dropped. */
  const startJob = (now: number): boolean => {
    const job = c.job!;
    const r = promptFor(job, c.state!, now);
    if (!r) return true;
    if (c.revert !== null || c.rollback !== null || c.found !== null) {
      fail(job.request, "denied");
      c.job = null;
      return false;
    }
    c.revert = r;
    job.prompting = true;
    // written and confirmed before the change runs: a restart mid-change undoes it.
    c.persisting = persist(pendingFor(c.state!, c.session, r));
    return false;
  };

  /** the next safe step of the current job, on a fresh readback. */
  const advance = (): void => {
    const job = c.job!;
    const s = c.state!;
    while (job.i < job.steps.length) {
      const step = job.steps[job.i]!;
      const o = s.outputs.find((x) => x.name === step.output);
      const strict = job.kind === "user" || job.kind === "rule";
      if (!o) {
        if (strict) {
          fail(job.request, "disappeared");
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
        if (!otherEnabled(s, o.name)) {
          if (job.tries < offTries) {
            job.tries += 1;
            c.fresh = false;
            fx.push({ kind: "timer", name: "read", ms: offWaitMs * Math.pow(2, job.tries - 1) });
            return;
          }
          log(`displays: not turning ${o.name} off: nothing else is on`);
          if (strict) {
            fail(job.request, "denied");
            finishJob(false);
            return;
          }
          job.i += 1;
          continue;
        }
      }
      if (step.action === "on" && o.enabled) {
        job.i += 1;
        continue;
      }
      if (step.action !== "on" && step.action !== "off" && !o.enabled) {
        if (job.kind === "user") {
          fail(job.request, "disappeared");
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

  /** what a fresh readback calls for besides safety; jobs it adds go to the queue. */
  const reconcile = (): void => {
    const s = c.state!;
    const connected = externalsOf(s);
    c.known = c.known.filter((k) => connected.some((o) => monitorKey(o) === k));
    // a pending file from before a restart: only this session's, for these monitors.
    if (c.found !== null) {
      if (pendingMatches(c.found, s, c.session)) {
        log("displays: undoing a change that was never kept");
        startRollback(c.found.revert.undo);
      } else {
        log("displays: ignoring a pending change from another session or monitor");
        persist(null);
      }
      c.found = null;
    }
    if (c.rollback !== null) {
      const rb = c.rollback;
      if (undoApplied(s, rb.undo)) {
        c.rollback = null;
        if (rb.tries > 0) fx.push({ kind: "cancel", name: "rollback" });
        persist(null);
      } else if (!rb.ran) {
        rb.ran = true;
        c.queue.unshift(newJob("undo", rb.undo));
        return;
      } else if (!rb.wait) {
        rb.tries += 1;
        rb.wait = true;
        fx.push({ kind: "timer", name: "rollback", ms: Math.min(rollbackMaxMs, 1000 * Math.pow(2, rb.tries - 1)) });
        return;
      } else return;
    }
    if (c.queue.length > 0 || c.revert !== null) return;
    if (c.follow !== null && c.job === null && c.rulesLoaded && !c.saving) {
      c.follow = null;
      const next = followRules(Object.assign({}, s, { rules: c.rules }), c.known);
      if (next) {
        const text = rulesText(next);
        c.saving = { request: "", text, saved: false };
        fx.push({ kind: "writeRules", text });
      }
    }
    if (!c.rulesLoaded) return;
    const fresh = connected.filter((o) => c.known.indexOf(monitorKey(o)) < 0);
    if (fresh.length > 0) {
      for (const o of fresh) c.known.push(monitorKey(o));
      const withRules = Object.assign({}, s, { rules: c.rules });
      const steps = ruleSteps(withRules, fresh);
      if (steps.length > 0) {
        log("displays: applying " + steps.map((x) => x.output + " " + x.action + (x.value ? " " + x.value : "")).join(", "));
        c.queue.push(newJob("rule", steps));
      }
      const offFor = ruleOffFor(withRules, fresh);
      const b = builtinOf(s);
      if (offFor && b) c.queue.push(newJob("rule", [{ output: b.name, action: "off" }], "", "", null, offFor.name));
      if (c.queue.length > 0) return;
    }
    const place = positionSteps(s);
    const key = JSON.stringify(place);
    if (place.length > 0 && key !== c.lastPlaced) {
      c.lastPlaced = key;
      c.queue.push(newJob("place", place));
    }
  };

  const pump = (now: number): void => {
    for (let n = 0; n < 16; n++) {
      if (c.running || c.reading || c.rescuing || c.state === null || c.persisting !== 0) return;
      if (!c.fresh) {
        requestRead();
        return;
      }
      if (c.job === null) {
        reconcile();
        const next = c.queue.shift();
        if (!next) return;
        c.job = next;
        if (!startJob(now)) continue;
      }
      advance();
      // a job done without running anything: look again (a rollback to verify, the next job).
      if (c.job !== null || c.running || c.reading) return;
    }
  };

  const settleReads = (): void => {
    c.gen += 1;
    c.fresh = false;
    c.followups = settleReadsMs.length - 1;
    fx.push({ kind: "timer", name: "read", ms: settleReadsMs[0]! });
  };
  const readRetry = (): void => {
    fx.push({ kind: "timer", name: "read", ms: Math.min(readRetryMaxMs, 500 * Math.pow(2, c.readFails - 1)) });
  };

  switch (e.kind) {
    case "start": {
      c.session = typeof e.session === "string" ? e.session : "";
      const p = parsePending(e.persisted);
      if (p) c.found = p;
      else if (e.persisted !== null && e.persisted !== undefined) persist(null);
      c.watcherSince = e.now;
      fx.push({ kind: "watch" });
      requestRead();
      break;
    }
    case "read": {
      c.reading = false;
      if (e.gen !== undefined && e.gen !== c.gen) {
        // started before the last topology change: worthless, read again.
        requestRead();
        break;
      }
      const adopted = e.ok ? adoptDisplays({ backend: true, outputs: e.outputs, rules: c.rules }) : undefined;
      if (!adopted || !("state" in adopted)) {
        c.readFails += 1;
        if (c.outputs === null) c.error = "no niri";
        // never read anything and nothing to roll back: no niri here; stop (an event tries again).
        if (c.outputs === null && c.found === null && c.readFails > readTriesCold) break;
        readRetry();
        break;
      }
      c.readFails = 0;
      c.error = "";
      c.outputs = e.outputs;
      c.state = adopted.state;
      c.fresh = !c.running && !c.rescuing;
      if (c.followups > 0) {
        const delay = settleReadsMs[settleReadsMs.length - c.followups]!;
        c.followups -= 1;
        fx.push({ kind: "timer", name: "read", ms: delay });
      }
      // 1. safety, before anything else.
      const plan = safetyPlan(c.state, c.safety);
      c.safety = plan.safety;
      for (const x of plan.effects) {
        if (x.kind === "rescue") {
          c.rescuing = true;
          c.fresh = false;
        }
        fx.push(x);
      }
      if (isDark(c.state) && c.job !== null && c.job.kind !== "undo") {
        log("displays: no display on, dropping the change in progress");
        fail(c.job.request, "disappeared");
        finishJob(false);
      }
      if (c.readWanted) {
        requestRead();
        break;
      }
      pump(e.now);
      break;
    }
    case "rescued":
      c.rescuing = false;
      c.fresh = false;
      if (!e.ok) log("displays: turning the built-in on failed");
      requestRead();
      break;
    case "ran": {
      c.running = false;
      c.fresh = false;
      const job = c.job;
      if (!e.ok) {
        log("displays: step failed" + (e.detail ? ": " + e.detail : ""));
        if (job) fail(job.request, "driver");
        finishJob(false);
      } else if (job) job.i += 1;
      requestRead();
      break;
    }
    case "persisted": {
      if (e.token !== c.persisting) break;
      c.persisting = 0;
      if (!e.ok) {
        log("displays: couldn't write the pending change, not making it");
        if (c.job) fail(c.job.request, "driver");
        c.job = null;
        c.revert = null;
      } else if (c.revert !== null) c.revert = Object.assign({}, c.revert, { deadline: e.now + revertMs });
      pump(e.now);
      break;
    }
    case "udev":
    case "screens":
      c.touch = "unknown";
      settleReads();
      break;
    case "configLoaded":
      // a reload resets transient output settings: rules apply again.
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
      } else if (e.name === "wake") c.wakeHold = false;
      else if (e.name === "safety") c.safety = Object.assign({}, c.safety, { armed: false });
      else if (e.name === "rollback" && c.rollback) {
        c.rollback.wait = false;
        c.rollback.ran = false;
      }
      c.fresh = false;
      requestRead();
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
          fail(c.saving.request, "driver");
          c.saving = null;
        }
      } else {
        if (e.ok) log("displays: the rules file isn't JSON, keeping the last good rules");
        if (c.saving && c.saving.saved) {
          fail(c.saving.request, "driver");
          c.saving = null;
        }
      }
      c.rulesLoaded = true;
      if (c.outputs !== null) {
        // `builtin` may have changed: re-parse what was read, then read again before acting.
        const adopted = adoptDisplays({ backend: true, outputs: c.outputs, rules: c.rules });
        if (adopted && "state" in adopted) c.state = adopted.state;
        c.fresh = false;
      }
      pump(e.now);
      break;
    }
    case "rulesSaved":
      if (!c.saving) break;
      if (e.ok) {
        c.saving = Object.assign({}, c.saving, { saved: true });
        fx.push({ kind: "reloadRules" });
      } else {
        log("displays: couldn't write the rules file, keeping the last good rules");
        fail(c.saving.request, "driver");
        c.saving = null;
      }
      break;
    case "op": {
      if (e.op === "setRule") {
        const text = isRecord(e.target) && typeof e.target["text"] === "string" ? e.target["text"] : "";
        const snaps = isRecord(e.input) && e.input["key"] === "remember" && e.input["on"] === true;
        if (text === "" || c.saving || (snaps && (c.revert !== null || c.rollback !== null || c.persisting !== 0))) {
          fail(e.request, "driver");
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
        fail(e.request, "driver");
        break;
      }
      c.queue.push(newJob("user", steps, e.request, e.op, e.input));
      pump(e.now);
      break;
    }
    case "keep":
      if (c.revert === null || c.persisting !== 0) break;
      c.follow = c.job && c.job.prompting ? c.job.request : "";
      c.revert = null;
      if (c.job) c.job.prompting = false;
      persist(null);
      pump(e.now);
      break;
    case "revert":
    case "tick": {
      if (c.revert === null) break;
      if (e.kind === "tick" && e.now < c.revert.deadline) break;
      const r = c.revert;
      c.revert = null;
      log(`displays: reverting ${r.label}`);
      if (c.persisting !== 0) {
        // nothing ran yet: drop it, clear the file.
        c.persisting = 0;
        if (c.job) fail(c.job.request, "denied");
        c.job = null;
        persist(null);
        pump(e.now);
        break;
      }
      // the change itself stops at the step it's on.
      if (c.job && c.job.prompting) {
        c.job.steps = c.job.steps.slice(0, c.running ? c.job.i + 1 : c.job.i);
        c.job.prompting = false;
      }
      const outs = r.undo.map((st) => st.output).concat([r.output]);
      dropQueuedFor(outs);
      startRollback(r.undo);
      pump(e.now);
      break;
    }
    case "touched": {
      if (!c.waking) break;
      c.waking = false;
      fx.push({ kind: "wakeStop" });
      // no second watcher while the panel comes on; if it doesn't, look again after this.
      c.wakeHold = true;
      fx.push({ kind: "timer", name: "wake", ms: wakeRetryMs });
      const b = c.state ? builtinOf(c.state) : undefined;
      if (!b || b.enabled) break;
      log("displays: touch on the built-in, turning it on");
      // the panel-off prompt open: this is its revert, now.
      if (c.revert !== null && c.revert.undo.some((st) => st.output === b.name && st.action === "on")) {
        const r = c.revert;
        c.revert = null;
        if (c.persisting !== 0) {
          c.persisting = 0;
          if (c.job) fail(c.job.request, "denied");
          c.job = null;
          persist(null);
        } else {
          if (c.job && c.job.prompting) {
            c.job.steps = c.job.steps.slice(0, c.running ? c.job.i + 1 : c.job.i);
            c.job.prompting = false;
          }
          dropQueuedFor(r.undo.map((st) => st.output).concat([r.output]));
          startRollback(r.undo);
        }
      } else if (!c.queue.some((j) => j.kind === "wake")) c.queue.unshift(newJob("wake", [{ output: b.name, action: "on" }]));
      pump(e.now);
      break;
    }
    case "wakeExited":
      if (e.code === wakeNoTouch) {
        if (c.touch !== "none") log("displays: no touchscreen, no tap-to-wake");
        c.touch = "none";
      } else if (c.waking) {
        c.wakeFails += 1;
        c.wakeHold = true;
        log(`displays: tap-to-wake watcher exited ${e.code}`);
        fx.push({ kind: "timer", name: "wake", ms: Math.min(watcherRetryMaxMs, 1000 * Math.pow(2, c.wakeFails - 1)) });
      }
      c.waking = false;
      break;
  }
  // tap-to-wake follows the last readback.
  const wanted = wakeWanted(c.state, c.touch);
  if (wanted && !c.waking && !c.wakeHold) {
    c.waking = true;
    fx.push({ kind: "wakeWatch" });
  } else if (!wanted && c.waking) {
    c.waking = false;
    fx.push({ kind: "wakeStop" });
  }
  if (!wanted && c.wakeHold) {
    c.wakeHold = false;
    fx.push({ kind: "cancel", name: "wake" });
  }
  if (!wanted) c.wakeFails = 0;
  return { ctl: c, effects: fx };
}

// ---- presentation.

export function outputLabel(o: Output): string {
  if (o.builtin) return "Built-in";
  return o.model !== "" ? o.model : o.make !== "" ? o.make : o.name;
}
/**
 * a mode's rate as it behaves: with variable refresh rate on, the mode's rate
 * is the most the panel runs at ("up to 144 Hz"); off, it's fixed ("144 Hz").
 */
export function rateLabel(m: Mode, vrr: boolean): string {
  return `${vrr ? "up to " : ""}${Math.round(m.refresh / 1000)} Hz`;
}
export function modeLabel(m: Mode, vrr = false): string {
  return `${m.width}×${m.height} · ${rateLabel(m, vrr)}`;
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

/**
 * the inline question before a display goes off. the built-in adds how to get
 * it back: its touchscreen wakes it (DisplaysProvider's tap-to-wake).
 */
export function offConfirm(o: Output): Confirm {
  return { title: `Turn off ${outputLabel(o)}?`, detail: o.builtin ? "touch the screen to turn it back on" : "", action: "Turn off" };
}
/** the swap tile asks first when its tap would turn the built-in off; null: it just swaps. */
export function swapConfirm(s: Displays | null): Confirm | null {
  if (s === null) return null;
  const plan = swapPlan(s);
  const b = builtinOf(s);
  return plan && !plan.builtinOn && b ? offConfirm(b) : null;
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
  const on: Row<DisplaysOps> = { key: `${o.name}:on`, kind: "toggle", label: "On", checked: o.enabled, action: dispCall("setEnabled", { output: o.name, on: !o.enabled }) };
  // off is destructive (the screen goes dark): ask first. on never asks.
  rows.push(o.enabled ? Object.assign(on, { confirm: offConfirm(o) }) : on);
  if (o.enabled) {
    rows.push({
      key: `${o.name}:rotate`,
      kind: "segments",
      label: "Orientation",
      options: rotations.map((t) => ({
        key: t,
        label: rotationLabels[t]!,
        checked: o.transform === t,
        action: dispCall("setTransform", { output: o.name, transform: t }),
        symbol: "display" as const,
        symbolRotation: rotationDegrees[t]!,
      })),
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
      rows.push({ key: `${o.name}:mode:${k}`, kind: "choice", label: modeLabel(m, o.vrr), checked: k === cur, action: dispCall("setMode", { output: o.name, mode: k }) });
    }
    if (o.vrrSupported)
      rows.push({ key: `${o.name}:vrr`, kind: "toggle", label: "Variable refresh rate", checked: o.vrr, action: dispCall("setVrr", { output: o.name, on: !o.vrr }) });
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
  keywords: ["displays", "monitor", "screen", "external", "rotate", "orientation", "resolution", "scale", "built-in", "refresh rate", "vrr"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setEnabled: dispSetEnabled, setTransform: dispSetTransform, setScale: dispSetScale, setMode: dispSetMode, swap: dispSwap, setRule: dispSetRule, sendGames: dispSendGames, setVrr: dispSetVrr },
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
      vrrSupported: o.vrrSupported,
    })),
    rules: s.rules.monitors,
  }),
  face: (s: Displays): Face => ({ symbol: s.outputs.length > 1 ? "display.2" : "display", summary: displaysSummary(s) }),
  sections: (s: Displays): readonly Section<DisplaysOps>[] => s.outputs.map((o) => outputSection(s, o)),
} satisfies Vertical<Displays, DisplaysOps>;
