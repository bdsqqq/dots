/**
 * the displays vertical: niri outputs parsing, the last-output guard,
 * side-by-side positions, rules on connect/disconnect, the revert prompt,
 * the tile and the detail sections. fixtures use made-up serials.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/displays.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adoptIn, detailOf, displaysPanelTransform, displaysTileShown, invokeIn, invokeJson, observeIn, readOut, statusIn } from "./registry.ts";
import { emptyBook, failRequest, type Availability } from "./vertical.ts";
import { commands } from "../launcher/commands.ts";
import { rotateAsk, rotateInit, rotateStep, type RotateEvent } from "./rotate.ts";
import {
  displaysSummary,
  gameWindows,
  ctlInit,
  ctlReadback,
  ctlStep,
  followRules,
  parsePending,
  pendingFor,
  safetyPlan,
  safetyIdle,
  offConfirm,
  rateLabel,
  swapConfirm,
  wakeNoTouch,
  wakeWanted,
  type Pending,
  type Ctl,
  type CtlEffect,
  type CtlEvent,
  modeArg,
  modeChoices,
  parseOutputs,
  parseRules,
  positionSteps,
  parseRevert,
  revertFor,
  revertLeft,
  revertMs,
  ruleSteps,
  rulesText,
  stepArgv,
  swapPlan,
  withRule,
  withConnect,
  withPrimary,
  primaryOf,
  monitorId,
  listRows,
  tileOf,
  resolutionChoices,
  refreshChoices,
  parseDdcDetect,
  parseDdcBrightness,
  ddcArgv,
  ddcDebounceMs,
  mirrorArgv,
  mirrorWanted,
  type Displays,
  type Rules,
} from "./displays.ts";

/** niri's `msg --json outputs` shape. */
const edp = (over: Record<string, unknown> = {}) => ({
  name: "eDP-1",
  make: "Samsung Display Corp.",
  model: "AMS881KB01-0 ",
  serial: null,
  physical_size: [190, 120],
  modes: [
    { width: 1920, height: 1200, refresh_rate: 144000, is_preferred: true },
    { width: 1920, height: 1200, refresh_rate: 144000, is_preferred: true },
    { width: 1920, height: 1200, refresh_rate: 60000, is_preferred: false },
  ],
  current_mode: 0,
  is_custom_mode: false,
  vrr_supported: true,
  vrr_enabled: true,
  logical: { x: 0, y: 0, width: 1280, height: 800, scale: 1.5, transform: "Normal" },
  max_bpc: 16,
  ...over,
});
const dp = (over: Record<string, unknown> = {}) => ({
  name: "DP-1",
  make: "Samsung Electric Company",
  model: "Odyssey G5",
  serial: "FAKE0001",
  physical_size: [600, 340],
  modes: [
    { width: 2560, height: 1440, refresh_rate: 143998, is_preferred: true },
    { width: 2560, height: 1440, refresh_rate: 59951, is_preferred: false },
    { width: 1920, height: 1080, refresh_rate: 60000, is_preferred: false },
  ],
  current_mode: 0,
  is_custom_mode: false,
  vrr_supported: false,
  vrr_enabled: false,
  logical: { x: 1280, y: 0, width: 2560, height: 1440, scale: 1, transform: "Normal" },
  max_bpc: 8,
  ...over,
});
const off = { logical: null, current_mode: null };
const fixture = (...outs: Record<string, unknown>[]) => {
  const o: Record<string, unknown> = {};
  for (const x of outs) o[x["name"] as string] = x;
  return o;
};

let gen = 0;
const at = (outputs: unknown, rules: unknown = { monitors: [] }): Availability<unknown> => adoptIn("displays", { backend: true, outputs, rules }, ++gen);
const st = (a: Availability<unknown>): Displays => (a as { state: Displays }).state;
const ruleG5 = (over: object = {}): Rules => parseRules({ monitors: [{ make: "Samsung Electric Company", model: "Odyssey G5", builtinOff: true, remember: false, ...over }] });

test("parse: niri json, built-in first, trimmed model, off outputs, transforms", () => {
  const s = st(at(fixture(dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "Flipped270" } }), edp())));
  assert.deepEqual(s.outputs.map((o) => o.name), ["eDP-1", "DP-1"]);
  assert.equal(s.outputs[0]!.model, "AMS881KB01-0");
  assert.equal(s.outputs[0]!.builtin, true);
  assert.equal(s.outputs[0]!.scale, 1.5);
  assert.equal(s.outputs[1]!.transform, "flipped-270");
  const o = st(at(fixture(edp(off)))).outputs[0]!;
  assert.equal(o.enabled, false);
  assert.equal(o.current, -1);
  assert.deepEqual(parseOutputs({ bad: { name: "x; rm -rf" } }), []);
  assert.deepEqual(adoptIn("displays", { backend: false, error: "no niri" }, 1), { status: "unavailable", reason: "no niri" });
  assert.deepEqual(adoptIn("displays", { backend: true, outputs: null }, 1), { status: "loading" });
});

test("publish: no serials leave", () => {
  const out = JSON.stringify(readOut(emptyBook, "displays", at(fixture(edp(), dp()))));
  assert.ok(!out.includes("FAKE0001"));
  assert.match(out, /"mode":"2560x1440@143998"/);
});

test("last-output guard: the only enabled output sleeps instead of turning off", () => {
  const one = at(fixture(edp()));
  assert.equal(invokeIn(emptyBook, "displays", "setEnabled", { output: "eDP-1", on: false }, one, 0).dispatch?.op, "sleep");
  const extOff = at(fixture(edp(), dp(off)));
  assert.equal(invokeIn(emptyBook, "displays", "setEnabled", { output: "builtin", on: false }, extOff, 0).dispatch?.op, "sleep");
  const both = at(fixture(edp(), dp()));
  const b = invokeIn(emptyBook, "displays", "setEnabled", { output: "builtin", on: false }, both, 0);
  assert.deepEqual(b.start, { accepted: "displays-1" });
  assert.deepEqual(b.dispatch?.target, [{ output: "eDP-1", action: "off" }]);
  // the other one may go off, then it's the last.
  const edpOff = at(fixture(edp(off), dp()));
  assert.equal(invokeIn(emptyBook, "displays", "setEnabled", { output: "DP-1", on: false }, edpOff, 0).dispatch?.op, "sleep");
  assert.deepEqual(invokeIn(emptyBook, "displays", "setEnabled", { output: "DP-9", on: true }, both, 0).start, { error: "stale" });
  assert.deepEqual(invokeJson(emptyBook, "displays", "setEnabled", '{"output":"eDP-1;x","on":false}', both, 0).start, { error: "invalid" });
});

test("accepted ≠ applied: a transform settles on a fresh matching readback", () => {
  const a = at(fixture(edp(), dp()));
  const b = invokeJson(emptyBook, "displays", "setTransform", '{"output":"DP-1","transform":"90"}', a, 0);
  assert.deepEqual(b.start, { accepted: "displays-1" });
  assert.deepEqual(stepArgv((b.dispatch!.target as { output: string; action: "transform"; value: string }[])[0]!), ["niri", "msg", "output", "DP-1", "transform", "90"]);
  let book = observeIn(b.book, "displays", at(fixture(edp(), dp())));
  assert.equal((statusIn(book, "displays-1") as { phase: string }).phase, "pending");
  book = observeIn(book, "displays", at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } }))));
  assert.equal((statusIn(book, "displays-1") as { phase: string }).phase, "applied");
  // an unplug while pending fails it.
  const c = invokeIn(emptyBook, "displays", "setScale", { output: "DP-1", scale: 1.25 }, a, 0);
  book = observeIn(c.book, "displays", at(fixture(edp())));
  assert.deepEqual(statusIn(book, "displays-1"), { request: "displays-1", vertical: "displays", op: "setScale", phase: "failed", reason: "disappeared" });
});

test("mode: only listed modes, niri's Hz argument", () => {
  const a = at(fixture(edp(), dp()));
  assert.deepEqual(invokeIn(emptyBook, "displays", "setMode", { output: "DP-1", mode: "3840x2160@60000" }, a, 0).start, { error: "stale" });
  const b = invokeIn(emptyBook, "displays", "setMode", { output: "DP-1", mode: "2560x1440@59951" }, a, 0);
  assert.deepEqual(b.dispatch?.target, [{ output: "DP-1", action: "mode", value: "2560x1440@59.951" }]);
  assert.equal(modeArg("1x1@1"), undefined);
  // duplicate modes collapse; the current one is always listed.
  const e = st(at(fixture(edp({ current_mode: 2 })))).outputs[0]!;
  assert.deepEqual(modeChoices(e, 1).map((m) => m.refresh), [60000]);
  assert.equal(modeChoices(e, 5).length, 2);
});

test("positions: side by side, top-aligned, external right of the panel", () => {
  const s = st(at(fixture(edp(), dp({ logical: { x: 0, y: 800, width: 2560, height: 1440, scale: 1, transform: "Normal" } }))));
  assert.deepEqual(positionSteps(s), [{ output: "DP-1", action: "position", value: "1280 0" }]);
  assert.deepEqual(stepArgv(positionSteps(s)[0]!), ["niri", "msg", "output", "DP-1", "position", "set", "1280", "0"]);
  assert.deepEqual(positionSteps(st(at(fixture(edp(), dp())))), []);
  // panel off: the external moves to 0,0.
  assert.deepEqual(positionSteps(st(at(fixture(edp(off), dp())))), [{ output: "DP-1", action: "position", value: "0 0" }]);
});

test("swap: on before off, never a dark moment; back turns the panel on", () => {
  assert.equal(swapPlan(st(at(fixture(edp())))), undefined);
  assert.deepEqual(swapPlan(st(at(fixture(edp(), dp(off)))))!.steps, [
    { output: "DP-1", action: "on" },
    { output: "eDP-1", action: "off" },
  ]);
  assert.deepEqual(swapPlan(st(at(fixture(edp(off), dp()))))!.steps, [{ output: "eDP-1", action: "on" }]);
  assert.deepEqual(invokeIn(emptyBook, "displays", "swap", null, at(fixture(edp())), 0).start, { error: "unavailable" });
});

test("rule steps: a newly seen monitor's remembered settings (the panel off is its own prompted job)", () => {
  const plugged = st(at(fixture(edp(), dp()), ruleG5({ remember: true, transform: "90", scale: 1.25, mode: "2560x1440@59951" })));
  assert.deepEqual(ruleSteps(plugged, [plugged.outputs[1]!]), [
    { output: "DP-1", action: "mode", value: "2560x1440@59.951" },
    { output: "DP-1", action: "scale", value: "1.25" },
    { output: "DP-1", action: "transform", value: "90" },
  ]);
  // unknown monitor: nothing. remember off: only the panel rule. the monitor off: nothing.
  const bare = st(at(fixture(edp(), dp())));
  assert.deepEqual(ruleSteps(bare, [bare.outputs[1]!]), []);
  const flagOnly = st(at(fixture(edp(), dp()), ruleG5({ transform: "90" })));
  assert.deepEqual(ruleSteps(flagOnly, [flagOnly.outputs[1]!]), []);
  const dark = st(at(fixture(edp(), dp(off)), ruleG5()));
  assert.deepEqual(ruleSteps(dark, [dark.outputs[1]!]), []);
});

