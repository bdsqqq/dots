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
 * the last enabled output is never turned off: with every output off there is
 * nothing to undo it from. asked to, it sleeps instead, and any input wakes it.
 */
import { isRecord } from "./ids.ts";
import { minBrightness } from "./display.ts";
import type { Call, Confirm, Face, FailReason, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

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

/**
 * what connecting an external does: extend (both on, side by side), replace
 * (the built-in turns off, with the keep prompt on the external), mirror
 * (both on, wl-mirror shows the built-in fullscreen on the external).
 */
export const connectModes = ["extend", "replace", "mirror"] as const;
export type ConnectMode = (typeof connectModes)[number];
export const isConnectMode = (raw: unknown): raw is ConnectMode => typeof raw === "string" && (connectModes as readonly string[]).indexOf(raw) >= 0;

/** one remembered monitor, keyed by make + model (never a serial). */
export type Rule = {
  make: string;
  model: string;
  /** what connecting it does; the old `builtinOff: true` reads as "replace". */
  connect: ConnectMode;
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
export type Rules = { monitors: readonly Rule[]; builtin?: string; primary?: string };
export const emptyRules: Rules = { monitors: [] };

/** an external's DDC/CI brightness, by connector: percent, or null while unread. */
export type Ddc = Record<string, { percent: number | null }>;
/** auto-rotate, as the built-in's page tells it: on, or just turned off by picking an orientation there. */
export type AutoTurn = "" | "on" | "picked";
export type DisplaysReadback = { backend: boolean; outputs: unknown; rules?: unknown; error?: string; confirming?: boolean; ddc?: unknown; auto?: unknown; unread?: unknown };
/**
 * `confirming`: a change awaits keep/revert (or a restart's rollback): changes that would open another prompt are busy.
 * `unread`: requests whose steps haven't all run and been read back: `outputs` says nothing about them yet.
 */
export type Displays = { outputs: readonly Output[]; rules: Rules; confirming?: boolean; ddc?: Ddc; auto?: AutoTurn; unread?: readonly string[] };

export type OutputRef = string;
export type DisplaysOps = {
  setEnabled: { output: OutputRef; on: boolean };
  setTransform: { output: OutputRef; transform: Transform };
  setScale: { output: OutputRef; scale: number };
  setMode: { output: OutputRef; mode: string };
  swap: null;
  setRule: { output: OutputRef; key: "remember"; on: boolean };
  setConnect: { output: OutputRef; mode: ConnectMode };
  setPrimary: { output: OutputRef };
  setBrightness: { output: OutputRef; percent: number };
  sendGames: { output: OutputRef };
  setVrr: { output: OutputRef; on: boolean };
  /** every screen to sleep (`niri msg action power-off-monitors`); any touch or key wakes them. */
  sleep: null;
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
  const primary = typeof raw["primary"] === "string" && /^[0-9a-f]{1,16}$/.test(raw["primary"]) ? raw["primary"] : undefined;
  const monitors: Rule[] = [];
  if (!Array.isArray(raw["monitors"])) return withMeta({ monitors }, builtin, primary);
  for (const m of raw["monitors"]) {
    if (!isRecord(m)) continue;
    const make = str(m["make"]), model = str(m["model"]);
    if (make === "" && model === "") continue;
    // migration: `builtinOff: true` (before connect modes) is "replace".
    const connect: ConnectMode = isConnectMode(m["connect"]) ? m["connect"] : m["builtinOff"] === true ? "replace" : "extend";
    const r: Rule = { make, model, connect, remember: m["remember"] === true };
    if (isTransform(m["transform"])) r.transform = m["transform"];
    if (typeof m["scale"] === "number" && validScale(m["scale"])) r.scale = m["scale"];
    if (typeof m["mode"] === "string" && modeArg(m["mode"])) r.mode = m["mode"];
    monitors.push(r);
  }
  return withMeta({ monitors }, builtin, primary);
}
function withMeta(r: Rules, builtin: string | undefined, primary: string | undefined): Rules {
  const out: Rules = { monitors: r.monitors };
  if (builtin) out.builtin = builtin;
  if (primary) out.primary = primary;
  return out;
}
/** the same rules with other monitors. */
const keepMeta = (rules: Rules, monitors: readonly Rule[]): Rules => withMeta({ monitors }, rules.builtin, rules.primary);

/** the rules file's text: stable key order, one monitor per entry. */
export function rulesText(rules: Rules): string {
  const o: Record<string, unknown> = {};
  if (rules.builtin) o["builtin"] = rules.builtin;
  if (rules.primary) o["primary"] = rules.primary;
  o["monitors"] = rules.monitors;
  return JSON.stringify(o, null, 2) + "\n";
}

export function adoptDisplays(raw: unknown): { state: Displays } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as DisplaysReadback;
  if (!r.backend) return { unavailable: r.error ? r.error : "no niri" };
  if (r.outputs === undefined || r.outputs === null) return undefined;
  const rules = parseRules(r.rules);
  return { state: { outputs: parseOutputs(r.outputs, rules.builtin), rules, confirming: r.confirming === true, ddc: parseDdcState(r.ddc), auto: r.auto === "on" || r.auto === "picked" ? r.auto : "", unread: Array.isArray(r.unread) ? (r.unread as string[]) : [] } };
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
  if (ref === "primary") return primaryOf(s);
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
 * side by side, top-aligned: the primary display at 0,0, the other enabled
 * outputs to its right (built-in first, then by name). returns the position steps for outputs that aren't there yet.
 */
export function positionSteps(s: Displays): Step[] {
  const steps: Step[] = [];
  let x = 0;
  const p = primaryOf(s);
  const order = p ? [p].concat(s.outputs.filter((o) => o.name !== p.name)) : s.outputs.slice();
  for (const o of order) {
    if (!o.enabled) continue;
    if (o.x !== x || o.y !== 0) steps.push({ output: o.name, action: "position", value: `${x} 0` });
    x += o.width;
  }
  return steps;
}

/** an op done by steps settles only on a read begun after its own last one. */
const stepSettle = <T>(settle: Op<T, Displays>["settle"]): Op<T, Displays>["settle"] => (i, s, r) => (s.unread && s.unread.indexOf(r.id) >= 0 ? "pending" : settle(i, s, r));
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

/** the only screen sleeps instead of turning off (dispSleep): its output stays enabled. */
const sleepsInstead = (i: DisplaysOps["setEnabled"], s: Displays): boolean => !i.on && isLastEnabled(s, targetName(i.output, s) ?? "");

const dispSetEnabled: Op<DisplaysOps["setEnabled"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && typeof raw["on"] === "boolean" ? { output, on: raw["on"] } : undefined;
  },
  check: (i, s) => {
    const o = resolve(i.output, s);
    if (!o) return "stale";
    // sleeping changes nothing an open prompt would undo.
    return sleepsInstead(i, s) ? undefined : promptBusy("setEnabled", i, s);
  },
  route: (i, s) => (sleepsInstead(i, s) ? { op: "sleep", input: null } : undefined),
  target: (i, s): Step[] => [{ output: targetName(i.output, s)!, action: i.on ? "on" : "off" }],
  noop: (i, s) => resolve(i.output, s)?.enabled === i.on,
  settle: stepSettle((i, s, r): Settle => {
    const o = targetOutput(s, r.target);
    if (!o) return { failed: "disappeared" };
    return o.enabled === i.on ? "applied" : "pending";
  }),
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
  // with auto-rotate on, picking the way it is now still turns that off.
  noop: (i, s) => enabledMatches(i.output, s, (o) => o.transform === i.transform && !(o.builtin && s.auto === "on")),
  settle: stepSettle((i, s, r) => settleOn(s, r.target, (o) => o.transform === i.transform)),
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
  settle: stepSettle((i, s, r) => settleOn(s, r.target, (o) => sameScale(o.scale, i.scale))),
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
  settle: stepSettle((i, s, r) => settleOn(s, r.target, (o) => currentMode(o) === i.mode)),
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
  settle: stepSettle((i, s, r) => settleOn(s, r.target, (o) => o.vrr === i.on)),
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
  settle: stepSettle((_i, s, r): Settle => {
    for (const step of r.target as Step[]) {
      const o = s.outputs.find((x) => x.name === step.output);
      if (!o) return { failed: "disappeared" };
      if (o.enabled !== (step.action === "on")) return "pending";
    }
    return "applied";
  }),
  timeoutMs: 10000,
};

export const sameMonitor = (r: { make: string; model: string }, o: { make: string; model: string }): boolean => r.make === o.make && r.model === o.model;
export const ruleFor = (rules: Rules, o: Output): Rule | undefined => rules.monitors.find((r) => sameMonitor(r, o));

/** a rule snapshotting the output's current transform/scale/mode; one that's off has none, so what was saved stays. */
function snapshot(base: Rule, o: Output): Rule {
  const r: Rule = { make: base.make, model: base.model, connect: base.connect, remember: base.remember };
  if (!r.remember) return r;
  if (!o.enabled) return Object.assign({}, base);
  r.transform = o.transform;
  r.scale = o.scale;
  if (o.current >= 0) r.mode = modeKey(o.modes[o.current]!);
  return r;
}

/** the rules with one monitor's flag changed; a monitor with nothing left to remember is dropped. */
export function withRule(rules: Rules, o: Output, key: "remember", on: boolean): Rules {
  return withRuleChange(rules, o, { remember: on });
}
/** the rules with one monitor's connect mode changed, and nothing else: its settings now may be ones nobody kept. */
export function withConnect(rules: Rules, o: Output, mode: ConnectMode): Rules {
  return withRuleChange(rules, o, { connect: mode });
}
function withRuleChange(rules: Rules, o: Output, change: { remember?: boolean; connect?: ConnectMode }): Rules {
  const prev: Rule = ruleFor(rules, o) ?? { make: o.make, model: o.model, connect: "extend", remember: false };
  const changed: Rule = Object.assign({}, prev, change);
  const next = change.remember === undefined ? changed : snapshot(changed, o);
  const rest = rules.monitors.filter((r) => !sameMonitor(r, o));
  return keepMeta(rules, next.connect !== "extend" || next.remember ? rest.concat([next]) : rest);
}
/** a monitor's identity in the rules file: make + model, hashed. never the serial. */
export function monitorId(o: { make: string; model: string }): string {
  const text = `${o.make}|${o.model}`;
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}
/** the rules with `o` as the primary display; the built-in (the default) clears the key. */
export function withPrimary(rules: Rules, o: Output): Rules {
  return withMeta({ monitors: rules.monitors }, rules.builtin, o.builtin ? undefined : monitorId(o));
}
/**
 * the shell's primary display (niri has none): the remembered monitor if it's
 * on, else the built-in if on, else the first enabled output. popups open
 * there, it sits at 0,0, games move there.
 */
export function primaryOf(s: Displays): Output | undefined {
  const on = s.outputs.filter((o) => o.enabled);
  const id = s.rules.primary;
  const p = id ? on.find((o) => !o.builtin && monitorId(o) === id) : undefined;
  return p ?? on.find((o) => o.builtin) ?? on[0];
}
export const isPrimary = (s: Displays, o: Output): boolean => primaryOf(s)?.name === o.name;

/** whether `o` is the one saved as primary (primaryOf may be standing in for it, or for none). */
export const isChosenPrimary = (s: Displays, o: Output): boolean => s.rules.primary === (o.builtin ? undefined : monitorId(o));

const settleRulesText = (s: Displays, target: unknown): Settle => (rulesText(s.rules) === (target as { text: string }).text ? "applied" : "pending");
export const connectOf = (rules: Rules, o: Output): ConnectMode => ruleFor(rules, o)?.connect ?? "extend";

const dispSetRule: Op<DisplaysOps["setRule"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    const key = raw["key"];
    return output && key === "remember" && typeof raw["on"] === "boolean" ? { output, key, on: raw["on"] } : undefined;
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
  settle: (_i, s, r): Settle => settleRulesText(s, r.target),
  timeoutMs: 5000,
};

/** what connecting this external does: a rules write, like setRule. */
const dispSetConnect: Op<DisplaysOps["setConnect"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output && isConnectMode(raw["mode"]) ? { output, mode: raw["mode"] } : undefined;
  },
  check: (i, s) => {
    const o = resolve(i.output, s);
    return !o ? "stale" : o.builtin ? "invalid" : undefined;
  },
  target: (i, s) => ({ text: rulesText(withConnect(s.rules, resolve(i.output, s)!, i.mode)) }),
  noop: (i, s) => connectOf(s.rules, resolve(i.output, s)!) === i.mode,
  settle: (_i, s, r) => settleRulesText(s, r.target),
  timeoutMs: 5000,
};

