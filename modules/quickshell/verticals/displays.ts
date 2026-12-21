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
export type Rules = { monitors: readonly Rule[] };
export const emptyRules: Rules = { monitors: [] };

export type DisplaysReadback = { backend: boolean; outputs: unknown; rules?: unknown; error?: string };
export type Displays = { outputs: readonly Output[]; rules: Rules };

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
export function parseOutput(raw: unknown): Output | undefined {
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
    builtin: isBuiltinName(name),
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
export function parseOutputs(raw: unknown): Output[] {
  const list: Output[] = [];
  const values = Array.isArray(raw) ? raw : isRecord(raw) ? Object.keys(raw).map((k) => (raw as Record<string, unknown>)[k]) : [];
  for (const v of values) {
    const o = parseOutput(v);
    if (o) list.push(o);
  }
  return list.sort((a, b) => (a.builtin === b.builtin ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.builtin ? -1 : 1));
}

export const validScale = (s: number): boolean => Number.isFinite(s) && s >= 0.5 && s <= 4;

export function parseRules(raw: unknown): Rules {
  if (!isRecord(raw) || !Array.isArray(raw["monitors"])) return emptyRules;
  const monitors: Rule[] = [];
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
  return { monitors };
}

/** the rules file's text: stable key order, one monitor per entry. */
export function rulesText(rules: Rules): string {
  return JSON.stringify({ monitors: rules.monitors }, null, 2) + "\n";
}

export function adoptDisplays(raw: unknown): { state: Displays } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as DisplaysReadback;
  if (!r.backend) return { unavailable: r.error ? r.error : "no niri" };
  if (r.outputs === undefined || r.outputs === null) return undefined;
  return { state: { outputs: parseOutputs(r.outputs), rules: parseRules(r.rules) } };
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
    return undefined;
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
  check: (i, s) => offRefused(i.output, s),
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
  check: (i, s) => offRefused(i.output, s),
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
    return resolve(i.output, s)!.modes.some((m) => modeKey(m) === i.mode) ? undefined : "stale";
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
  check: (_i, s) => (swapPlan(s) ? undefined : "unavailable"),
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
  return { monitors: next.builtinOff || next.remember ? rest.concat([next]) : rest };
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

// ---- what happens on its own: connect, disconnect, start.

/**
 * the steps a readback calls for, given the previous one (null at start) and
 * the panel's last transform while it showed.
 *
 * - a monitor that just appeared with a rule: its remembered mode, scale and
 *   transform; then the panel off if the rule says so (only with the monitor on).
 * - no external connected and the panel off (the last one left, or a start
 *   in that state): the panel on, at its last transform.
 */
export function hotplugSteps(prev: Displays | null, next: Displays, builtinTransform: Transform): Step[] {
  const steps: Step[] = [];
  const b = builtinOf(next);
  const ext = externalsOf(next);
  if (b && ext.length === 0) {
    if (!b.enabled) {
      steps.push({ output: b.name, action: "on" });
      if (builtinTransform !== "normal") steps.push({ output: b.name, action: "transform", value: builtinTransform });
    }
    return steps;
  }
  const seen = (o: Output): boolean => prev !== null && prev.outputs.some((p) => p.name === o.name && sameMonitor(p, o));
  let panelOff = false;
  for (const o of ext) {
    if (seen(o)) continue;
    const r = ruleFor(next.rules, o);
    if (!r) continue;
    if (r.remember && o.enabled) {
      if (r.mode && (o.current < 0 || modeKey(o.modes[o.current]!) !== r.mode) && o.modes.some((m) => modeKey(m) === r.mode))
        steps.push({ output: o.name, action: "mode", value: modeArg(r.mode)! });
      if (r.scale !== undefined && !sameScale(o.scale, r.scale)) steps.push({ output: o.name, action: "scale", value: String(r.scale) });
      if (r.transform && o.transform !== r.transform) steps.push({ output: o.name, action: "transform", value: r.transform });
    }
    if (r.builtinOff && o.enabled) panelOff = true;
  }
  if (panelOff && b && b.enabled) steps.push({ output: b.name, action: "off" });
  return steps;
}

/**
 * rules that follow kept changes: a remembered monitor seen in both readbacks
 * whose transform/scale/mode moved gets its snapshot updated. the caller
 * skips this while a revert prompt is open or its own steps run. null: no change.
 */
export function followRules(prev: Displays | null, next: Displays): Rules | null {
  if (prev === null) return null;
  let changed = false;
  const monitors = next.rules.monitors.map((r) => {
    if (!r.remember) return r;
    const o = next.outputs.find((x) => !x.builtin && x.enabled && sameMonitor(r, x));
    if (!o || !prev.outputs.some((p) => p.name === o.name && p.enabled && sameMonitor(p, o))) return r;
    const snap = snapshot(r, o);
    if (JSON.stringify(snap) === JSON.stringify(r)) return r;
    changed = true;
    return snap;
  });
  return changed ? { monitors } : null;
}

// ---- the revert prompt: a change you can't see to undo undoes itself.

export const revertMs = 15000;
export type Revert = { request: string; output: string; label: string; undo: { op: string; input: unknown }; deadline: number };

/**
 * the prompt an accepted change opens, or null. transform, scale and mode
 * changes revert to what was; turning the panel off reverts by turning it on.
 */
export function revertFor(op: string, input: unknown, before: Displays, request: string, now: number): Revert | null {
  if (!isRecord(input) || typeof input["output"] !== "string") return null;
  const o = resolve(input["output"], before);
  if (!o) return null;
  const make = (undo: { op: string; input: unknown }, label: string): Revert => ({ request, output: o.name, label, undo, deadline: now + revertMs });
  if (op === "setTransform" && o.enabled) return make({ op, input: { output: o.name, transform: o.transform } }, "orientation");
  if (op === "setScale" && o.enabled) return make({ op, input: { output: o.name, scale: o.scale } }, "scale");
  if (op === "setMode" && o.enabled && o.current >= 0) return make({ op, input: { output: o.name, mode: modeKey(o.modes[o.current]!) } }, "resolution");
  if (op === "setEnabled" && o.builtin && o.enabled && input["on"] === false) return make({ op, input: { output: o.name, on: true } }, "built-in display off");
  return null;
}
/** the swap turning the panel off reverts like turning it off. */
export function revertForSwap(before: Displays, request: string, now: number): Revert | null {
  const plan = swapPlan(before);
  const b = builtinOf(before);
  if (!plan || plan.builtinOn || !b) return null;
  return { request, output: b.name, label: "built-in display off", undo: { op: "setEnabled", input: { output: b.name, on: true } }, deadline: now + revertMs };
}

export type RevertEvent = { kind: "keep" } | { kind: "revert" } | { kind: "tick"; now: number } | { kind: "failed"; request: string };
/**
 * the prompt's state machine. keep closes it; revert (or the deadline) closes
 * it and returns the undo to run; a failed change closes it with nothing to undo.
 */
export function revertStep(r: Revert | null, e: RevertEvent): { revert: Revert | null; undo: { op: string; input: unknown } | null } {
  if (r === null) return { revert: null, undo: null };
  if (e.kind === "keep") return { revert: null, undo: null };
  if (e.kind === "failed") return e.request === r.request ? { revert: null, undo: null } : { revert: r, undo: null };
  if (e.kind === "revert" || e.now >= r.deadline) return { revert: null, undo: r.undo };
  return { revert: r, undo: null };
}
export const revertLeft = (r: Revert, now: number): number => Math.max(0, Math.ceil((r.deadline - now) / 1000));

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