test("rules: keyed by make+model, no serials written, follow kept changes", () => {
  const s = st(at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } }))));
  const g5 = s.outputs[1]!;
  let r = withConnect(s.rules, g5, "replace");
  assert.deepEqual(r.monitors, [{ make: "Samsung Electric Company", model: "Odyssey G5", connect: "replace", remember: false }]);
  r = withRule(r, g5, "remember", true);
  assert.deepEqual(r.monitors[0], { make: "Samsung Electric Company", model: "Odyssey G5", connect: "replace", remember: true, transform: "90", scale: 1, mode: "2560x1440@143998" });
  assert.ok(!rulesText(r).includes("FAKE"));
  r = withConnect(withRule(r, g5, "remember", false), g5, "extend");
  assert.deepEqual(r.monitors, []);
  // setRule writes exactly the text it settles against.
  const a = at(fixture(edp(), dp()));
  const b = invokeIn(emptyBook, "displays", "setConnect", { output: "DP-1", mode: "replace" }, a, 0);
  const text = (b.dispatch!.target as { text: string }).text;
  assert.deepEqual(JSON.parse(text), { monitors: [{ make: "Samsung Electric Company", model: "Odyssey G5", connect: "replace", remember: false }] });
  const book = observeIn(b.book, "displays", at(fixture(edp(), dp()), JSON.parse(text)));
  assert.equal((statusIn(book, "displays-1") as { phase: string }).phase, "applied");
  assert.deepEqual(invokeIn(emptyBook, "displays", "setRule", { output: "eDP-1", key: "remember", on: true }, a, 0).start, { error: "invalid" });
  // a kept rotation updates a remembered snapshot (of a monitor whose rules applied); an unremembered one doesn't.
  const remembered = ruleG5({ remember: true, transform: "normal", scale: 1, mode: "2560x1440@143998" });
  const turned = st(at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } })), remembered));
  const key = ["DP-1|Samsung Electric Company|Odyssey G5"];
  assert.match(rulesText(followRules(turned, key)!), /"transform": "90"/);
  // not yet applied (rules still loading at connect): never overwritten.
  assert.equal(followRules(turned, []), null);
  assert.equal(followRules(st(at(fixture(edp(), dp()), remembered)), key), null);
  assert.equal(followRules(st(at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } })), ruleG5())), key), null);
  // garbage rules are dropped, not trusted.
  assert.deepEqual(parseRules({ monitors: [{ make: "", model: "" }, { make: "A", model: "B", transform: "sideways", scale: 99, mode: "x" }] }).monitors, [{ make: "A", model: "B", connect: "extend", remember: false }]);
});

test("revert prompt: transform/scale/mode and panel-off undo as guarded steps", () => {
  const s = st(at(fixture(edp(), dp())));
  const r = revertFor("setTransform", { output: "DP-1", transform: "90" }, s, "displays-3", 1000)!;
  assert.deepEqual(r, { request: "displays-3", output: "DP-1", label: "orientation", undo: [{ output: "DP-1", action: "transform", value: "normal" }], deadline: 1000 + revertMs });
  assert.equal(revertFor("setEnabled", { output: "DP-1", on: false }, s, "x", 0), null);
  assert.deepEqual(revertFor("setEnabled", { output: "builtin", on: false }, s, "x", 0)!.undo, [{ output: "eDP-1", action: "on" }]);
  assert.deepEqual(revertFor("setMode", { output: "DP-1", mode: "1920x1080@60000" }, s, "x", 0)!.undo, [{ output: "DP-1", action: "mode", value: "2560x1440@143.998" }]);
  assert.equal(revertFor("setRule", { output: "DP-1", key: "remember", on: true }, s, "x", 0), null);
  // the swap's undo: the panel back, then the external it turned on off again.
  assert.deepEqual(revertFor("swap", null, st(at(fixture(edp(), dp(off)))), "x", 0)!.undo, [{ output: "eDP-1", action: "on" }, { output: "DP-1", action: "off" }]);
  assert.equal(revertFor("swap", null, st(at(fixture(edp(off), dp()))), "x", 0), null);
  assert.equal(revertLeft(r, 1000 + revertMs - 1500), 2);
  assert.deepEqual(parseRevert(JSON.parse(JSON.stringify(r))), r);
  assert.equal(parseRevert({ undo: [{ output: "DP-1; rm", action: "off" }] }), null);
  assert.equal(parseRevert(null), null);
});

test("tile: shown with ≥2 outputs, subtitle says what's off", () => {
  assert.equal(displaysTileShown(at(fixture(edp()))), false);
  assert.equal(displaysTileShown(at(fixture(edp(), dp()))), true);
  assert.equal(displaysTileShown(at(fixture(edp(off), dp()))), true);
  assert.equal(displaysTileShown(undefined), false);
  assert.equal(displaysSummary(st(at(fixture(edp(), dp())))), "2 displays");
  assert.equal(displaysSummary(st(at(fixture(edp(off), dp())))), "2 displays · built-in off");
  assert.equal(displaysSummary(st(at(fixture(edp(), dp(off))))), "2 displays · external off");
});


test("games: gamescope and steam windows only", () => {
  assert.deepEqual(gameWindows([{ id: 1, app_id: "gamescope" }, { id: 2, app_id: "ghostty" }, { id: 3, app_id: "steam_app_1245620" }, { id: "4", app_id: "steam" }]), [1, 3]);
  assert.deepEqual(gameWindows(null), []);
});

test("Logic.js avoids what Qt 6.12's QML engine lacks", () => {
  const js = readFileSync(new URL("./Logic.js", import.meta.url), "utf8");
  for (const m of [".flat(", ".flatMap(", ".findLast(", ".at(", "catch {", "{ ..."]) assert.ok(!js.includes(m), `Logic.js uses ${m}`);
  assert.ok(!/\{\s*\.\.\.\w/.test(js), "Logic.js uses object spread");
});


// ---- the reconciler, driven by a simulated niri (ctlStep in, effects out).
//
// the simulator is the provider: reads snapshot niri when they start and land
// later (tagged with their generation), steps and the failsafe's `on` apply
// at once, named timers restart and cancel like Qt's, pending writes confirm
// by token, the countdown ticks while a prompt is open.

type SimOut = { name: string; make: string; model: string; serial: string; enabled: boolean; transform: string; scale: number; mode: number; x: number; vrr?: boolean };
type SimEv = { at: number; seq: number; e: CtlEvent; name: string };
type Sim = {
  now: number;
  ctl: Ctl;
  outs: Record<string, SimOut>;
  builtin: string;
  session: string;
  /** names whose `on` niri acknowledges and never applies. */
  ignoreOn: Set<string>;
  /** names whose `on` exits non-zero. */
  refuseOn: Set<string>;
  readFails: number;
  /** extra ms a read takes to land. */
  readDelay: number;
  rulesText: string | null;
  saveFails: boolean;
  /** what the next rules load reads back after a save, if not the saved text. */
  saveReadsBack: string | null;
  persistFails: boolean;
  holdRules: boolean;
  /** the pending file's text. */
  persisted: string;
  watchStarts: number;
  q: SimEv[];
  seq: number;
  ran: string[];
  rescues: number;
  effects: CtlEffect[];
  failed: { request: string; reason: string }[];
  notified: string[];
  violations: string[];
  steps: number;
  /** the tap-to-wake watcher is running; how many times it started. */
  waking: boolean;
  wakeStarts: number;
  /** the watcher finds no touchscreen. */
  noTouch: boolean;
  /** wl-mirror processes running. */
  mirrors: number;
};
const simEdp = (): SimOut => ({ name: "eDP-1", make: "Samsung Display Corp.", model: "AMS881KB01-0", serial: "", enabled: true, transform: "Normal", scale: 1.5, mode: 0, x: 0 });
const simDp = (name = "DP-1", model = "Odyssey G5", enabled = true, serial = "FAKE0001"): SimOut => ({ name, make: "Samsung Electric Company", model, serial, enabled, transform: "Normal", scale: 1, mode: 0, x: 1280 });
const simJson = (sim: Sim): unknown => {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(sim.outs)) {
    const x = sim.outs[k]!;
    const base = k === sim.builtin ? edp() : dp({ name: x.name, model: x.model });
    o[k] = Object.assign({}, base, {
      name: x.name,
      make: x.make,
      model: x.model,
      serial: x.serial === "" ? null : x.serial,
      current_mode: x.enabled ? x.mode : null,
      ...(x.vrr !== undefined ? { vrr_enabled: x.vrr } : {}),
      logical: x.enabled ? { x: x.x, y: 0, width: k === sim.builtin ? 1280 : 2560, height: 800, scale: x.scale, transform: x.transform } : null,
    });
  }
  return o;
};
const jsonTransform: Record<string, string> = { normal: "Normal", "90": "90", "180": "180", "270": "270" };
function simNew(outs: SimOut[], rules: Rules | null = null): Sim {
  const o: Record<string, SimOut> = {};
  for (const x of outs) o[x.name] = x;
  return { now: 0, ctl: ctlInit(), outs: o, builtin: "eDP-1", session: "/run/user/1000/niri.wayland-1.100.sock", ignoreOn: new Set(), refuseOn: new Set(), readFails: 0, readDelay: 0, rulesText: rules ? rulesText(rules) : null, saveFails: false, saveReadsBack: null, persistFails: false, holdRules: false, persisted: "null\n", watchStarts: 0, q: [], seq: 0, ran: [], rescues: 0, effects: [], failed: [], notified: [], violations: [], steps: 0, waking: false, wakeStarts: 0, noTouch: false, mirrors: 0 };
}
const simAll = (sim: Sim): SimOut[] => Object.keys(sim.outs).map((k) => sim.outs[k]!);
const simBuiltinOn = (sim: Sim): boolean => sim.outs[sim.builtin]?.enabled ?? false;
/** (b) no external on → the built-in on; without a built-in, something on. */
const simDark = (sim: Sim): boolean => {
  const all = simAll(sim);
  const b = sim.outs[sim.builtin];
  if (b) return !b.enabled && !all.some((x) => x !== b && x.enabled);
  return all.length > 0 && !all.some((x) => x.enabled);
};
/** an event later; a named one (a Qt Timer) replaces its earlier self. */
function simLater(sim: Sim, ms: number, e: CtlEvent, name = ""): void {
  if (name !== "") sim.q = sim.q.filter((t) => t.name !== name);
  sim.q.push({ at: sim.now + ms, seq: sim.seq++, e, name });
}
const STEP_CAP = 200000;
function simFeed(sim: Sim, e: CtlEvent): void {
  if (++sim.steps > STEP_CAP) throw new Error("simulation step cap hit: the reconciler loops");
  e.now = sim.now;
  const out = ctlStep(sim.ctl, e);
  sim.ctl = out.ctl;
  for (const fx of out.effects) simRun(sim, fx);
  for (const see of watchers.get(sim) ?? []) see();
  // the provider's countdown: a tick a second while a change awaits keep/revert.
  if (sim.ctl.revert !== null) {
    if (!sim.q.some((t) => t.name === "tick")) simLater(sim, 1000, { kind: "tick", now: 0 }, "tick");
  } else sim.q = sim.q.filter((t) => t.name !== "tick");
}
function simApply(sim: Sim, st: { output: string; action: string; value?: string }): boolean {
  const o = sim.outs[st.output];
  sim.ran.push(`${st.output} ${st.action}${st.value ? " " + st.value : ""}`);
  if (!o) return false;
  if (st.action === "off") {
    if (!simAll(sim).some((x) => x !== o && x.enabled)) sim.violations.push(`off ${st.output} with nothing else on`);
    o.enabled = false;
  } else if (st.action === "on") {
    if (sim.refuseOn.has(st.output)) return false;
    if (!sim.ignoreOn.has(st.output)) o.enabled = true;
  } else if (st.action === "transform") o.transform = jsonTransform[st.value!] ?? "Normal";
  else if (st.action === "scale") o.scale = Number(st.value);
  else if (st.action === "position") o.x = Number(st.value!.split(" ")[0]);
  else if (st.action === "vrr") o.vrr = st.value === "on";
  return true;
}
function simRun(sim: Sim, fx: CtlEffect): void {
  sim.effects.push(fx);
  const hook = (sim as Sim & { ddcHook?: (fx: CtlEffect) => void }).ddcHook;
  if (fx.kind === "ddc") {
    // no ddcutil by default: it finds nothing.
    if (hook) hook(fx);
    else simLater(sim, 150, { kind: "ddcDone", now: 0, ok: false });
    return;
  }
  if (fx.kind === "mirrorStart") {
    if (sim.mirrors > 0) sim.violations.push("a second mirror");
    sim.mirrors += 1;
  } else if (fx.kind === "mirrorStop") sim.mirrors -= 1;
  if (fx.kind === "read") {
    if (sim.readFails > 0) {
      sim.readFails -= 1;
      simLater(sim, 5 + sim.readDelay, { kind: "read", now: 0, ok: false, gen: fx.gen });
    } else simLater(sim, 5 + sim.readDelay, { kind: "read", now: 0, ok: true, outputs: simJson(sim), gen: fx.gen });
  } else if (fx.kind === "run") simLater(sim, 5, { kind: "ran", now: 0, ok: simApply(sim, fx.step) });
  else if (fx.kind === "rescue") {
    sim.rescues += 1;
    simLater(sim, 5, { kind: "rescued", now: 0, ok: simApply(sim, fx.step) });
  } else if (fx.kind === "timer") simLater(sim, fx.ms, { kind: "timer", now: 0, name: fx.name }, "timer:" + fx.name);
  else if (fx.kind === "cancel") sim.q = sim.q.filter((t) => t.name !== "timer:" + fx.name);
  else if (fx.kind === "watch") sim.watchStarts += 1;
  else if (fx.kind === "writeRules") {
    if (sim.saveFails) simLater(sim, 5, { kind: "rulesSaved", now: 0, ok: false });
    else {
      sim.rulesText = sim.saveReadsBack ?? fx.text;
      simLater(sim, 5, { kind: "rulesSaved", now: 0, ok: true });
    }
  } else if (fx.kind === "reloadRules") simLater(sim, 5, simRulesEvent(sim));
  else if (fx.kind === "persist") {
    if (!sim.persistFails) sim.persisted = fx.pending ? JSON.stringify(fx.pending) + "\n" : "null\n";
    simLater(sim, 5, { kind: "persisted", now: 0, token: fx.token, ok: !sim.persistFails });
  } else if (fx.kind === "failed") sim.failed.push({ request: fx.request, reason: fx.reason });
  else if (fx.kind === "notify") sim.notified.push(fx.text);
  else if (fx.kind === "wakeWatch") {
    if (sim.waking) sim.violations.push("a second wake watcher");
    sim.wakeStarts += 1;
    if (sim.noTouch) simLater(sim, 5, { kind: "wakeExited", now: 0, code: wakeNoTouch }, "wake-exit");
    else sim.waking = true;
  } else if (fx.kind === "wakeStop") {
    sim.waking = false;
    sim.q = sim.q.filter((t) => t.name !== "wake-exit");
  }
}
const simRulesEvent = (sim: Sim): CtlEvent => (sim.rulesText === null ? { kind: "rulesLoaded", now: 0, ok: false } : { kind: "rulesLoaded", now: 0, ok: true, text: sim.rulesText });
function simNext(sim: Sim): void {
  sim.q.sort((a, b) => a.at - b.at || a.seq - b.seq);
  const t = sim.q.shift()!;
  sim.now = Math.max(sim.now, t.at);
  simFeed(sim, t.e);
}
/** run events in order for `ms` of simulated time. */
function simFor(sim: Sim, ms: number): void {
  const end = sim.now + ms;
  for (;;) {
    sim.q.sort((a, b) => a.at - b.at || a.seq - b.seq);
    if (sim.q.length === 0 || sim.q[0]!.at > end) break;
    simNext(sim);
  }
  sim.now = end;
}
/** run until nothing is scheduled; throws past `cap` events (a loop or a timer that never stops). */
function simSettle(sim: Sim, cap = 5000): void {
  for (let n = 0; sim.q.length > 0; n++) {
    if (n >= cap) throw new Error(`not quiescent after ${cap} events: ${sim.q.map((t) => t.name || t.e.kind).join(", ")}`);
    simNext(sim);
  }
}
function simStart(sim: Sim): void {
  let persisted: unknown = null;
  try {
    persisted = JSON.parse(sim.persisted);
  } catch (_) {
    persisted = null;
  }
  simFeed(sim, { kind: "start", now: 0, persisted, session: sim.session });
  if (!sim.holdRules) simLater(sim, 1, simRulesEvent(sim));
}
/** the shell killed and started again: its timers and processes die, the files stay. */
function simRestart(sim: Sim): void {
  sim.q = [];
  // the shell's processes die with it (the scope'd mirror is stopped by the provider's onDestruction).
  sim.mirrors = 0;
  sim.waking = false;
  sim.ctl = ctlInit();
  simStart(sim);
}
let opGen = 1000;
const simOp = (sim: Sim, op: string, input: unknown): string => {
  const a = adoptIn("displays", ctlReadback(sim.ctl), ++opGen);
  const b = invokeIn(emptyBook, "displays", op, input, a, sim.now);
  if ("error" in b.start) return b.start.error;
  if (b.dispatch) simFeed(sim, { kind: "op", now: 0, request: b.dispatch.request, op: b.dispatch.op, input: b.dispatch.input, target: b.dispatch.target });
  return "accepted";
};
const unplug = (sim: Sim, name: string): void => {
  delete sim.outs[name];
  simFeed(sim, { kind: "udev", now: 0 });
};
const plug = (sim: Sim, o: SimOut): void => {
  sim.outs[o.name] = o;
  simFeed(sim, { kind: "udev", now: 0 });
};
const keep = (sim: Sim): void => simFeed(sim, { kind: "keep", now: 0 });
/** run until the prompt is open (its write confirmed). */
function untilPrompt(sim: Sim): void {
  for (let n = 0; !(sim.ctl.revert !== null && sim.ctl.persisting === 0); n++) {
    if (n > 500 || sim.q.length === 0) throw new Error("no prompt opened");
    simNext(sim);
  }
}
const timersArmed = (sim: Sim): string[] => sim.q.filter((t) => t.name !== "").map((t) => t.name);