/** the primary display: a rules write; the reconciler then places and focuses it. */
const dispSetPrimary: Op<DisplaysOps["setPrimary"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output ? { output } : undefined;
  },
  // the built-in is the default: choosing it only forgets the other, on or off.
  check: (i, s) => (resolve(i.output, s)?.builtin ? undefined : offRefused(i.output, s)),
  target: (i, s) => ({ text: rulesText(withPrimary(s.rules, resolve(i.output, s)!)) }),
  noop: (i, s) => isChosenPrimary(s, resolve(i.output, s)!),
  settle: (_i, s, r) => settleRulesText(s, r.target),
  timeoutMs: 5000,
};

/**
 * any output's brightness, whoever asks. the built-in's is the display
 * vertical's (its backlight, auto-brightness). an external's goes over DDC/CI
 * (VCP 0x10): the provider debounces and serializes the writes (ddcutil takes
 * 100-300 ms each); settles once the reconciler records its write.
 */
const dispSetBrightness: Op<DisplaysOps["setBrightness"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    const p = raw["percent"];
    return output && typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 100 ? { output, percent: Math.round(p) } : undefined;
  },
  check: (i, s) => {
    const o = resolve(i.output, s);
    if (!o) return "stale";
    if (!o.enabled) return "unavailable";
    return o.builtin || ddcOf(s, o) !== null ? undefined : "unavailable";
  },
  route: (i, s) => (resolve(i.output, s)?.builtin ? { vertical: "display", op: "setBrightness", input: Math.max(minBrightness, i.percent) } : undefined),
  target: (i, s) => ({ output: targetName(i.output, s)!, percent: i.percent }),
  noop: (i, s) => ddcOf(s, resolve(i.output, s)!) === i.percent,
  // ddcutil and niri's outputs know nothing of each other.
  apart: true,
  // the latest drag wins; one for another output is still written.
  replaces: () => true,
  // a drag back to where it was is still on its way (`unread`).
  settle: stepSettle((i, s, r) => {
    const d = s.ddc?.[(r.target as { output: string }).output];
    if (!d) return { failed: "disappeared" };
    return d.percent === i.percent ? "applied" : "pending";
  }),
  timeoutMs: 8000,
};
/** an output's DDC brightness: a percent, -1 while unread, null with no DDC. */
export function ddcOf(s: Displays, o: Output): number | null {
  if (o.builtin || !s.ddc) return null;
  const d = s.ddc[o.name];
  return d ? (d.percent === null ? -1 : d.percent) : null;
}
function parseDdcState(raw: unknown): Ddc {
  const out: Ddc = {};
  if (!isRecord(raw)) return out;
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    if (!refPattern.test(k) || !isRecord(v)) continue;
    const p = v["percent"];
    out[k] = { percent: typeof p === "number" && Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null };
  }
  return out;
}