test("reconcile S1/S2: unplugging the only enabled external → the panel on; an external that never comes on keeps it", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false }), simDp("DP-1"), simDp("DP-2", "Other", false, "FAKE0002")]);
  simStart(sim);
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), false);
  unplug(sim, "DP-1");
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  const s2 = simNew([simEdp(), simDp("DP-1", "Odyssey G5", false)], ruleG5());
  s2.ignoreOn.add("DP-1");
  simStart(s2);
  simSettle(s2);
  assert.equal(simOp(s2, "swap", null), "accepted");
  simSettle(s2);
  assert.equal(simBuiltinOn(s2), true);
  assert.ok(s2.ran.indexOf("eDP-1 off") < 0, "no off without a confirmed other output");
  assert.deepEqual(s2.violations, []);
});

test("S13: the safety rule runs on every readback, even with a job queued or running", () => {
  const sim = simNew([simEdp(), simDp("DP-1"), simDp("DP-2", "Other", true, "FAKE0002")]);
  simStart(sim);
  simSettle(sim);
  // a long user job is mid-flight when both externals and the panel go dark.
  assert.equal(simOp(sim, "setTransform", { output: "DP-2", transform: "90" }), "accepted");
  untilPrompt(sim);
  sim.outs["eDP-1"]!.enabled = false;
  delete sim.outs["DP-1"];
  delete sim.outs["DP-2"];
  simFeed(sim, { kind: "screens", now: 0 });
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  assert.ok(sim.rescues >= 1, "the failsafe's own process turned it on");
  // and with an idle queue: a read alone is enough.
  sim.outs["eDP-1"]!.enabled = false;
  simFeed(sim, { kind: "timer", now: 0, name: "read" });
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
});

test("S14/S7: a read started before a topology change is discarded and read again", () => {
  let c = ctlInit();
  let out = ctlStep(c, { kind: "start", now: 0, persisted: null, session: "s" });
  c = out.ctl;
  const firstGen = (out.effects.find((x) => x.kind === "read") as { gen: number }).gen;
  c = ctlStep(c, { kind: "udev", now: 1 }).ctl;
  out = ctlStep(c, { kind: "read", now: 2, ok: true, outputs: fixture(edp(off), dp()), gen: firstGen });
  assert.equal(out.ctl.state, null, "stale read not adopted");
  assert.ok(out.effects.some((x) => x.kind === "read" && x.gen === out.ctl.gen), "reread under the current gen");
  // configLoaded bumps the generation too.
  assert.ok(ctlStep(out.ctl, { kind: "configLoaded", now: 3 }).ctl.gen > out.ctl.gen);
  // an off on a stale view: the external was unplugged after the op was queued; the off is dropped.
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  sim.readDelay = 50;
  assert.equal(simOp(sim, "setEnabled", { output: "builtin", on: false }), "accepted");
  untilPrompt(sim);
  delete sim.outs["DP-1"];
  simFeed(sim, { kind: "udev", now: 0 });
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  assert.deepEqual(sim.violations, []);
});

test("S15: a revert drops queued jobs for the same output", () => {
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  assert.equal(simOp(sim, "setTransform", { output: "DP-1", transform: "90" }), "accepted");
  untilPrompt(sim);
  // queued behind the running transform.
  sim.ctl = Object.assign({}, sim.ctl, { running: true });
  assert.equal(simOp(sim, "setEnabled", { output: "DP-1", on: false }), "accepted");
  assert.equal(sim.ctl.queue.length, 1);
  simFeed(sim, { kind: "revert", now: 0 });
  assert.equal(sim.ctl.queue.filter((j) => j.kind === "user").length, 0);
  sim.ctl = Object.assign({}, sim.ctl, { running: false });
  simFeed(sim, { kind: "ran", now: 0, ok: true });
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.enabled, true, "the queued off never ran");
  assert.equal(sim.outs["DP-1"]!.transform, "Normal");
  assert.ok(sim.failed.some((f) => f.reason === "reverted"));
});

test("S16: the pending file is written and confirmed before the change runs", () => {
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  sim.effects = [];
  simOp(sim, "setTransform", { output: "DP-1", transform: "90" });
  for (let n = 0; n < 50 && !sim.effects.some((x) => x.kind === "run"); n++) simNext(sim);
  const kinds = sim.effects.map((x) => x.kind);
  assert.ok(kinds.indexOf("persist") >= 0 && kinds.indexOf("persist") < kinds.indexOf("run"), kinds.join(","));
  assert.notEqual(sim.persisted, "null\n");
  simSettle(sim);
  // a failed write: the change never runs, the request fails.
  const f = simNew([simEdp(), simDp()]);
  simStart(f);
  simSettle(f);
  f.persistFails = true;
  f.ran = [];
  simOp(f, "setTransform", { output: "DP-1", transform: "90" });
  simSettle(f);
  assert.deepEqual(f.ran, []);
  assert.deepEqual(f.failed.map((x) => x.reason), ["driver"]);
  assert.equal(f.ctl.revert, null);
});

test("S17: a pending file from another niri session or another monitor is ignored and cleared", () => {
  const base = st(at(fixture(edp(), dp())));
  const r = revertFor("setTransform", { output: "DP-1", transform: "90" }, base, "displays-9", 0)!;
  const mk = (session: string, serial: string): Sim => {
    const sim = simNew([simEdp(), Object.assign(simDp(), { transform: "90" })]);
    const other = st(at(fixture(edp(), dp({ serial }))));
    sim.persisted = JSON.stringify(pendingFor(other, session, r)) + "\n";
    simStart(sim);
    simSettle(sim);
    return sim;
  };
  const same = mk("/run/user/1000/niri.wayland-1.100.sock", "FAKE0001");
  assert.equal(same.outs["DP-1"]!.transform, "Normal", "same session, same monitor: undone");
  const oldSession = mk("/run/user/1000/niri.wayland-1.99.sock", "FAKE0001");
  assert.equal(oldSession.outs["DP-1"]!.transform, "90");
  assert.equal(oldSession.persisted, "null\n");
  const otherMonitor = mk("/run/user/1000/niri.wayland-1.100.sock", "FAKE9999");
  assert.equal(otherMonitor.outs["DP-1"]!.transform, "90");
  assert.equal(otherMonitor.persisted, "null\n");
  // the file never carries a serial.
  assert.ok(!JSON.stringify(pendingFor(base, "s", r)).includes("FAKE0001"));
  assert.equal(parsePending({ session: "s", ids: [], revert: { undo: [{ output: "x; rm", action: "on" }] } }), null);
});