/** games (gamescope, Steam's big picture) to one output: the driver finds the windows. */
const dispSendGames: Op<DisplaysOps["sendGames"], Displays> = {
  parse: (raw) => {
    if (!isRecord(raw)) return undefined;
    const output = parseRef(raw["output"]);
    return output ? { output } : undefined;
  },
  check: (i, s) => offRefused(i.output, s),
  // "primary": the shell's primary display (primaryOf).
  target: (i, s) => ({ output: targetName(i.output, s)! }),
  // a move has no readback in outputs: the next readback (the driver rereads after) settles it.
  settle: (): Settle => "applied",
  timeoutMs: 5000,
};
/**
 * the only screen's "turn off": niri powers the monitors down and wakes them
 * on any input (niri src/input/mod.rs should_activate_monitors), so the
 * output stays enabled and the safety rule has nothing to undo.
 */
const dispSleep: Op<null, Displays> = {
  parse: (raw) => (raw === null || raw === undefined || isRecord(raw) ? null : undefined),
  settle: (): Settle => "applied",
  timeoutMs: 3000,
};
/** app ids "send games here" moves. */
export const gameAppIds: readonly string[] = ["gamescope", "steam"];
export const isGameApp = (app: string): boolean => gameAppIds.indexOf(app) >= 0 || /^steam_app_\d+$/.test(app);
/** window ids to move, from `niri msg --json windows`. */
export function gameWindows(raw: unknown): number[] {
  const ids: number[] = [];
  for (const w of Array.isArray(raw) ? raw : []) {
    if (!isRecord(w) || typeof w["id"] !== "number") continue;
    if (isGameApp(str(w["app_id"]))) ids.push(w["id"]);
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
  if (op === "setTransform" && o.enabled && input["transform"] === o.transform) return null;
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
  /** "auto": auto-rotate's turn of the built-in; no prompt, never saved, dropped for anything a person asks. */
  kind: "user" | "rule" | "undo" | "place" | "wake" | "auto";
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
  /** the primary display last focused ("" before the first readback). */
  focused: string;
  /** the running mirror (wl-mirror of `source` fullscreen on `output`), or null. */
  mirror: { output: string; source: string } | null;
  /** a mirror that exited on its own: not restarted until a drm/config event. */
  mirrorHold: string;
  /** DDC/CI: connector → i2c bus and level (null: unread). */
  ddc: Record<string, { bus: number; percent: number | null }>;
  /** ddcutil runs one at a time: queued jobs, and whether one runs. */
  ddcQueue: DdcJob[];
  ddcBusy: DdcJob | null;
  /** debounced brightness writes, by connector, with the request that wants each. */
  ddcWant: Record<string, { percent: number; request: string }>;
  /** externals detect has looked for (connector|make|model): detect again only for new ones. */
  ddcSeen: string[];
  /**
   * auto-rotate (rotate.ts): the way the built-in is to be, null to leave it.
   * `tried`: the one a turn already ran for; not run again until it changes or
   * a drm or config event, so a turn that doesn't take never loops.
   */
  auto: { on: boolean; to: Transform | null; tried: Transform | null; told: boolean; picked: boolean };
  /** requests done by steps, from their op to the first read that shows them done (or after they failed). */
  unread: readonly string[];
};
export type DdcJob = { what: "detect" } | { what: "get"; output: string; bus: number } | { what: "set"; output: string; bus: number; percent: number; request: string };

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
  | { kind: "wakeExited"; now: number; code: number }
  /** the mirror process exited (stopped or crashed). */
  | { kind: "mirrorExited"; now: number }
  /** a ddcutil run ended: its stdout. */
  | { kind: "ddcDone"; now: number; ok: boolean; text?: string }
  /** the displays card opened: re-read DDC levels. */
  | { kind: "ddcRefresh"; now: number }
  /** auto-rotate: on or off, and which way (rotate.ts rotateAsk). */
  | { kind: "auto"; now: number; on: boolean; to: Transform | null };

export type TimerName = "read" | "safety" | "rollback" | "watcher" | "wake" | "ddc";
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
  | { kind: "failed"; request: string; reason: FailReason }
  | { kind: "notify"; text: string }
  | { kind: "games"; request: string; output: string }
  | { kind: "sleep" }
  /** `niri msg action focus-monitor <output>`: the primary display, on connect or change. */
  | { kind: "focus"; argv: string[] }
  | { kind: "mirrorStart"; argv: string[] }
  | { kind: "mirrorStop" }
  /** for auto-rotate: an orientation was picked by hand; its turn didn't take. */
  | { kind: "auto"; news: "picked" | "stuck" }
  | { kind: "ddc"; argv: string[] }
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
    focused: "",
    mirror: null,
    mirrorHold: "",
    ddc: {},
    ddcQueue: [],
    ddcBusy: null,
    ddcWant: {},
    ddcSeen: [],
    auto: { on: false, to: null, tried: null, told: false, picked: false },
    unread: [],
  };
}