test("S18/S5: the failsafe backs off, notifies once, and cancels its timer once safe", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false })]);
  sim.refuseOn.add("eDP-1");
  simStart(sim);
  simFor(sim, 30000);
  const fast = sim.rescues;
  assert.ok(fast >= 4 && fast <= 6, `1, 2, 4, 8, 16 s: got ${fast}`);
  simFor(sim, 10 * 60000);
  const slow = sim.rescues - fast;
  assert.ok(slow >= 9 && slow <= 12, `capped at a minute: got ${slow}`);
  assert.equal(sim.notified.length, 1);
  // safe some other way (niri turned it on itself): the next read cancels the timer.
  sim.refuseOn.clear();
  sim.outs["eDP-1"]!.enabled = true;
  sim.effects = [];
  simFeed(sim, { kind: "udev", now: 0 });
  simSettle(sim);
  assert.ok(sim.effects.some((x) => x.kind === "cancel" && x.name === "safety"));
  assert.deepEqual(timersArmed(sim), []);
  // the pure rule.
  const dark = st(at(fixture(edp(off), dp(off))));
  const p1 = safetyPlan(dark, safetyIdle);
  assert.deepEqual(p1.effects.filter((x) => x.kind === "rescue").length, 1);
  assert.deepEqual(safetyPlan(dark, p1.safety).effects, [], "armed: waits for its timer");
  assert.deepEqual(safetyPlan(st(at(fixture(edp(), dp(off)))), p1.safety).effects, [{ kind: "cancel", name: "safety" }]);
});

test("S3: a restart's rollback keeps retrying through read failures until verified", () => {
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  simOp(sim, "setTransform", { output: "DP-1", transform: "90" });
  untilPrompt(sim);
  simFor(sim, 50);
  assert.equal(sim.outs["DP-1"]!.transform, "90");
  // killed; niri refuses the undo for a while and reads fail.
  sim.readFails = 12;
  sim.ignoreOn.add("DP-1");
  const realApply = sim.outs["DP-1"]!;
  let refused = 3;
  const orig = simApply;
  void orig;
  simRestart(sim);
  // the transform undo is dropped by a flaky niri three times.
  const step = (): void => {
    if (refused > 0 && realApply.transform === "Normal") {
      realApply.transform = "90";
      refused -= 1;
    }
  };
  for (let n = 0; n < 4000 && sim.q.length > 0; n++) {
    simNext(sim);
    step();
  }
  assert.equal(sim.outs["DP-1"]!.transform, "Normal");
  assert.equal(sim.persisted, "null\n", "cleared only once verified");
  assert.equal(sim.ctl.rollback, null);
  assert.deepEqual(timersArmed(sim), []);
});

test("S4: a rule turning the built-in off asks on the external; unanswered, it comes back", () => {
  const sim = simNew([simEdp()], ruleG5());
  simStart(sim);
  simSettle(sim);
  plug(sim, simDp());
  untilPrompt(sim);
  assert.equal(sim.ctl.revert!.output, "DP-1");
  assert.equal(sim.ctl.revert!.label, "built-in display off");
  simFor(sim, 2000);
  assert.equal(simBuiltinOn(sim), false);
  assert.notEqual(sim.persisted, "null\n");
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true, "nobody kept it: back on");
  assert.equal(sim.persisted, "null\n");
  // kept: stays off.
  const k = simNew([simEdp()], ruleG5());
  simStart(k);
  simSettle(k);
  plug(k, simDp());
  untilPrompt(k);
  simFor(k, 2000);
  keep(k);
  simSettle(k);
  assert.equal(simBuiltinOn(k), false);
  assert.equal(k.persisted, "null\n");
});

test("S6: rules snapshot only kept, verified changes", () => {
  const sim = simNew([simEdp(), simDp()], ruleG5({ builtinOff: false, remember: true }));
  simStart(sim);
  simSettle(sim);
  simOp(sim, "setTransform", { output: "DP-1", transform: "90" });
  untilPrompt(sim);
  simFor(sim, 100);
  // remembering now would snapshot the unconfirmed 90.
  assert.equal(simOp(sim, "setRule", { output: "DP-1", key: "remember", on: true }), "busy");
  simSettle(sim);
  assert.notEqual(parseRules(JSON.parse(sim.rulesText!)).monitors[0]!.transform, "90", "reverted: no snapshot");
  simOp(sim, "setTransform", { output: "DP-1", transform: "90" });
  untilPrompt(sim);
  simFor(sim, 100);
  keep(sim);
  simSettle(sim);
  assert.equal(parseRules(JSON.parse(sim.rulesText!)).monitors[0]!.transform, "90", "kept: followed");
  // kept before it applied, then it failed: no snapshot of the failure.
  const f = simNew([simEdp(), simDp()], ruleG5({ builtinOff: false, remember: true }));
  simStart(f);
  simSettle(f);
  f.ignoreOn.add("x");
  simOp(f, "setTransform", { output: "DP-1", transform: "180" });
  untilPrompt(f);
  keep(f);
  delete f.outs["DP-1"];
  simSettle(f);
  assert.notEqual(parseRules(JSON.parse(f.rulesText!)).monitors[0]!.transform, "180");
});

test("S8: a failed or malformed save clears saving, fails the request, keeps the last good rules", () => {
  const good = ruleG5();
  const sim = simNew([simEdp(), simDp()], good);
  simStart(sim);
  simSettle(sim);
  sim.saveFails = true;
  assert.equal(simOp(sim, "setRule", { output: "DP-1", key: "remember", on: true }), "accepted");
  simSettle(sim);
  assert.deepEqual(sim.failed.map((f) => f.reason), ["driver"]);
  assert.equal(sim.ctl.saving, null);
  assert.deepEqual(sim.ctl.rules, good);
  sim.saveFails = false;
  sim.saveReadsBack = "{ nope";
  assert.equal(simOp(sim, "setRule", { output: "DP-1", key: "remember", on: true }), "accepted");
  simSettle(sim);
  assert.deepEqual(sim.failed.map((f) => f.reason), ["driver", "driver"]);
  assert.equal(sim.ctl.saving, null);
  assert.deepEqual(sim.ctl.rules, good);
  // the next save goes through and settles on its readback.
  sim.saveReadsBack = null;
  sim.rulesText = rulesText(good);
  const a = adoptIn("displays", ctlReadback(sim.ctl), ++opGen);
  const b = invokeIn(emptyBook, "displays", "setRule", { output: "DP-1", key: "remember", on: true }, a, 0);
  simFeed(sim, { kind: "op", now: 0, request: b.dispatch!.request, op: "setRule", input: b.dispatch!.input, target: b.dispatch!.target });
  simSettle(sim);
  const book = observeIn(b.book, "displays", adoptIn("displays", ctlReadback(sim.ctl), ++opGen));
  assert.equal((statusIn(book, b.dispatch!.request) as { phase: string }).phase, "applied");
  // the provider reloads after onSaved returns.
  const qml = readFileSync(new URL("./DisplaysProvider.qml", import.meta.url), "utf8");
  assert.match(qml, /case "reloadRules": Qt\.callLater/);
});

test("S12: a late `builtin` override re-parses the cached outputs before reconciling", () => {
  const sim = simNew([Object.assign(simDp("Virtual-1", "Virtual-1", true, "V1")), simDp("Virtual-2", "Virtual-2", true, "V2")], { builtin: "Virtual-1", monitors: [] });
  sim.builtin = "Virtual-1";
  sim.holdRules = true;
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.ctl.state!.outputs.some((o) => o.builtin), false);
  simFeed(sim, simRulesEvent(sim));
  assert.equal(sim.ctl.state!.outputs.find((o) => o.builtin)?.name, "Virtual-1", "re-parsed on load");
  simSettle(sim);
  sim.outs["Virtual-1"]!.enabled = false;
  unplug(sim, "Virtual-2");
  simSettle(sim);
  assert.equal(sim.outs["Virtual-1"]!.enabled, true);
});

test("S11: the wrapper prepends niri and qs to PATH", () => {
  const nix = readFileSync(new URL("../package.nix", import.meta.url), "utf8");
  assert.ok(!/--suffix PATH/.test(nix));
  assert.match(nix, /--prefix PATH : \$out\/bin/);
});