/** writes wait this long for the slider to settle: ddcutil takes 100-300 ms a call. */
export const ddcDebounceMs = 250;

/**
 * `ddcutil detect --terse`: each "Display N" block's i2c bus and DRM
 * connector ("card1-DP-1" → niri's "DP-1"). invalid displays (no DDC) are
 * skipped. serials in the output are never kept.
 */
export function parseDdcDetect(text: string): { output: string; bus: number }[] {
  const out: { output: string; bus: number }[] = [];
  const blocks = String(text).split(/\n\s*\n/);
  for (const b of blocks) {
    if (!/^\s*Display \d+/m.test(b)) continue;
    const bus = /I2C bus:\s*\/dev\/i2c-(\d+)/.exec(b);
    const conn = /DRM connector:\s*card\d+-([A-Za-z0-9-]{1,32})/.exec(b);
    if (bus && conn) out.push({ output: conn[1]!, bus: Number(bus[1]) });
  }
  return out;
}
/** `ddcutil getvcp 10 --brief`: "VCP 10 C <current> <max>" → percent, or null. */
export function parseDdcBrightness(text: string): number | null {
  const m = /VCP 10 C (\d+) (\d+)/.exec(String(text));
  if (!m) return null;
  const cur = Number(m[1]), max = Number(m[2]);
  return max > 0 ? Math.max(0, Math.min(100, Math.round((cur * 100) / max))) : null;
}
export function ddcArgv(j: DdcJob): string[] {
  if (j.what === "detect") return ["ddcutil", "detect", "--terse"];
  if (j.what === "get") return ["ddcutil", "--bus", String(j.bus), "getvcp", "10", "--brief"];
  return ["ddcutil", "--bus", String(j.bus), "--noverify", "setvcp", "10", String(j.percent)];
}
/** wl-mirror of the built-in, fullscreen on the external, in its own scope. */
export function mirrorArgv(output: string, source: string): string[] {
  return ["systemd-run", "--user", "--scope", "--collect", "--quiet", "wl-mirror", "--fullscreen-output", output, source];
}
/** the mirror the rules want: the first enabled external set to mirror, with the built-in on. */
export function mirrorWanted(s: Displays): { output: string; source: string } | null {
  const b = builtinOf(s);
  if (!b || !b.enabled) return null;
  const e = externalsOf(s).find((o) => o.enabled && connectOf(s.rules, o) === "mirror");
  return e ? { output: e.name, source: b.name } : null;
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

/** brightness requests ddcutil hasn't written yet. */
const ddcUnwritten = (c: Ctl): string[] =>
  Object.keys(c.ddcWant).map((k) => c.ddcWant[k]!.request).concat((c.ddcBusy ? [c.ddcBusy] : []).concat(c.ddcQueue).map((j) => (j.what === "set" ? j.request : ""))).filter((r) => r !== "");

/** what the registry reads: outputs + last-good rules, and whether a change awaits confirmation. */
export function ctlReadback(c: Ctl): DisplaysReadback | null {
  if (c.outputs === null) return c.error !== "" ? { backend: false, outputs: null, error: c.error } : null;
  const ddc: Record<string, { percent: number | null }> = {};
  for (const k of Object.keys(c.ddc)) ddc[k] = { percent: c.ddc[k]!.percent };
  return { backend: true, outputs: c.outputs, rules: c.rules, confirming: c.revert !== null || c.rollback !== null || c.found !== null || c.persisting !== 0, ddc, auto: c.auto.on ? "on" : c.auto.picked ? "picked" : "", unread: c.unread.concat(ddcUnwritten(c)) };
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
  return fresh.find((o) => o.enabled && connectOf(s.rules, o) === "replace");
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
  return changed ? keepMeta(s.rules, monitors) : null;
}

const newJob = (kind: CtlJob["kind"], steps: Step[], request = "", op = "", input: unknown = null, promptOn = ""): CtlJob => ({ request, kind, op, input, steps, i: 0, tries: 0, promptOn, prompting: false });

/**
 * what follows the last readback besides outputs on/off: the primary
 * display's focus, the mirror process, DDC reads and writes. none of these
 * turns an output on or off: the safety layer never depends on them.
 */
function sideEffects(c: Ctl, fx: CtlEffect[], log: (t: string) => void): void {
  const s = c.state;
  if (s === null || !c.rulesLoaded) return;
  // primary: focus it when it changes (a connect, a setPrimary), never on the first look.
  const p = primaryOf(Object.assign({}, s, { rules: c.rules }));
  const pname = p ? p.name : "";
  if (c.focused === "") c.focused = pname === "" ? "" : pname;
  else if (pname !== "" && pname !== c.focused) {
    c.focused = pname;
    fx.push({ kind: "focus", argv: ["niri", "msg", "action", "focus-monitor", pname] });
  }
  // mirror: one at a time; stop before another starts; a crashed one waits for a drm event.
  const want = mirrorWanted(Object.assign({}, s, { rules: c.rules }));
  const same = c.mirror !== null && want !== null && c.mirror.output === want.output && c.mirror.source === want.source;
  if (c.mirror !== null && !same) {
    log(`displays: stopping the mirror on ${c.mirror.output}`);
    fx.push({ kind: "mirrorStop" });
    c.mirror = null;
  } else if (c.mirror === null && want !== null && want.output !== c.mirrorHold) {
    log(`displays: mirroring ${want.source} on ${want.output}`);
    c.mirror = want;
    fx.push({ kind: "mirrorStart", argv: mirrorArgv(want.output, want.source) });
  }
  // DDC: forget unplugged outputs; detect once per new external (or card open).
  const ext = externalsOf(s).filter((o) => o.enabled);
  const keys = ext.map((o) => `${o.name}|${o.make}|${o.model}`);
  for (const k of Object.keys(c.ddc)) if (!ext.some((o) => o.name === k)) delete c.ddc[k];
  const fresh = keys.some((k) => c.ddcSeen.indexOf(k) < 0);
  c.ddcSeen = keys;
  if (fresh && !c.ddcQueue.some((j) => j.what === "detect") && !(c.ddcBusy && c.ddcBusy.what === "detect")) c.ddcQueue.push({ what: "detect" });
  if (c.ddcBusy === null) {
    const j = c.ddcQueue.shift();
    if (j) {
      c.ddcBusy = j;
      fx.push({ kind: "ddc", argv: ddcArgv(j) });
    }
  }
}

/** one event in, the next state and what to do out. never throws on odd input. */
export function ctlStep(prev: Ctl, e: CtlEvent): { ctl: Ctl; effects: CtlEffect[] } {
  const c: Ctl = Object.assign({}, prev);
  c.queue = prev.queue.slice();
  c.known = prev.known.slice();
  if (prev.job) c.job = Object.assign({}, prev.job);
  if (prev.rollback) c.rollback = Object.assign({}, prev.rollback);
  c.ddc = Object.assign({}, prev.ddc);
  c.ddcQueue = prev.ddcQueue.slice();
  c.ddcWant = Object.assign({}, prev.ddcWant);
  c.ddcSeen = prev.ddcSeen.slice();
  const fx: CtlEffect[] = [];
  /** this event is a read, and it counts. */
  let looked = false;
  const log = (text: string): void => {
    fx.push({ kind: "log", text });
  };
  const fail = (request: string, reason: FailReason): void => {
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
      if (hit) fail(j.request, "reverted");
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
    if (job.kind === "user") {
      // the output its steps name: while it waited, "main" may have become another one.
      const input = isRecord(job.input) && typeof job.input["output"] === "string" ? Object.assign({}, job.input, { output: job.steps[0]!.output }) : job.input;
      return revertFor(job.op, input, s, job.request, now);
    }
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
      // as promptBusy, had it been open when this was asked.
      fail(job.request, "busy");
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
      return;
    }
    // auto-rotate last: whatever a person or a rule asked for is done by now.
    const b = builtinOf(s);
    const to = c.auto.to;
    if (to === null || !b || !b.enabled) return;
    if (b.transform === to) {
      if (c.auto.tried !== null) c.auto = Object.assign({}, c.auto, { tried: null });
    } else if (c.auto.tried !== to) {
      c.auto = Object.assign({}, c.auto, { tried: to });
      c.queue.push(newJob("auto", [{ output: b.name, action: "transform", value: to }]));
    } else if (!c.auto.told) {
      c.auto = Object.assign({}, c.auto, { told: true });
      fx.push({ kind: "auto", news: "stuck" });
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
    c.auto = Object.assign({}, c.auto, { tried: null, told: false });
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
      looked = true;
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
      c.mirrorHold = "";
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
      if (e.name === "ddc") {
        // the debounce settled: queue the latest level per output (one queued set each).
        for (const k of Object.keys(c.ddcWant)) {
          const w = c.ddcWant[k]!;
          const d = c.ddc[k];
          c.ddcQueue = c.ddcQueue.filter((j) => !(j.what === "set" && j.output === k));
          if (d) c.ddcQueue.push({ what: "set", output: k, bus: d.bus, percent: w.percent, request: w.request });
          else fail(w.request, "disappeared");
        }
        c.ddcWant = {};
        break;
      }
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
      // rules writes: a monitor's flags, its connect mode, the primary display.
      if (e.op === "setRule" || e.op === "setConnect" || e.op === "setPrimary") {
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
      if (e.op === "setBrightness") {
        const t = isRecord(e.target) ? e.target : {};
        const output = typeof t["output"] === "string" ? t["output"] : "";
        const p = t["percent"];
        if (!c.ddc[output] || typeof p !== "number") {
          fail(e.request, "driver");
          break;
        }
        // the slider's latest value wins; the one it replaces is superseded, not failed.
        c.ddcWant[output] = { percent: p, request: e.request };
        fx.push({ kind: "timer", name: "ddc", ms: ddcDebounceMs });
        break;
      }
      if (e.op === "sleep") {
        fx.push({ kind: "sleep" });
        // nothing changes in the outputs, but only a read settles a request.
        requestRead();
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
      // an orientation picked for the built-in: the pick stands.
      const panel = builtinOf(c.state);
      if (c.auto.on && panel && steps.some((st) => st.action === "transform" && st.output === panel.name)) {
        c.auto = { on: false, to: null, tried: null, told: false, picked: true };
        c.queue = c.queue.filter((j) => j.kind !== "auto");
        fx.push({ kind: "auto", news: "picked" });
      }
      if (e.request !== "") c.unread = c.unread.concat([e.request]);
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
        if (c.job) fail(c.job.request, "reverted");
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
          if (c.job) fail(c.job.request, "reverted");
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
    case "mirrorExited":
      if (c.mirror !== null) {
        log(`displays: mirror on ${c.mirror.output} exited`);
        c.mirrorHold = c.mirror.output;
        c.mirror = null;
      }
      break;
    case "ddcDone": {
      const j = c.ddcBusy;
      c.ddcBusy = null;
      if (!j) break;
      if (j.what === "detect") {
        const found = e.ok ? parseDdcDetect(e.text ?? "") : [];
        const names = c.state ? externalsOf(c.state).map((o) => o.name) : [];
        const next: Ctl["ddc"] = {};
        for (const f of found) {
          if (names.indexOf(f.output) < 0) continue;
          const prior = c.ddc[f.output];
          next[f.output] = { bus: f.bus, percent: prior && prior.bus === f.bus ? prior.percent : null };
          c.ddcQueue.push({ what: "get", output: f.output, bus: f.bus });
        }
        c.ddc = next;
      } else if (j.what === "get") {
        const d = c.ddc[j.output];
        const p = e.ok ? parseDdcBrightness(e.text ?? "") : null;
        if (d && d.bus === j.bus && p !== null) c.ddc[j.output] = { bus: d.bus, percent: p };
      } else {
        const d = c.ddc[j.output];
        if (e.ok && d && d.bus === j.bus) c.ddc[j.output] = { bus: d.bus, percent: j.percent };
        else fail(j.request, d ? "driver" : "disappeared");
      }
      break;
    }
    case "ddcRefresh":
      c.ddcSeen = [];
      break;
    case "auto":
      if (e.on === c.auto.on && e.to === c.auto.to) break;
      c.auto = { on: e.on, to: e.to, tried: null, told: false, picked: c.auto.picked && !e.on };
      // one that hasn't run yet is for an older way.
      c.queue = c.queue.filter((j) => j.kind !== "auto");
      if (e.to !== null) pump(e.now);
      break;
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
  // a request leaves `unread` with a read that finds its job done. one that
  // failed waits for the next: its failure is told after this readback.
  const over = c.unread.filter((r) => !(c.job && c.job.request === r) && !c.queue.some((j) => j.request === r));
  const failing = (r: string): boolean => fx.some((x) => x.kind === "failed" && x.request === r);
  if (looked) c.unread = c.unread.filter((r) => over.indexOf(r) < 0 || failing(r));
  else if (over.length > 0 && e.kind !== "read" && !c.reading) requestRead();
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
  sideEffects(c, fx, log);
  return { ctl: c, effects: fx };
}

// ---- presentation.

/** a display's name: make + model, or "Built-in display". */
export function outputLabel(o: Output): string {
  if (o.builtin) return "Built-in display";
  const name = [o.make, o.model].filter((x) => x !== "" && x !== "Unknown").join(" ");
  return name !== "" ? name : o.name;
}
/**
 * a mode's rate as it behaves: with variable refresh rate on, the mode's rate
 * is the most the panel runs at ("up to 144 Hz"); off, it's fixed ("144 Hz").
 */
export function rateLabel(m: { refresh: number }, vrr: boolean): string {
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
 * the resolution picker: one entry per resolution, largest first; choosing one
 * keeps the current rate if that resolution has it, else its fastest.
 */
export function resolutionChoices(o: Output): { width: number; height: number; mode: string; checked: boolean }[] {
  const cur = o.current >= 0 ? o.modes[o.current]! : null;
  const out: { width: number; height: number; mode: string; checked: boolean }[] = [];
  for (const m of modeChoices(o, 64)) {
    if (out.some((r) => r.width === m.width && r.height === m.height)) continue;
    const same = o.modes.filter((x) => x.width === m.width && x.height === m.height);
    const keep = cur ? same.find((x) => x.refresh === cur.refresh) : undefined;
    const fastest = same.slice().sort((a, b) => b.refresh - a.refresh)[0]!;
    out.push({ width: m.width, height: m.height, mode: modeKey(keep ?? fastest), checked: cur !== null && cur.width === m.width && cur.height === m.height });
  }
  return out;
}
/** the refresh picker: the rates of the current resolution, fastest first, labelled "up to N Hz" with vrr on. */
export function refreshChoices(o: Output): { label: string; mode: string; checked: boolean }[] {
  const cur = o.current >= 0 ? o.modes[o.current]! : null;
  if (!cur) return [];
  const seen: Record<string, boolean> = {};
  return o.modes
    .filter((m) => m.width === cur.width && m.height === cur.height)
    .sort((a, b) => b.refresh - a.refresh)
    .filter((m) => {
      const k = modeKey(m);
      if (seen[k]) return false;
      seen[k] = true;
      return true;
    })
    .map((m) => ({ label: rateLabel(m, o.vrr), mode: modeKey(m), checked: m.refresh === cur.refresh }));
}

/**
 * the inline question before a display goes off. the built-in adds how to get
 * it back: its touchscreen wakes it (DisplaysProvider's tap-to-wake).
 */
export const sleepConfirm: Confirm = { title: "Turn off the screen?", detail: "touch it or press any key to wake it", action: "Turn off" };
export function offConfirm(o: Output): Confirm {
  return { title: `Turn off ${outputLabel(o)}?`, detail: o.builtin ? "touch the screen to turn it back on" : "", action: "Turn off" };
}
/** the swap row asks first when it would turn the built-in off; null: it just swaps. */
export function swapConfirm(s: Displays | null): Confirm | null {
  if (s === null) return null;
  const plan = swapPlan(s);
  const b = builtinOf(s);
  return plan && !plan.builtinOn && b ? offConfirm(b) : null;
}

/** the swap row shows only with more than one output connected. */
export const tileShown = (s: Displays | null): boolean => s !== null && s.outputs.length >= 2;

export function displaysSummary(s: Displays): string {
  const n = s.outputs.length;
  const b = builtinOf(s);
  const parts = [n === 1 ? "1 display" : `${n} displays`];
  if (b && !b.enabled) parts.push("built-in off");
  else if (n > 1 && externalsOf(s).every((o) => !o.enabled)) parts.push("external off");
  return parts.join(" · ");
}

/** connect modes, as the page offers them; mirror says what it costs. */
export const connectLabels: Readonly<Record<ConnectMode, { label: string; detail: string }>> = {
  extend: { label: "Extend", detail: "both on, side by side" },
  replace: { label: "Replace built-in", detail: "the built-in turns off while it's connected" },
  mirror: { label: "Mirror built-in", detail: "shows the built-in here · laggy, not for games" },
};

/**
 * one row of the displays list: its name, its brightness (the built-in's
 * backlight, an external's DDC/CI, or none), off with a quick "Turn on".
 */
export type ListRow = {
  output: string;
  label: string;
  builtin: boolean;
  enabled: boolean;
  primary: boolean;
  /** "backlight": the display vertical; "ddc": percent (-1 while unread); "none": "no brightness control". */
  brightness: "backlight" | "ddc" | "none";
  percent: number;
  detail: string;
};
export function listRows(s: Displays): ListRow[] {
  return s.outputs.map((o) => {
    const d = ddcOf(s, o);
    const brightness: ListRow["brightness"] = o.builtin ? "backlight" : d !== null ? "ddc" : "none";
    const primary = o.enabled && isPrimary(s, o);
    const detail = !o.enabled ? "off" : brightness === "none" ? "no brightness control" : primary && s.outputs.length > 1 ? "primary" : "";
    return { output: o.name, label: outputLabel(o), builtin: o.builtin, enabled: o.enabled, primary, brightness, percent: d === null ? -1 : d, detail };
  });
}
/** the tile: the primary display, and how many there are. */
export function tileOf(s: Displays | null): { output: string; builtin: boolean; brightness: ListRow["brightness"]; percent: number; count: number } | null {
  if (s === null) return null;
  const p = primaryOf(s);
  if (!p) return null;
  const row = listRows(s).find((r) => r.output === p.name)!;
  return { output: p.name, builtin: p.builtin, brightness: row.brightness, percent: row.percent, count: s.outputs.length };
}

const dispCall = <K extends keyof DisplaysOps>(op: K, input: DisplaysOps[K]): Call<DisplaysOps> => ({ op, input }) as Call<DisplaysOps>;

/** one display's page: brightness, resolution, refresh, vrr, orientation, scale, primary, connect, off. */
export function outputSections(s: Displays, o: Output): Section<DisplaysOps>[] {
  const out: Section<DisplaysOps>[] = [];
  const d = ddcOf(s, o);
  if (o.enabled && d !== null && d >= 0)
    out.push({
      title: "",
      rows: [{ key: `${o.name}:brightness`, kind: "range", label: "Brightness", detail: `${d}%`, control: { percent: d, min: 0, max: 100, change: (p: number) => dispCall("setBrightness", { output: o.name, percent: Math.round(p) }) } }],
    });
  if (o.enabled) {
    const res = resolutionChoices(o);
    out.push({
      title: "Resolution",
      fold: true,
      rows: res.map((r) => ({ key: `${o.name}:res:${r.width}x${r.height}`, kind: "choice" as const, label: `${r.width}×${r.height}`, checked: r.checked, action: dispCall("setMode", { output: o.name, mode: r.mode }) })),
    });
    const rates = refreshChoices(o);
    const rows: Row<DisplaysOps>[] = rates.map((r) => ({ key: `${o.name}:rate:${r.mode}`, kind: "choice" as const, label: r.label, checked: r.checked, action: dispCall("setMode", { output: o.name, mode: r.mode }) }));
    out.push({ title: "Refresh rate", fold: true, rows });
    if (o.vrrSupported)
      out.push({ title: "", rows: [{ key: `${o.name}:vrr`, kind: "toggle", label: "Variable refresh rate", checked: o.vrr, action: dispCall("setVrr", { output: o.name, on: !o.vrr }) }] });
    const presets = scalePresets.some((p) => sameScale(p, o.scale)) ? scalePresets : scalePresets.concat([o.scale]).sort((a, b) => a - b);
    out.push({
      title: "Arrangement",
      rows: [
        {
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
            // the way it is now: picking it turns auto-rotate off.
            again: o.builtin && s.auto === "on",
          })),
        },
        ...(o.builtin && (s.auto === "on" || s.auto === "picked")
          ? [{ key: `${o.name}:auto`, kind: "status" as const, label: "", detail: s.auto === "on" ? "Picking one turns auto-rotate off" : "Auto-rotate is off: you picked one" }]
          : []),
        {
          key: `${o.name}:scale`,
          kind: "segments",
          label: "Scale",
          options: presets.map((p) => ({ key: String(p), label: `${p}×`, checked: sameScale(p, o.scale), action: dispCall("setScale", { output: o.name, scale: p }) })),
        },
        // the saved choice, which is what it sets. off again: the built-in becomes primary (the default).
        { key: `${o.name}:primary`, kind: "toggle", label: "Use as primary display", checked: isChosenPrimary(s, o), action: dispCall("setPrimary", { output: isChosenPrimary(s, o) && !o.builtin ? "builtin" : o.name }) },
      ],
    });
  }
  if (!o.builtin) {
    const mode = connectOf(s.rules, o);
    const r = ruleFor(s.rules, o);
    out.push({
      title: "When connected",
      rows: [
        {
          key: `${o.name}:connect`,
          kind: "segments",
          label: "Connect",
          options: connectModes.map((m) => ({ key: m, label: connectLabels[m].label.split(" ")[0]!, checked: m === mode, action: dispCall("setConnect", { output: o.name, mode: m }) })),
        },
        { key: `${o.name}:connect:why`, kind: "status", label: "", detail: connectLabels[mode].detail },
        { key: `${o.name}:remember`, kind: "toggle", label: "Remember orientation and scale", checked: !!r && r.remember, action: dispCall("setRule", { output: o.name, key: "remember", on: !(r && r.remember) }) },
      ],
    });
  }
  const tail: Row<DisplaysOps>[] = [];
  if (o.enabled && !o.builtin && !isPrimary(s, o)) tail.push({ key: `${o.name}:games`, kind: "button", label: "Move games here", action: dispCall("sendGames", { output: o.name }) });
  // the only screen on sleeps instead (dispSetEnabled), so it asks differently.
  const only = o.enabled && isLastEnabled(s, o.name);
  const on: Row<DisplaysOps> = {
    key: `${o.name}:on`,
    kind: "toggle",
    label: o.enabled ? "On" : "Off",
    checked: o.enabled,
    action: dispCall("setEnabled", { output: o.name, on: !o.enabled }),
  };
  // off is destructive (the screen goes dark): ask first. on never asks.
  tail.push(o.enabled ? Object.assign(on, { confirm: only ? sleepConfirm : offConfirm(o) }) : on);
  out.push({ title: "", rows: tail });
  return out;
}

export const displays = {
  id: "displays",
  title: "Displays",
  keywords: ["displays", "monitor", "screen", "external", "rotate", "orientation", "resolution", "scale", "built-in", "refresh rate", "vrr"],
  supports: ["disc", "pill", "member", "card"],
  ops: {
    setEnabled: dispSetEnabled,
    setTransform: dispSetTransform,
    setScale: dispSetScale,
    setMode: dispSetMode,
    swap: dispSwap,
    setRule: dispSetRule,
    sendGames: dispSendGames,
    setVrr: dispSetVrr,
    sleep: dispSleep,
    setConnect: dispSetConnect,
    setPrimary: dispSetPrimary,
    setBrightness: dispSetBrightness,
  },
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
    primary: primaryOf(s)?.name ?? null,
    brightness: listRows(s).map((r) => ({ output: r.output, kind: r.brightness, percent: r.percent })),
  }),
  face: (s: Displays): Face => ({ symbol: s.outputs.length > 1 ? "display.2" : "display", summary: displaysSummary(s) }),
  /** `scope`: one display's page (a connector name); without it, every display's page, titled. */
  sections: (s: Displays, _view: "detail" | "settings", scope?: string): readonly Section<DisplaysOps>[] => {
    const one = scope ? s.outputs.find((o) => o.name === scope) : undefined;
    if (scope) return one ? outputSections(s, one) : [];
    const all: Section<DisplaysOps>[] = [];
    for (const o of s.outputs) {
      const secs = outputSections(s, o);
      const head = `${outputLabel(o)} · ${o.name}`;
      secs[0] = Object.assign({}, secs[0]!, { title: secs[0]!.title ? `${head} · ${secs[0]!.title}` : head });
      for (const x of secs) all.push(x);
    }
    return all;
  },
} satisfies Vertical<Displays, DisplaysOps>;