/** mulberry32: small, seedable, good enough to shuffle events. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("S19 property: random events end settled, lit, quiet and with no stale pending file", () => {
  const kinds = ["plug1", "unplug1", "plug2", "unplug2", "swap", "userOnOff", "userTransform", "keepOrRevert", "ruleToggle", "configLoaded", "readFail", "ackNotApplied", "staleRead", "restart", "watcher", "rulesLoad", "touch", "vrr", "primary", "connect", "mirrorExit", "ddcSet", "ddcRefresh"] as const;
  const weights = [6, 5, 4, 4, 5, 5, 5, 4, 3, 3, 3, 3, 3, 3, 1, 1, 4, 2, 3, 3, 2, 3, 2];
  const total = weights.reduce((a, b) => a + b, 0);
  const count: Record<string, number> = {};
  for (const k of kinds) count[k] = 0;
  const runs = 400;
  const base = Number(process.env["DISPLAYS_SEED"] ?? 20261221);
  for (let run = 0; run < runs; run++) {
    const seed = base + run;
    const rnd = mulberry32(seed);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const rules = rnd() < 0.6 ? ruleG5({ remember: rnd() < 0.5, transform: "90" }) : null;
    const sim = simNew([Object.assign(simEdp(), { enabled: rnd() < 0.7 })].concat(rnd() < 0.5 ? [simDp("DP-1", "Odyssey G5", rnd() < 0.5)] : []), rules);
    if (rnd() < 0.5) ddcSim(sim);
    try {
      if (rnd() < 0.2) sim.holdRules = true;
      simStart(sim);
      for (let i = 0; i < 30; i++) {
        let r = rnd() * total;
        let k = 0;
        while (r >= weights[k]!) r -= weights[k++]!;
        const kind = kinds[k]!;
        count[kind] = (count[kind] ?? 0) + 1;
        if (kind === "plug1") plug(sim, simDp("DP-1", "Odyssey G5", rnd() < 0.5));
        else if (kind === "plug2") plug(sim, simDp("DP-2", "Other", rnd() < 0.5, "FAKE0002"));
        else if (kind === "unplug1" || kind === "unplug2") {
          const n = kind === "unplug1" ? "DP-1" : "DP-2";
          if (sim.outs[n]) unplug(sim, n);
          else plug(sim, simDp(n, n === "DP-1" ? "Odyssey G5" : "Other", true, n === "DP-1" ? "FAKE0001" : "FAKE0002"));
        } else if (kind === "swap") simOp(sim, "swap", null);
        else if (kind === "userOnOff") simOp(sim, "setEnabled", { output: pick(["builtin", "DP-1", "DP-2"]), on: rnd() < 0.5 });
        else if (kind === "userTransform") simOp(sim, "setTransform", { output: pick(["main", "DP-1", "builtin"]), transform: pick(["normal", "90", "180"]) });
        else if (kind === "keepOrRevert") simFeed(sim, { kind: rnd() < 0.5 ? "keep" : "revert", now: 0 });
        else if (kind === "ruleToggle") simOp(sim, "setRule", { output: pick(["DP-1", "DP-2"]), key: "remember" as const, on: rnd() < 0.5 });
        else if (kind === "configLoaded") simFeed(sim, { kind: "configLoaded", now: 0 });
        else if (kind === "readFail") sim.readFails = 1 + Math.floor(rnd() * 4);
        else if (kind === "ackNotApplied") (rnd() < 0.5 ? sim.ignoreOn : sim.refuseOn).add(pick(["eDP-1", "DP-1", "DP-2"]));
        else if (kind === "staleRead") {
          // a read lands late, after a topology change it missed.
          sim.readDelay = 300 + Math.floor(rnd() * 900);
          simFeed(sim, { kind: "timer", now: 0, name: "read" });
          if (sim.outs["DP-1"]) unplug(sim, "DP-1");
          else plug(sim, simDp("DP-1", "Odyssey G5", true));
        } else if (kind === "restart") simRestart(sim);
        else if (kind === "watcher") simFeed(sim, { kind: "watcherExited", now: 0 });
        else if (kind === "touch") {
          if (sim.waking) simFeed(sim, { kind: "touched", now: 0 });
        } else if (kind === "vrr") simOp(sim, "setVrr", { output: "builtin", on: rnd() < 0.5 });
        else if (kind === "primary") simOp(sim, "setPrimary", { output: pick(["builtin", "DP-1", "DP-2"]) });
        else if (kind === "connect") simOp(sim, "setConnect", { output: pick(["DP-1", "DP-2"]), mode: pick(["extend", "replace", "mirror"] as const) });
        else if (kind === "mirrorExit") {
          if (sim.mirrors > 0) {
            sim.mirrors -= 1;
            simFeed(sim, { kind: "mirrorExited", now: 0 });
          }
        } else if (kind === "ddcSet") simOp(sim, "setBrightness", { output: pick(["DP-1", "DP-2"]), percent: Math.floor(rnd() * 101) });
        else if (kind === "ddcRefresh") simFeed(sim, { kind: "ddcRefresh", now: 0 });
        else if (kind === "rulesLoad" && sim.holdRules) {
          sim.holdRules = false;
          simLater(sim, 1, simRulesEvent(sim));
        }
        simFor(sim, rnd() < 0.3 ? 3 : Math.floor(rnd() * 3000));
        if (rnd() < 0.2) {
          sim.ignoreOn.clear();
          sim.refuseOn.clear();
          sim.readDelay = 0;
        }
      }
      // events stop: niri behaves, the rules load, everything settles.
      sim.ignoreOn.clear();
      sim.refuseOn.clear();
      sim.readDelay = 0;
      sim.readFails = 0;
      if (sim.holdRules) {
        sim.holdRules = false;
        simLater(sim, 1, simRulesEvent(sim));
      }
      simSettle(sim, 20000);
      const on = simAll(sim).filter((x) => x.enabled);
      assert.deepEqual(sim.violations, [], "never an unsafe off");
      assert.ok(simAll(sim).length === 0 || on.length > 0, "(a) at least one output on");
      assert.equal(simDark(sim), false, "(b) no external on → the built-in on");
      assert.deepEqual(timersArmed(sim), [], "(c) no timers once safe and confirmed");
      assert.ok(sim.ctl.revert !== null || sim.persisted === "null\n", "(d) no pending file without a prompt");
      assert.equal(sim.waking, !simBuiltinOn(sim) && sim.outs["eDP-1"] !== undefined, "(e) the wake watcher runs iff the built-in is off");
      assert.equal(sim.ctl.revert, null, "settled: the prompt timed out");
      assert.ok(sim.mirrors === 0 || sim.mirrors === 1, "(f) never two mirrors");
      assert.equal(sim.mirrors, sim.ctl.mirror === null ? 0 : 1, "(g) the mirror process matches the state");
      assert.ok(sim.ctl.mirror === null || simBuiltinOn(sim), "(h) a mirror only with the built-in on");
      assert.equal(sim.ctl.ddcBusy, null, "(i) ddcutil idle once settled");
    } catch (err) {
      throw new Error(`seed ${seed} (DISPLAYS_SEED=${seed} reruns it from here): ${(err as Error).message}\nouts ${JSON.stringify(sim.outs)}\nran ${sim.ran.slice(-10).join(", ")}`);
    }
  }
  for (const k of kinds) assert.ok(count[k]! >= 100, `event ${k} only happened ${count[k]} times`);
  console.log("displays property coverage:", JSON.stringify(count));
});

// ---- 1-4: orientation icons, refresh rate and vrr, off confirms, tap-to-wake.



test("setVrr: argv, unsupported refused, settles on readback, no prompt", () => {
  const a = at(fixture(edp(), dp()));
  const b = invokeIn(emptyBook, "displays", "setVrr", { output: "builtin", on: false }, a, 0);
  assert.deepEqual(b.start, { accepted: "displays-1" });
  const step = (b.dispatch!.target as { output: string; action: "vrr"; value: string }[])[0]!;
  assert.deepEqual(stepArgv(step), ["niri", "msg", "output", "eDP-1", "vrr", "off"]);
  assert.deepEqual(invokeIn(emptyBook, "displays", "setVrr", { output: "DP-1", on: true }, a, 0).start, { error: "unavailable" });
  assert.equal(revertFor("setVrr", { output: "eDP-1", on: false }, st(a), "r", 0), null);
  const book = observeIn(b.book, "displays", at(fixture(edp({ vrr_enabled: false }), dp())));
  assert.equal((statusIn(book, "displays-1") as { phase: string }).phase, "applied");
  // through the reconciler: one step, read back, no pending file.
  const sim = simNew([Object.assign(simEdp(), { vrr: true }), simDp()]);
  simStart(sim);
  simSettle(sim);
  assert.equal(simOp(sim, "setVrr", { output: "builtin", on: false }), "accepted");
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.vrr, false);
  assert.ok(sim.ran.indexOf("eDP-1 vrr off") >= 0);
  assert.equal(sim.persisted, "null\n");
  assert.equal(sim.ctl.revert, null);
});


test("tap-to-wake: wanted iff the built-in is off and a touchscreen may exist", () => {
  assert.equal(wakeWanted(st(at(fixture(edp(), dp()))), "unknown"), false);
  assert.equal(wakeWanted(st(at(fixture(edp(off), dp()))), "unknown"), true);
  assert.equal(wakeWanted(st(at(fixture(edp(off), dp()))), "none"), false);
  assert.equal(wakeWanted(st(at(fixture(dp()))), "unknown"), false);
  assert.equal(wakeWanted(null, "unknown"), false);
});

test("tap-to-wake: a touch turns the panel on, no confirm, and the watcher stops", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false }), simDp()]);
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.waking, true, "watcher runs while the panel is off");
  assert.equal(sim.wakeStarts, 1);
  simFeed(sim, { kind: "touched", now: 0 });
  assert.equal(sim.waking, false, "stopped at the first touch");
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  assert.equal(sim.waking, false);
  assert.equal(sim.ctl.revert, null, "turning on opens no prompt");
  assert.deepEqual(timersArmed(sim), []);
  // panel on: nothing runs. off again by the user: the watcher comes back.
  assert.equal(simOp(sim, "setEnabled", { output: "builtin", on: false }), "accepted");
  untilPrompt(sim);
  simFor(sim, 100);
  assert.equal(sim.waking, true);
  // a touch during the keep prompt is its revert, now.
  simFeed(sim, { kind: "touched", now: 0 });
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  assert.equal(sim.persisted, "null\n");
  assert.deepEqual(sim.violations, []);
});

test("tap-to-wake: no touchscreen → no watcher until a drm event; a crash restarts with backoff", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false }), simDp()]);
  sim.noTouch = true;
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.wakeStarts, 1);
  assert.equal(sim.ctl.touch, "none");
  sim.noTouch = false;
  simFeed(sim, { kind: "udev", now: 0 });
  simSettle(sim);
  assert.equal(sim.waking, true);
  assert.equal(sim.wakeStarts, 2);
  // the watcher dies: restarted after a backoff, not at once.
  sim.waking = false;
  simFeed(sim, { kind: "wakeExited", now: 0, code: 1 });
  assert.equal(sim.waking, false);
  simFor(sim, 1100);
  assert.equal(sim.waking, true);
  assert.equal(sim.wakeStarts, 3);
});

// ---- the redesign: list, page, primary, connect behavior, ddc, mirror.

const page = (a: Availability<unknown>, out: string, book = emptyBook) => detailOf(book, "displays", a, null, "", out);
const rowsOf = (d: ReturnType<typeof page>) => d.sections.flatMap((x) => x.rows);

test("list: one row per display, names, brightness kind, off rows say so", () => {
  const s = st(adoptIn("displays", { backend: true, outputs: fixture(edp(), dp(), dp({ name: "HDMI-A-1", make: "Unknown", model: "Unknown", serial: "FAKE0003", logical: null, current_mode: null })), rules: { monitors: [] }, ddc: { "DP-1": { percent: 40 } } }, ++gen));
  const rows = listRows(s);
  assert.deepEqual(rows.map((r) => [r.output, r.label, r.brightness, r.percent, r.detail]), [
    ["eDP-1", "Built-in display", "backlight", -1, "primary"],
    ["DP-1", "Samsung Electric Company Odyssey G5", "ddc", 40, ""],
    ["HDMI-A-1", "HDMI-A-1", "none", -1, "off"],
  ]);
  // no DDC: muted "no brightness control".
  assert.equal(listRows(st(at(fixture(edp(), dp()))))[1]!.detail, "no brightness control");
  // the tile follows the primary display, and counts.
  assert.deepEqual(tileOf(s), { output: "eDP-1", builtin: true, brightness: "backlight", percent: -1, count: 3 });
  assert.equal(tileOf(null), null);
});

test("page: brightness, resolution, refresh, vrr, orientation, scale, primary, connect, off", () => {
  const a = adoptIn("displays", { backend: true, outputs: fixture(edp(), dp()), rules: ruleG5(), ddc: { "DP-1": { percent: 55 } } }, ++gen);
  const d = page(a, "DP-1");
  assert.equal(d.title, "Samsung Electric Company Odyssey G5");
  assert.deepEqual(d.sections.map((x) => x.title), ["", "Resolution", "Refresh rate", "Arrangement", "When connected", ""]);
  const rows = rowsOf(d);
  const { target, ...range } = rows[0]!.range!;
  assert.deepEqual(range, { percent: 55, min: 0, max: 100, op: "setBrightness" });
  assert.match(target, /DP-1/, "a drag is for this display only");
  assert.deepEqual(rows.filter((r) => r.key.indexOf(":res:") > 0).map((r) => [r.label, r.checked]), [["2560×1440", true], ["1920×1080", false]]);
  const orient = rows.find((r) => r.key === "DP-1:rotate")!;
  assert.deepEqual(orient.options!.map((x) => [x.label, x.symbol, x.symbolRotation]), [["0°", "display", 0], ["90°", "display", -90], ["180°", "display", 180], ["270°", "display", 90]]);
  assert.ok(rows.find((r) => r.key === "DP-1:scale")!.options!.every((x) => x.symbol === ""));
  const primary = rows.find((r) => r.key === "DP-1:primary")!;
  assert.equal(primary.label, "Use as primary display");
  assert.equal(primary.checked, false);
  assert.deepEqual(primary.action, { op: "setPrimary", input: { output: "DP-1" } });
  const connect = rows.find((r) => r.key === "DP-1:connect")!;
  assert.deepEqual(connect.options!.map((x) => [x.key, x.label, x.checked]), [["extend", "Extend", false], ["replace", "Replace", true], ["mirror", "Mirror", false]]);
  assert.equal(rows.find((r) => r.key === "DP-1:connect:why")!.detail, "the built-in turns off while it's connected");
  const mirror = page(adoptIn("displays", { backend: true, outputs: fixture(edp(), dp()), rules: ruleG5({ connect: "mirror" }) }, ++gen), "DP-1");
  assert.match(rowsOf(mirror).find((r) => r.key === "DP-1:connect:why")!.detail, /laggy, not for games/);
  // the built-in: no connect section, no DDC slider; vrr shows where supported.
  const b = page(a, "eDP-1");
  assert.equal(b.title, "Built-in display");
  assert.ok(b.sections.every((x) => x.title !== "When connected"));
  assert.ok(rowsOf(b).every((r) => r.kind !== "range"));
  assert.equal(rowsOf(b).find((r) => r.key === "eDP-1:vrr")!.checked, true);
  assert.ok(rowsOf(d).every((r) => r.key !== "DP-1:vrr"));
  // off asks first; on never does.
  assert.deepEqual(rowsOf(b).find((r) => r.key === "eDP-1:on")!.confirm, { title: "Turn off Built-in display?", detail: "touch the screen to turn it back on", action: "Turn off" });
  const offd = page(at(fixture(edp(off), dp())), "eDP-1");
  assert.deepEqual(rowsOf(offd).map((r) => [r.key, r.confirm]), [["eDP-1:on", null]]);
  // an odd scale joins the presets.
  const odd = page(at(fixture(edp({ logical: { x: 0, y: 0, width: 1067, height: 667, scale: 1.8, transform: "Normal" } }))), "eDP-1");
  assert.ok(rowsOf(odd).find((r) => r.key === "eDP-1:scale")!.options!.some((o) => o.label === "1.8×" && o.checked));
  // a refusal lands on its row (two screens: this one's off is a real off).
  const refused = detailOf(emptyBook, "displays", at(fixture(edp(), dp())), { op: "setEnabled", input: { on: false, output: "eDP-1" }, reason: "denied" }, "", "eDP-1");
  assert.equal(rowsOf(refused).find((r) => r.key === "eDP-1:on")!.detail, "last display on");
  // no scope: every page, titled by display.
  assert.equal(detailOf(emptyBook, "displays", a, null, "").sections[0]!.title, "Built-in display · eDP-1 · Resolution");
});

test("resolution and refresh: unique resolutions, rates filtered to the current one, 'up to' with vrr", () => {
  const o = st(at(fixture(dp()))).outputs[0]!;
  assert.deepEqual(resolutionChoices(o).map((r) => [r.width, r.height, r.mode, r.checked]), [[2560, 1440, "2560x1440@143998", true], [1920, 1080, "1920x1080@60000", false]]);
  assert.deepEqual(refreshChoices(o).map((r) => [r.label, r.mode, r.checked]), [["144 Hz", "2560x1440@143998", true], ["60 Hz", "2560x1440@59951", false]]);
  const e = st(at(fixture(edp()))).outputs[0]!;
  // duplicates collapse; vrr on: the rate is a ceiling.
  assert.deepEqual(refreshChoices(e).map((r) => r.label), ["up to 144 Hz", "up to 60 Hz"]);
  assert.deepEqual(resolutionChoices(e).length, 1);
  assert.deepEqual(refreshChoices(st(at(fixture(edp({ vrr_enabled: false })))).outputs[0]!).map((r) => r.label), ["144 Hz", "60 Hz"]);
  // a resolution switch keeps the current rate where it exists.
  const sixty = st(at(fixture(dp({ current_mode: 1, modes: [{ width: 2560, height: 1440, refresh_rate: 143998 }, { width: 2560, height: 1440, refresh_rate: 60000 }, { width: 1920, height: 1080, refresh_rate: 60000 }, { width: 1920, height: 1080, refresh_rate: 120000 }] })))).outputs[0]!;
  assert.equal(resolutionChoices(sixty)[1]!.mode, "1920x1080@60000");
  assert.equal(rateLabel({ refresh: 143998 }, true), "up to 144 Hz");
});

test("primary: by make/model hash, never a serial; placed at 0,0, others to its right", () => {
  const s = st(at(fixture(edp(), dp())));
  assert.equal(primaryOf(s)!.name, "eDP-1", "the default is the built-in");
  const r = withPrimary(s.rules, s.outputs[1]!);
  assert.equal(r.primary, monitorId(s.outputs[1]!));
  assert.ok(!rulesText(r).includes("FAKE0001"));
  const p = st(at(fixture(edp(), dp()), r));
  assert.equal(primaryOf(p)!.name, "DP-1");
  assert.deepEqual(positionSteps(p), [{ output: "DP-1", action: "position", value: "0 0" }, { output: "eDP-1", action: "position", value: "2560 0" }]);
  assert.deepEqual(positionSteps(s), [], "the built-in primary: today's layout");
  // the primary off: the built-in leads again.
  assert.equal(primaryOf(st(at(fixture(edp(), dp(off)), r)))!.name, "eDP-1");
  // the built-in clears the key.
  assert.equal(withPrimary(r, s.outputs[0]!).primary, undefined);
  // the op writes rules; "primary" resolves for the launcher and games.
  const b = invokeIn(emptyBook, "displays", "setPrimary", { output: "DP-1" }, at(fixture(edp(), dp())), 0);
  assert.equal(JSON.parse((b.dispatch!.target as { text: string }).text).primary, monitorId(s.outputs[1]!));
  const g = invokeIn(emptyBook, "displays", "sendGames", { output: "primary" }, at(fixture(edp(), dp()), r), 0);
  assert.deepEqual(g.dispatch!.target, { output: "DP-1" });
  assert.deepEqual(invokeIn(emptyBook, "displays", "setPrimary", { output: "DP-1" }, at(fixture(edp(), dp(off))), 0).start, { error: "unavailable" });
});

test("primary through the reconciler: placed at 0,0 and focused once on change", () => {
  const sim = simNew([simEdp()], ruleG5({ connect: "extend" }));
  simStart(sim);
  simSettle(sim);
  assert.ok(!sim.effects.some((f) => f.kind === "focus"), "nothing to focus at start");
  simOp(sim, "setPrimary", { output: "eDP-1" });
  plug(sim, simDp());
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.x, 1280);
  assert.equal(simOp(sim, "setPrimary", { output: "DP-1" }), "accepted");
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.x, 0);
  assert.equal(sim.outs["eDP-1"]!.x, 2560);
  const focus = sim.effects.filter((f) => f.kind === "focus");
  assert.deepEqual(focus, [{ kind: "focus", argv: ["niri", "msg", "action", "focus-monitor", "DP-1"] }]);
  // replugging the primary focuses it again.
  unplug(sim, "DP-1");
  simSettle(sim);
  plug(sim, simDp());
  simSettle(sim);
  assert.equal(sim.effects.filter((f) => f.kind === "focus").length, 3);
  assert.equal(sim.outs["DP-1"]!.x, 0);
});

test("connect behavior: builtinOff migrates to replace; extend, replace and mirror plans", () => {
  assert.equal(parseRules({ monitors: [{ make: "A", model: "B", builtinOff: true }] }).monitors[0]!.connect, "replace");
  assert.equal(parseRules({ monitors: [{ make: "A", model: "B", builtinOff: false, remember: true }] }).monitors[0]!.connect, "extend");
  assert.equal(parseRules({ monitors: [{ make: "A", model: "B", connect: "mirror", builtinOff: true }] }).monitors[0]!.connect, "mirror");
  assert.ok(!rulesText(parseRules({ monitors: [{ make: "A", model: "B", builtinOff: true }] })).includes("builtinOff"));
  // extend: both stay on.
  const ext = simNew([simEdp()], ruleG5({ builtinOff: false, connect: "extend" }));
  simStart(ext);
  simSettle(ext);
  plug(ext, simDp());
  simSettle(ext);
  assert.equal(simBuiltinOn(ext), true);
  assert.equal(ext.ctl.mirror, null);
  // replace: the built-in off behind the keep prompt on the external (S4 covers unkept).
  const rep = simNew([simEdp()], parseRules({ monitors: [{ make: "Samsung Electric Company", model: "Odyssey G5", builtinOff: true }] }));
  simStart(rep);
  simSettle(rep);
  plug(rep, simDp());
  untilPrompt(rep);
  assert.equal(rep.ctl.revert!.output, "DP-1");
  keep(rep);
  simSettle(rep);
  assert.equal(simBuiltinOn(rep), false);
  // mirror: both on, wl-mirror in its own scope; stopped on unplug.
  const mir = simNew([simEdp()], ruleG5({ connect: "mirror" }));
  simStart(mir);
  simSettle(mir);
  plug(mir, simDp());
  simSettle(mir);
  assert.equal(simBuiltinOn(mir), true);
  assert.equal(mir.outs["DP-1"]!.enabled, true);
  assert.deepEqual(mir.ctl.mirror, { output: "DP-1", source: "eDP-1" });
  assert.deepEqual(mir.effects.filter((f) => f.kind === "mirrorStart"), [{ kind: "mirrorStart", argv: ["systemd-run", "--user", "--scope", "--collect", "--quiet", "wl-mirror", "--fullscreen-output", "DP-1", "eDP-1"] }]);
  unplug(mir, "DP-1");
  simSettle(mir);
  assert.equal(mir.ctl.mirror, null);
  assert.equal(mir.effects.filter((f) => f.kind === "mirrorStop").length, 1);
});

test("mirror: wanted only with the built-in on; a mode change stops it; a crash waits for a drm event", () => {
  const on = st(at(fixture(edp(), dp()), ruleG5({ connect: "mirror" })));
  assert.deepEqual(mirrorWanted(on), { output: "DP-1", source: "eDP-1" });
  assert.equal(mirrorWanted(st(at(fixture(edp(off), dp()), ruleG5({ connect: "mirror" })))), null);
  assert.equal(mirrorWanted(st(at(fixture(edp(), dp()), ruleG5({ connect: "extend" })))), null);
  assert.deepEqual(mirrorArgv("DP-1", "eDP-1").slice(0, 4), ["systemd-run", "--user", "--scope", "--collect"]);
  const sim = simNew([simEdp(), simDp()], ruleG5({ connect: "mirror" }));
  simStart(sim);
  simSettle(sim);
  assert.notEqual(sim.ctl.mirror, null);
  simFeed(sim, { kind: "mirrorExited", now: 0 });
  simSettle(sim);
  assert.equal(sim.ctl.mirror, null, "not restarted in a loop");
  simFeed(sim, { kind: "udev", now: 0 });
  simSettle(sim);
  assert.notEqual(sim.ctl.mirror, null, "a drm event tries again");
  assert.equal(simOp(sim, "setConnect", { output: "DP-1", mode: "extend" }), "accepted");
  simSettle(sim);
  assert.equal(sim.ctl.mirror, null);
  assert.ok(sim.effects.some((f) => f.kind === "mirrorStop"));
});

const detectFixture = `Display 1
   I2C bus:  /dev/i2c-7
   DRM connector:           card1-DP-1
   Monitor:                 SAM:Odyssey G5:FAKE0001

Invalid display
   I2C bus:  /dev/i2c-4
   DRM connector:           card1-eDP-1
   Monitor:                 SDC::

Display 2
   I2C bus:  /dev/i2c-9
   DRM connector:           card1-HDMI-A-1
   Monitor:                 GSM:LG TV:FAKE0002
`;

test("ddc: detect parsing maps DRM connectors to niri's, brightness parsing, argv", () => {
  assert.deepEqual(parseDdcDetect(detectFixture), [{ output: "DP-1", bus: 7 }, { output: "HDMI-A-1", bus: 9 }]);
  assert.deepEqual(parseDdcDetect("No displays found."), []);
  assert.ok(!JSON.stringify(parseDdcDetect(detectFixture)).includes("FAKE"));
  assert.equal(parseDdcBrightness("VCP 10 C 50 100\n"), 50);
  assert.equal(parseDdcBrightness("VCP 10 C 30 60"), 50);
  assert.equal(parseDdcBrightness("VCP 10 ERR"), null);
  assert.deepEqual(ddcArgv({ what: "set", output: "DP-1", bus: 7, percent: 40, request: "r" }), ["ddcutil", "--bus", "7", "--noverify", "setvcp", "10", "40"]);
  assert.deepEqual(ddcArgv({ what: "get", output: "DP-1", bus: 7 }), ["ddcutil", "--bus", "7", "getvcp", "10", "--brief"]);
});

/** a ddcutil stand-in: detect answers with the fixture, get with `level`, set records. */
function ddcSim(sim: Sim, level = 70): string[] {
  const ran: string[] = [];
  const orig = sim.effects.length;
  void orig;
  const run = (fx: CtlEffect): void => {
    if (fx.kind !== "ddc") return;
    ran.push(fx.argv.slice(1).join(" "));
    const text = fx.argv[1] === "detect" ? detectFixture : fx.argv.indexOf("getvcp") >= 0 ? `VCP 10 C ${level} 100` : "";
    simLater(sim, 150, { kind: "ddcDone", now: 0, ok: true, text });
  };
  (sim as Sim & { ddcHook?: (fx: CtlEffect) => void }).ddcHook = run;
  return ran;
}

test("ddc: detect once per connect, read once, debounced serialized writes, no polling", () => {
  const sim = simNew([simEdp()]);
  const ran = ddcSim(sim);
  simStart(sim);
  simSettle(sim);
  assert.deepEqual(ran, [], "no externals: ddcutil never runs");
  plug(sim, simDp());
  simSettle(sim);
  assert.deepEqual(ran, ["detect --terse", "--bus 7 getvcp 10 --brief"]);
  assert.deepEqual(ctlReadback(sim.ctl)!.ddc, { "DP-1": { percent: 70 } });
  // a drag: many values, one write of the last, after the debounce.
  for (const p of [10, 20, 30, 40]) {
    simOp(sim, "setBrightness", { output: "DP-1", percent: p });
    simFor(sim, ddcDebounceMs / 3);
  }
  simSettle(sim);
  assert.deepEqual(ran.slice(2), ["--bus 7 --noverify setvcp 10 40"]);
  assert.deepEqual(ctlReadback(sim.ctl)!.ddc, { "DP-1": { percent: 40 } });
  // two writes far apart run one after the other, never together.
  simOp(sim, "setBrightness", { output: "DP-1", percent: 50 });
  simFor(sim, ddcDebounceMs + 10);
  simOp(sim, "setBrightness", { output: "DP-1", percent: 60 });
  simFor(sim, ddcDebounceMs + 10);
  assert.notEqual(sim.ctl.ddcBusy, null);
  simSettle(sim);
  assert.deepEqual(ran.slice(3), ["--bus 7 --noverify setvcp 10 50", "--bus 7 --noverify setvcp 10 60"]);
  // a readback of anything else doesn't re-run ddcutil; the card opening re-reads.
  simFeed(sim, { kind: "configLoaded", now: 0 });
  simSettle(sim);
  assert.equal(ran.length, 5);
  simFeed(sim, { kind: "ddcRefresh", now: 0 });
  simSettle(sim);
  assert.deepEqual(ran.slice(5), ["detect --terse", "--bus 7 getvcp 10 --brief"]);
  // unplugged: forgotten; a write for it is refused.
  unplug(sim, "DP-1");
  simSettle(sim);
  assert.deepEqual(ctlReadback(sim.ctl)!.ddc, {});
  assert.equal(simOp(sim, "setBrightness", { output: "DP-1", percent: 10 }), "stale");
  assert.deepEqual(timersArmed(sim), []);
});

test("ddc: displays without DDC refuse brightness", () => {
  const a = at(fixture(edp(), dp()));
  assert.deepEqual(invokeIn(emptyBook, "displays", "setBrightness", { output: "DP-1", percent: 10 }, a, 0).start, { error: "unavailable" });
  assert.deepEqual(invokeIn(emptyBook, "displays", "setBrightness", { output: "DP-1", percent: 101 }, a, 0).start, { error: "invalid" });
});

test("brightness: one outcome, whether a slider, ipc or the launcher asks, whichever display is primary", () => {
  const step = commands.find((c) => c.id === "brightness")!.steps[0]!;
  assert.ok("vertical" in step);
  const both = fixture(edp(), dp());
  const g5 = withPrimary(parseRules({ monitors: [] }), st(at(both)).outputs[1]!);
  const cases = [
    { rules: { monitors: [] }, name: "eDP-1", sent: (p: number) => ["display", "setBrightness", Math.max(3, p)] },
    { rules: g5, name: "DP-1", sent: (p: number) => ["displays", "setBrightness", { output: "DP-1", percent: p }] },
  ];
  const all = { display: adoptIn("display", { backend: true, percent: 50 }, 1) };
  for (const { rules, name, sent } of cases) for (const percent of [0, 40, 100]) {
    const a = adoptIn("displays", { backend: true, outputs: both, rules, ddc: { "DP-1": { percent: 70 } } }, ++gen);
    const slider = invokeIn(emptyBook, "displays", "setBrightness", { output: name, percent }, a, 0, all);
    const ipc = invokeJson(emptyBook, "displays", "setBrightness", JSON.stringify({ output: name, percent }), a, 0, all);
    // the launcher sets the number on its call's input (../launcher/results.ts).
    const launcher = invokeIn(emptyBook, step.vertical, step.op, Object.assign({}, step.input, { percent }), a, 0, all);
    for (const b of [slider, ipc, launcher]) assert.deepEqual([b.dispatch!.vertical, b.dispatch!.op, b.dispatch!.target], sent(percent));
  }
});

test("setConnect leaves the saved settings alone: during a prompt, and with the monitor off", () => {
  const saved = { transform: "90", scale: 1.25, mode: "2560x1440@59951" };
  const rules = ruleG5({ builtinOff: false, remember: true, ...saved });
  // turned but not kept; and off, with nothing of its own to read.
  for (const [out, confirming] of [[dp({ logical: { x: 1280, y: 0, width: 2560, height: 1440, scale: 1, transform: "180" } }), true], [dp(off), false]] as const) {
    const a = adoptIn("displays", { backend: true, outputs: fixture(edp(), out), rules, confirming }, ++gen);
    const b = invokeIn(emptyBook, "displays", "setConnect", { output: "DP-1", mode: "replace" }, a, 0);
    const text = (b.dispatch!.target as { text: string }).text;
    assert.deepEqual(JSON.parse(text).monitors, [{ make: "Samsung Electric Company", model: "Odyssey G5", connect: "replace", remember: true, ...saved }]);
  }
});

test("resolution and refresh rate fold to their current choice", () => {
  const d = detailOf(emptyBook, "displays", at(fixture(dp())), null, "", "DP-1");
  const res = d.sections.find((x) => x.title === "Resolution")!;
  const rate = d.sections.find((x) => x.title === "Refresh rate")!;
  assert.equal(res.fold, true);
  assert.equal(res.summary, "2560×1440");
  assert.equal(rate.fold, true);
  assert.equal(rate.summary, "144 Hz");
  // other sections never fold.
  assert.ok(d.sections.filter((x) => x.title !== "Resolution" && x.title !== "Refresh rate").every((x) => !x.fold && x.summary === ""));
});

test("panel transform for the edge gestures: the built-in's, only while on", () => {
  assert.equal(displaysPanelTransform({ backend: true, outputs: fixture(edp()) }), "normal");
  assert.equal(displaysPanelTransform({ backend: true, outputs: fixture(edp({ logical: { x: 0, y: 0, width: 800, height: 1280, scale: 1.5, transform: "90" } })) }), "90");
  assert.equal(displaysPanelTransform({ backend: true, outputs: fixture(dp()) }), "");
  assert.equal(displaysPanelTransform({ backend: false }), "");
});

test("the only screen's off switch sleeps instead of being refused", () => {
  const one = detailOf(emptyBook, "displays", at(fixture(edp())), null, "", "eDP-1");
  const row = one.sections.flatMap((x) => x.rows).find((r) => r.key === "eDP-1:on")!;
  assert.deepEqual(row.action, { op: "setEnabled", input: { output: "eDP-1", on: false } }, "the launcher's call: the operation decides");
  assert.equal(row.confirm!.title, "Turn off the screen?");
  // with another screen on, it turns this one off (and the safety rule applies).
  const two = detailOf(emptyBook, "displays", at(fixture(edp(), dp())), null, "", "eDP-1");
  const r2 = two.sections.flatMap((x) => x.rows).find((r) => r.key === "eDP-1:on")!;
  assert.equal(r2.action!.op, "setEnabled");
  // the op itself: one effect, nothing queued.
  const c = ctlStep(ctlStep(ctlInit(), { kind: "read", ok: true, gen: 0, outputs: fixture(edp()), now: 0 } as CtlEvent).ctl, { kind: "op", request: "r1", op: "sleep", input: null, target: null, now: 1 } as CtlEvent);
  assert.deepEqual(c.effects.map((f) => f.kind), ["sleep", "read"], "and a read, to settle it");
});

// ---- auto-rotate's turns: the "auto" job (rotate.ts decides the way).

const autoTurn = (sim: Sim, to: Displays["outputs"][number]["transform"] | null, on = true): void => simFeed(sim, { kind: "auto", now: 0, on, to });
const autoNews = (sim: Sim): string[] => sim.effects.filter((f) => f.kind === "auto").map((f) => (f as { news: string }).news);
const turns = (sim: Sim): string[] => sim.ran.filter((r) => r.startsWith("eDP-1 transform"));
const autoSim = (outs: SimOut[] = [simEdp()], rules: Rules | null = null): Sim => {
  const sim = simNew(outs, rules);
  simStart(sim);
  simSettle(sim);
  return sim;
};

test("auto: turns the built-in through the queue, no prompt, no pending file, no rule; a still device runs nothing", () => {
  const sim = autoSim([simEdp(), simDp()], ruleG5({ builtinOff: false, connect: "extend", remember: true }));
  const persists = sim.effects.filter((f) => f.kind === "persist").length, rules = sim.rulesText;
  autoTurn(sim, "90");
  simSettle(sim);
  assert.deepEqual(turns(sim), ["eDP-1 transform 90"]);
  assert.equal(sim.outs["DP-1"]!.transform, "Normal");
  assert.equal(sim.ctl.revert, null);
  assert.equal(sim.effects.filter((f) => f.kind === "persist").length, persists);
  assert.equal(sim.rulesText, rules);
  const n = sim.effects.length;
  autoTurn(sim, "90");
  simFor(sim, 3600_000);
  assert.equal(sim.effects.length, n);
  assert.deepEqual(timersArmed(sim), []);
  assert.deepEqual(autoNews(sim), []);
});

test("auto: turns during a slow step or read coalesce to the last", () => {
  const sim = autoSim();
  sim.readDelay = 200;
  for (const t of ["90", "180", "270", "normal", "90", "270"] as const) { autoTurn(sim, t); simFor(sim, 30); }
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.transform, "270");
  assert.ok(turns(sim).length <= 3, String(turns(sim)));
});

test("auto: waits behind a prompt, and never opens or answers one", () => {
  const sim = autoSim();
  simOp(sim, "setScale", { output: "builtin", scale: 1.25 });
  untilPrompt(sim);
  autoTurn(sim, "90");
  simFor(sim, 5000);
  assert.deepEqual(turns(sim), []);
  assert.ok(sim.ctl.revert);
  keep(sim);
  simSettle(sim);
  assert.deepEqual(turns(sim), ["eDP-1 transform 90"]);
  assert.equal(sim.outs["eDP-1"]!.scale, 1.25);
});

test("auto: a prompt left to time out is undone first, then the turn", () => {
  const sim = autoSim();
  simOp(sim, "setScale", { output: "builtin", scale: 1.25 });
  untilPrompt(sim);
  autoTurn(sim, "90");
  simFor(sim, revertMs + 5000);
  assert.equal(sim.outs["eDP-1"]!.scale, 1.5);
  assert.equal(sim.outs["eDP-1"]!.transform, "90");
  assert.deepEqual(JSON.parse(sim.persisted), null);
});

test("auto: an orientation picked by hand stands, whenever it comes, and is told once", () => {
  for (const wait of [0, 2, 6, 12, 5000]) {
    const sim = autoSim();
    autoTurn(sim, "90");
    simFor(sim, wait);
    simOp(sim, "setTransform", { output: "builtin", transform: "180" });
    // what rotate still asked for before it heard.
    simFor(sim, 1);
    untilPrompt(sim);
    keep(sim);
    simSettle(sim);
    assert.equal(sim.outs["eDP-1"]!.transform, "180", `picked after ${wait} ms`);
    assert.deepEqual(autoNews(sim), ["picked"]);
    const rb = ctlReadback(sim.ctl)!;
    assert.equal(rb.auto, "picked");
    autoTurn(sim, null, false);
    assert.equal(ctlReadback(sim.ctl)!.auto, "picked");
    autoTurn(sim, null, true);
    assert.equal(ctlReadback(sim.ctl)!.auto, "on");
  }
});

test("auto: picking the way it is now turns it off without a prompt; an external's orientation leaves it on", () => {
  const sim = autoSim([simEdp(), simDp()]);
  autoTurn(sim, "90");
  simSettle(sim);
  simOp(sim, "setTransform", { output: "DP-1", transform: "90" });
  untilPrompt(sim);
  keep(sim);
  simSettle(sim);
  assert.deepEqual(autoNews(sim), []);
  simOp(sim, "setTransform", { output: "eDP-1", transform: "90" });
  simSettle(sim);
  assert.equal(sim.ctl.revert, null);
  assert.deepEqual(autoNews(sim), ["picked"]);
  assert.deepEqual(sim.failed, []);
});

test("auto: with the built-in off nothing turns; back on, it turns to the way it is by then", () => {
  const sim = autoSim([simEdp(), simDp()]);
  simOp(sim, "setEnabled", { output: "builtin", on: false });
  untilPrompt(sim);
  keep(sim);
  simSettle(sim);
  autoTurn(sim, "90");
  autoTurn(sim, "270");
  simSettle(sim);
  assert.deepEqual(turns(sim), []);
  unplug(sim, "DP-1");
  simSettle(sim);
  assert.equal(simBuiltinOn(sim), true);
  assert.deepEqual(turns(sim), ["eDP-1 transform 270"]);
});

test("auto: a turn that doesn't take is said once and never loops; the next way is tried", () => {
  const sim = autoSim();
  const real = jsonTransform["90"]!;
  jsonTransform["90"] = "Normal";
  try {
    autoTurn(sim, "90");
    simFor(sim, 600_000);
  } finally { jsonTransform["90"] = real; }
  assert.equal(turns(sim).length, 1);
  assert.deepEqual(autoNews(sim), ["stuck"]);
  autoTurn(sim, "180");
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.transform, "180");
});

test("auto: a config reload that resets the panel is put right; paused or off, it's left alone", () => {
  const sim = autoSim();
  const reload = (): void => { sim.outs["eDP-1"]!.transform = "Normal"; simFeed(sim, { kind: "configLoaded", now: 0 }); simSettle(sim); };
  autoTurn(sim, "90");
  simSettle(sim);
  reload();
  assert.equal(sim.outs["eDP-1"]!.transform, "90");
  autoTurn(sim, null);
  reload();
  assert.equal(sim.outs["eDP-1"]!.transform, "Normal");
  autoTurn(sim, "90");
  simSettle(sim);
  autoTurn(sim, null, false);
  reload();
  assert.equal(sim.outs["eDP-1"]!.transform, "Normal");
});

/** one op as the registry makes it: the request, and what each readback the provider publishes makes of it. */
type Asked = { id: string; phase: () => string };
let askGen = 1_000_000;
const watchers = new WeakMap<Sim, (() => void)[]>();
function ask(sim: Sim, op: string, input: unknown, id: string): Asked | null {
  const now = () => adoptIn("displays", ctlReadback(sim.ctl), ++askGen);
  const b = invokeIn({ seq: Number(id) - 1, requests: [] }, "displays", op, input, now(), sim.now);
  if (!b.dispatch) return null;
  let book = b.book;
  const request = b.dispatch.request;
  const see = (): void => {
    // the provider publishes first, then tells of failures.
    book = observeIn(book, "displays", now());
    if (sim.failed.some((f) => f.request === request)) book = failRequest(book, request, "driver");
  };
  watchers.set(sim, (watchers.get(sim) ?? []).concat([see]));
  simFeed(sim, { kind: "op", now: 0, request, op, input: b.dispatch.input, target: b.dispatch.target });
  return { id: request, phase: () => (statusIn(book, request) as { phase: string }).phase };
}

test("S4: a pick during auto-rotate's turn is applied by a read after its own step, not by what was there", () => {
  const sim = autoSim();
  sim.readDelay = 40;
  autoTurn(sim, "90");
  assert.ok(sim.ctl.running && sim.ctl.job!.kind === "auto");
  // the outputs last read still say normal.
  const a = ask(sim, "setTransform", { output: "builtin", transform: "normal" }, "1")!;
  while (a.phase() === "pending") {
    assert.ok(sim.q.length > 0, "never settled");
    simNext(sim);
  }
  assert.equal(a.phase(), "applied");
  assert.equal(sim.outs["eDP-1"]!.transform, "Normal");
  assert.deepEqual(turns(sim), ["eDP-1 transform 90", "eDP-1 transform normal"]);
});

test("S9: a hotplug while a pick waits changes what \"main\" is: the prompt and its undo are for the output that is turned", () => {
  for (const alias of ["main", "external"]) {
    const sim = autoSim([simEdp(), simDp("DP-2", "Other", true, "FAKE0002")]);
    sim.readDelay = 100;
    autoTurn(sim, "90");
    assert.ok(sim.ctl.running);
    simOp(sim, "setTransform", { output: alias, transform: "180" });
    plug(sim, simDp("DP-1"));
    untilPrompt(sim);
    assert.equal(sim.ctl.revert!.output, "DP-2");
    simFor(sim, revertMs + 10_000);
    assert.deepEqual([sim.outs["DP-2"]!.transform, sim.outs["DP-1"]!.transform], ["Normal", "Normal"]);
    assert.ok(sim.ran.indexOf("DP-2 transform 180") >= 0);
  }
});

test("S2: the orientation it has now can be tapped while auto-rotate is on, and only then; other rows never", () => {
  const options = (auto: string) => {
    const a = adoptIn("displays", { backend: true, outputs: fixture(edp(), dp()), rules: null, auto }, 1);
    return ["eDP-1", "DP-1"].map((o) => detailOf(emptyBook, "displays", a, null, "", o).sections.flatMap((s) => s.rows).filter((r) => r.kind === "segments").map((r) => r.options!.some((x) => x.again)));
  };
  assert.deepEqual(options("on"), [[true, false], [false, false, false]]);
  for (const auto of ["", "picked"]) assert.deepEqual(options(auto), [[false, false], [false, false, false]]);
  assert.match(readFileSync(new URL("../controls/Sections.qml", import.meta.url), "utf8"), /\(!option\.o\.checked \|\| option\.o\.again\) && !option\.o\.busy/);
});

test("random: a request is applied only by a read that started after its own last step; auto never turns while flat or unknown", () => {
  let seed = 9, asked = 0, applied = 0, turned = 0;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const ways = ["normal", "90", "180", "270"] as const;
  for (let run = 0; run < 150; run++) {
    const sim = autoSim([simEdp(), simDp()], ruleG5({ connect: "extend", builtinOff: false }));
    sim.readDelay = r(150);
    let held = rotateInit, flat = true, readFrom = 0, settleAt = 0;
    const turn = (e: RotateEvent): void => {
      const o = rotateStep(held, e);
      held = o.state;
      if (o.timer >= 0) settleAt = o.timer === 0 ? 0 : sim.now + o.timer;
      const a = rotateAsk(held);
      if (a.on !== sim.ctl.auto.on || a.to !== sim.ctl.auto.to) simFeed(sim, { kind: "auto", now: 0, on: a.on, to: a.to });
    };
    turn({ kind: "hold", hold: "" });
    turn({ kind: "panel", panel: "on" });
    turn({ kind: "restore", saved: { on: true } });
    /** requests in flight: when their last step ran, 0 before. */
    const open: { a: Asked; ranAt: number }[] = [];
    let seen = sim.effects.length;
    const watch = (): void => {
      for (; seen < sim.effects.length; seen++) {
        const fx = sim.effects[seen]!;
        if (fx.kind === "read") readFrom = sim.now;
        if (fx.kind === "run") {
          const job = sim.ctl.job!;
          if (job.kind === "auto") { turned++; assert.equal(flat, false, `run ${run}: turned while flat or unknown`); }
          for (const o of open) if (o.a.id === job.request) o.ranAt = sim.now;
        }
      }
      for (let i = open.length - 1; i >= 0; i--) {
        const o = open[i]!, phase = o.a.phase();
        if (phase === "pending") continue;
        if (phase === "applied") {
          applied++;
          assert.ok(o.ranAt > 0 && readFrom >= o.ranAt, `run ${run}: ${o.a.id} applied by a read from ${readFrom}, ran at ${o.ranAt}`);
        }
        open.splice(i, 1);
      }
      if (!sim.ctl.auto.on && sim.ctl.auto.picked && held.wanted) turn({ kind: "picked" });
    };
    const pass = (ms: number): void => {
      const end = sim.now + ms;
      for (;;) {
        sim.q.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const next = Math.min(sim.q[0]?.at ?? Infinity, settleAt === 0 ? Infinity : settleAt);
        if (next > end) break;
        if (settleAt !== 0 && settleAt <= next) { sim.now = Math.max(sim.now, settleAt); settleAt = 0; turn({ kind: "timer" }); }
        else simNext(sim);
        watch();
      }
      sim.now = end;
    };
    for (let i = 0; i < 40; i++) {
      const what = r(14);
      if (what < 6) {
        const orientation = ["normal", "left-up", "right-up", "bottom-up", "undefined"][r(5)]!, tilt = ["vertical", "vertical", "face-up"][r(3)]!;
        flat = orientation === "undefined" || tilt === "face-up";
        turn({ kind: "sensor", status: "live", note: "", orientation, tilt });
      } else if (what === 6) turn({ kind: "hold", hold: (["", "game", "record"] as const)[r(3)]! });
      else if (what === 7) keep(sim);
      else if (what === 8) simFeed(sim, { kind: "revert", now: 0 });
      else if (what === 9) { if (sim.outs["DP-1"]) unplug(sim, "DP-1"); else plug(sim, simDp()); }
      else if (what === 10) turn({ kind: "enable", request: "", on: true });
      else {
        const a = what === 13 ? ask(sim, "swap", null, String(++asked)) : ask(sim, "setTransform", { output: ["builtin", "main", "DP-1"][r(3)]!, transform: ways[r(4)]! }, String(++asked));
        if (a) open.push({ a, ranAt: 0 });
      }
      watch();
      pass(r(900));
    }
    pass(200_000);
    assert.deepEqual(open.map((o) => o.a.phase()), [], `run ${run}: never settled`);
  }
  assert.ok(applied > 300 && turned > 300, `${applied} applied, ${turned} turns`);
});

test("auto, random: tilts among taps, plugs, prompts and reloads: always something on, always settles where it should", () => {
  let seed = 3;
  const r = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const ways = ["normal", "90", "180", "270"] as const;
  for (let run = 0; run < 150; run++) {
    const sim = autoSim([simEdp(), simDp()], ruleG5({ connect: "extend", builtinOff: false }));
    sim.readDelay = r(150);
    let to: (typeof ways)[number] | null = null, on = true, heard = 0;
    for (let i = 0; i < 40; i++) {
      const what = r(12);
      if (what < 5) { to = r(6) === 0 ? null : ways[r(4)]!; on = true; autoTurn(sim, to); }
      else if (what === 5) simOp(sim, "setTransform", { output: "builtin", transform: ways[r(4)]! });
      else if (what === 6) simOp(sim, "swap", null);
      else if (what === 7) keep(sim);
      else if (what === 8) unplug(sim, "DP-1");
      else if (what === 9) plug(sim, simDp());
      else if (what === 10) simFeed(sim, { kind: "configLoaded", now: 0 });
      else simFeed(sim, { kind: "revert", now: 0 });
      // the provider: hears of a pick, and stops asking.
      const picks = autoNews(sim).filter((n) => n === "picked").length;
      if (picks > heard) { heard = picks; on = false; to = null; autoTurn(sim, null, false); }
      simFor(sim, r(900));
    }
    simFor(sim, 200_000);
    assert.deepEqual(sim.violations, [], `run ${run}`);
    assert.equal(simDark(sim), false);
    assert.equal(sim.ctl.revert, null);
    if (on && to !== null && simBuiltinOn(sim)) assert.equal(sim.outs["eDP-1"]!.transform, jsonTransform[to], `run ${run}`);
  }
});
