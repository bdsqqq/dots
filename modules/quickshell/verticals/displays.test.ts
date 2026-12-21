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
import { adoptIn, detailOf, displaysTileShown, invokeIn, invokeJson, observeIn, readOut, statusIn } from "./registry.ts";
import { emptyBook, type Availability } from "./vertical.ts";
import {
  displaysSummary,
  gameWindows,
  ctlInit,
  ctlReadback,
  ctlStep,
  followRules,
  panelFastTries,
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

test("last-output guard: refuse turning off the only enabled output", () => {
  const one = at(fixture(edp()));
  assert.deepEqual(invokeIn(emptyBook, "displays", "setEnabled", { output: "eDP-1", on: false }, one, 0).start, { error: "denied" });
  const extOff = at(fixture(edp(), dp(off)));
  assert.deepEqual(invokeIn(emptyBook, "displays", "setEnabled", { output: "builtin", on: false }, extOff, 0).start, { error: "denied" });
  const both = at(fixture(edp(), dp()));
  const b = invokeIn(emptyBook, "displays", "setEnabled", { output: "builtin", on: false }, both, 0);
  assert.deepEqual(b.start, { accepted: "displays-1" });
  assert.deepEqual(b.dispatch?.target, [{ output: "eDP-1", action: "off" }]);
  // the other one may go off, then it's the last.
  const edpOff = at(fixture(edp(off), dp()));
  assert.deepEqual(invokeIn(emptyBook, "displays", "setEnabled", { output: "DP-1", on: false }, edpOff, 0).start, { error: "denied" });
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

test("rule steps: a newly seen monitor's rule; the panel off last", () => {
  const plugged = st(at(fixture(edp(), dp()), ruleG5({ remember: true, transform: "90", scale: 1.25, mode: "2560x1440@59951" })));
  assert.deepEqual(ruleSteps(plugged, [plugged.outputs[1]!]), [
    { output: "DP-1", action: "mode", value: "2560x1440@59.951" },
    { output: "DP-1", action: "scale", value: "1.25" },
    { output: "DP-1", action: "transform", value: "90" },
    { output: "eDP-1", action: "off" },
  ]);
  // unknown monitor: nothing. remember off: only the panel rule. the monitor off: nothing.
  const bare = st(at(fixture(edp(), dp())));
  assert.deepEqual(ruleSteps(bare, [bare.outputs[1]!]), []);
  const flagOnly = st(at(fixture(edp(), dp()), ruleG5({ transform: "90" })));
  assert.deepEqual(ruleSteps(flagOnly, [flagOnly.outputs[1]!]), [{ output: "eDP-1", action: "off" }]);
  const dark = st(at(fixture(edp(), dp(off)), ruleG5()));
  assert.deepEqual(ruleSteps(dark, [dark.outputs[1]!]), []);
});

test("rules: keyed by make+model, no serials written, follow kept changes", () => {
  const s = st(at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } }))));
  const g5 = s.outputs[1]!;
  let r = withRule(s.rules, g5, "builtinOff", true);
  assert.deepEqual(r.monitors, [{ make: "Samsung Electric Company", model: "Odyssey G5", builtinOff: true, remember: false }]);
  r = withRule(r, g5, "remember", true);
  assert.deepEqual(r.monitors[0], { make: "Samsung Electric Company", model: "Odyssey G5", builtinOff: true, remember: true, transform: "90", scale: 1, mode: "2560x1440@143998" });
  assert.ok(!rulesText(r).includes("FAKE"));
  r = withRule(withRule(r, g5, "remember", false), g5, "builtinOff", false);
  assert.deepEqual(r.monitors, []);
  // setRule writes exactly the text it settles against.
  const a = at(fixture(edp(), dp()));
  const b = invokeIn(emptyBook, "displays", "setRule", { output: "DP-1", key: "builtinOff", on: true }, a, 0);
  const text = (b.dispatch!.target as { text: string }).text;
  assert.deepEqual(JSON.parse(text), { monitors: [{ make: "Samsung Electric Company", model: "Odyssey G5", builtinOff: true, remember: false }] });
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
  assert.deepEqual(parseRules({ monitors: [{ make: "", model: "" }, { make: "A", model: "B", transform: "sideways", scale: 99, mode: "x" }] }).monitors, [{ make: "A", model: "B", builtinOff: false, remember: false }]);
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

test("detail: one section per output, toggles, segments, modes, rule toggles", () => {
  const a = at(fixture(edp(), dp()), ruleG5());
  const d = detailOf(emptyBook, "displays", a, null, "");
  assert.equal(d.status, "ready");
  assert.deepEqual(d.sections.map((x) => x.title), ["Built-in · eDP-1", "Odyssey G5 · DP-1"]);
  const ext = d.sections[1]!.rows;
  assert.deepEqual(ext.map((r) => r.kind), ["toggle", "segments", "segments", "choice", "choice", "choice", "toggle", "toggle", "button"]);
  assert.deepEqual(ext[1]!.options!.map((o) => [o.label, o.checked]), [["0°", true], ["90°", false], ["180°", false], ["270°", false]]);
  assert.deepEqual(ext[2]!.options!.filter((o) => o.checked).map((o) => o.label), ["1×"]);
  assert.equal(ext[6]!.label, "Turn off built-in while connected");
  assert.equal(ext[6]!.checked, true);
  // the built-in's 1.5 is one of the presets; an odd scale gets added.
  const odd = detailOf(emptyBook, "displays", at(fixture(edp({ logical: { x: 0, y: 0, width: 1067, height: 667, scale: 1.8, transform: "Normal" } }))), null, "");
  assert.ok(odd.sections[0]!.rows[2]!.options!.some((o) => o.label === "1.8×" && o.checked));
  // a pending rotation marks its option busy; a refusal shows on the row.
  const b = invokeIn(emptyBook, "displays", "setTransform", { output: "DP-1", transform: "90" }, a, 0);
  const busy = detailOf(b.book, "displays", a, null, "");
  assert.equal(busy.sections[1]!.rows[1]!.busy, true);
  const refused = detailOf(emptyBook, "displays", at(fixture(edp())), { op: "setEnabled", input: { output: "eDP-1", on: false }, reason: "denied" }, "");
  assert.equal(refused.sections[0]!.rows[0]!.detail, "last display on");
  // the same refusal after a trip through QML (keys sorted) still lands on its row.
  const sorted = detailOf(emptyBook, "displays", at(fixture(edp())), { op: "setEnabled", input: { on: false, output: "eDP-1" }, reason: "denied" }, "");
  assert.equal(sorted.sections[0]!.rows[0]!.detail, "last display on");
  assert.equal(sorted.note, "");
  // an off output lists only its switch.
  assert.deepEqual(detailOf(emptyBook, "displays", at(fixture(edp(off), dp())), null, "").sections[0]!.rows.map((r) => r.kind), ["toggle"]);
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

type SimOut = { name: string; make: string; model: string; enabled: boolean; transform: string; scale: number; mode: number; x: number };
type Sim = {
  now: number;
  ctl: Ctl;
  outs: Record<string, SimOut>;
  /** names whose `on` niri acknowledges and never applies. */
  ignoreOn: Set<string>;
  /** names whose `on` exits non-zero. */
  refuseOn: Set<string>;
  /** the next n reads fail. */
  readFails: number;
  rulesText: string | null;
  saveFails: boolean;
  /** rules loads held back until released (async FileView). */
  holdRules: boolean;
  persisted: string;
  watcherAlive: boolean;
  watchStarts: number;
  timers: { at: number; seq: number; e: CtlEvent }[];
  seq: number;
  ran: string[];
  failed: { request: string; reason: string }[];
  notified: string[];
  violations: string[];
};
const simEdp = (): SimOut => ({ name: "eDP-1", make: "Samsung Display Corp.", model: "AMS881KB01-0", enabled: true, transform: "Normal", scale: 1.5, mode: 0, x: 0 });
const simDp = (name = "DP-1", model = "Odyssey G5", enabled = true): SimOut => ({ name, make: "Samsung Electric Company", model, enabled, transform: "Normal", scale: 1, mode: 0, x: 1280 });
const simJson = (sim: Sim): unknown => {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(sim.outs)) {
    const x = sim.outs[k]!;
    const base = k.startsWith("eDP") ? edp() : dp({ name: x.name, model: x.model });
    o[k] = Object.assign({}, base, {
      name: x.name,
      make: x.make,
      model: x.model,
      current_mode: x.enabled ? x.mode : null,
      logical: x.enabled ? { x: x.x, y: 0, width: k.startsWith("eDP") ? 1280 : 2560, height: 800, scale: x.scale, transform: x.transform } : null,
    });
  }
  return o;
};
const jsonTransform: Record<string, string> = { normal: "Normal", "90": "90", "180": "180", "270": "270" };
function simNew(outs: SimOut[], rules: Rules | null = null): Sim {
  const o: Record<string, SimOut> = {};
  for (const x of outs) o[x.name] = x;
  return { now: 0, ctl: ctlInit(), outs: o, ignoreOn: new Set(), refuseOn: new Set(), readFails: 0, rulesText: rules ? rulesText(rules) : null, saveFails: false, holdRules: false, persisted: "null", watcherAlive: false, watchStarts: 0, timers: [], seq: 0, ran: [], failed: [], notified: [], violations: [] };
}
const simDark = (sim: Sim): boolean => {
  const all = Object.keys(sim.outs).map((k) => sim.outs[k]!);
  const b = all.find((x) => x.name.startsWith("eDP"));
  if (b) return !b.enabled && !all.some((x) => x !== b && x.enabled);
  return all.length > 0 && !all.some((x) => x.enabled);
};
function simLater(sim: Sim, ms: number, e: CtlEvent): void {
  sim.timers.push({ at: sim.now + ms, seq: sim.seq++, e });
}
let simSteps = 0;
function simFeed(sim: Sim, e: CtlEvent): void {
  if (++simSteps > 2000000) throw new Error("simulation step cap hit: the reconciler loops");
  e.now = sim.now;
  const out = ctlStep(sim.ctl, e);
  sim.ctl = out.ctl;
  for (const fx of out.effects) simRun(sim, fx);
  // the provider's countdown: a tick a second while a change awaits keep/revert.
  if (sim.ctl.revert !== null && !sim.timers.some((t) => t.e.kind === "tick")) simLater(sim, 1000, { kind: "tick", now: 0 });
}
function simRun(sim: Sim, fx: CtlEffect): void {
  if (fx.kind === "read") {
    if (sim.readFails > 0) {
      sim.readFails -= 1;
      simLater(sim, 5, { kind: "read", now: 0, ok: false });
    } else simLater(sim, 5, { kind: "read", now: 0, ok: true, outputs: simJson(sim) });
  } else if (fx.kind === "run") {
    const st = fx.step;
    const o = sim.outs[st.output];
    sim.ran.push(`${st.output} ${st.action}${st.value ? " " + st.value : ""}`);
    let ok = true;
    if (!o) ok = false;
    else if (st.action === "off") {
      if (!Object.keys(sim.outs).some((k) => k !== st.output && sim.outs[k]!.enabled)) sim.violations.push(`off ${st.output} with nothing else on`);
      o.enabled = false;
    } else if (st.action === "on") {
      if (sim.refuseOn.has(st.output)) ok = false;
      else if (!sim.ignoreOn.has(st.output)) o.enabled = true;
    } else if (st.action === "transform") o.transform = jsonTransform[st.value!] ?? "Normal";
    else if (st.action === "scale") o.scale = Number(st.value);
    else if (st.action === "position") o.x = Number(st.value!.split(" ")[0]);
    simLater(sim, 5, { kind: "ran", now: 0, ok });
  } else if (fx.kind === "timer") simLater(sim, fx.ms, { kind: "timer", now: 0, name: fx.name });
  else if (fx.kind === "watch") {
    sim.watcherAlive = true;
    sim.watchStarts += 1;
  } else if (fx.kind === "writeRules") {
    if (sim.saveFails) simLater(sim, 5, { kind: "rulesSaved", now: 0, ok: false });
    else {
      sim.rulesText = fx.text;
      simLater(sim, 5, { kind: "rulesSaved", now: 0, ok: true });
    }
  } else if (fx.kind === "reloadRules") simLater(sim, 5, simRulesEvent(sim));
  else if (fx.kind === "persist") sim.persisted = JSON.stringify(fx.revert);
  else if (fx.kind === "failed") sim.failed.push({ request: fx.request, reason: fx.reason });
  else if (fx.kind === "notify") sim.notified.push(fx.text);
}
const simRulesEvent = (sim: Sim): CtlEvent => (sim.rulesText === null ? { kind: "rulesLoaded", now: 0, ok: false } : { kind: "rulesLoaded", now: 0, ok: true, text: sim.rulesText });
/** run timers in order until nothing is left or `until` ms have passed. */
function simSettle(sim: Sim, until = 200000): void {
  const end = sim.now + until;
  for (let n = 0; n < 5000 && sim.timers.length > 0; n++) {
    sim.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
    if (sim.timers[0]!.at > end) break;
    const t = sim.timers.shift()!;
    sim.now = t.at;
    simFeed(sim, t.e);
  }
  if (sim.now < end) sim.now = end;
}
function simStart(sim: Sim, persisted: unknown = null): void {
  simFeed(sim, { kind: "start", now: 0, persisted });
  if (!sim.holdRules) simLater(sim, 1, simRulesEvent(sim));
}
const simOp = (sim: Sim, op: string, input: unknown): string => {
  const a = adoptIn("displays", ctlReadback(sim.ctl), ++gen);
  const b = invokeIn(emptyBook, "displays", op, input, a, sim.now);
  if ("error" in b.start) return b.start.error;
  if (b.dispatch) simFeed(sim, { kind: "op", now: 0, request: b.dispatch.request, op, input: b.dispatch.input, target: b.dispatch.target });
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

test("reconcile S1: unplugging the only enabled external, another connected but off → the panel on", () => {
  const sim = simNew([simEdp(), simDp("DP-1"), simDp("DP-2", "Other", false)]);
  sim.outs["eDP-1"]!.enabled = false;
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.enabled, false, "an enabled external: nothing to do");
  unplug(sim, "DP-1");
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.enabled, true);
  assert.deepEqual(sim.violations, []);
  // the same after a restart in that state.
  const again = simNew([Object.assign(simEdp(), { enabled: false }), simDp("DP-2", "Other", false)]);
  simStart(again);
  simSettle(again);
  assert.equal(again.outs["eDP-1"]!.enabled, true);
});

test("reconcile S2: an external that never comes on keeps the panel on (swap, rule)", () => {
  const sim = simNew([simEdp(), simDp("DP-1", "Odyssey G5", false)], ruleG5());
  sim.ignoreOn.add("DP-1");
  simStart(sim);
  simSettle(sim);
  assert.equal(simOp(sim, "swap", null), "accepted");
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.enabled, true);
  assert.ok(sim.ran.indexOf("DP-1 on") >= 0);
  assert.ok(sim.ran.indexOf("eDP-1 off") < 0, "no off without a confirmed other output");
  assert.deepEqual(sim.failed.map((f) => f.reason), ["denied"]);
  // refused outright (non-zero exit): the request fails, the panel stays.
  const r = simNew([simEdp(), simDp("DP-1", "Odyssey G5", false)]);
  r.refuseOn.add("DP-1");
  simStart(r);
  simSettle(r);
  simOp(r, "swap", null);
  simSettle(r);
  assert.equal(r.outs["eDP-1"]!.enabled, true);
  assert.deepEqual(r.failed.map((f) => f.reason), ["driver"]);
  assert.deepEqual(r.violations, []);
});

test("reconcile: a rule and a user op are serialized, one step at a time", () => {
  const sim = simNew([simEdp()], ruleG5({ remember: true, transform: "90" }));
  simStart(sim);
  simSettle(sim);
  plug(sim, simDp());
  // a user op lands while the rule's job runs: it waits its turn.
  for (let n = 0; sim.ctl.job === null; n++) {
    if (n > 2000) throw new Error("the rule's job never started");
    simSettle(sim, 1);
  }
  assert.equal(sim.ctl.job.kind, "rule");
  assert.equal(simOp(sim, "setTransform", { output: "DP-1", transform: "180" }), "accepted");
  assert.equal(sim.ctl.queue.length, 1);
  simSettle(sim);
  assert.deepEqual(sim.ran.slice(0, 3), ["DP-1 transform 90", "eDP-1 off", "DP-1 transform 180"]);
  // nobody kept the 180: its prompt timed out and undid it, after it ran.
  assert.equal(sim.ran[3], "DP-1 transform normal");
  assert.deepEqual(sim.violations, []);
});

test("reconcile: a failed read retries with backoff and recovers the panel", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false }), simDp()]);
  simStart(sim);
  simSettle(sim);
  sim.readFails = 3;
  unplug(sim, "DP-1");
  simSettle(sim, 1000);
  assert.equal(sim.outs["eDP-1"]!.enabled, false, "still retrying");
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.enabled, true);
  // no niri at all: a few tries, then quiet (no idle polling).
  const none = simNew([simEdp()]);
  none.readFails = 1000;
  simStart(none);
  simSettle(none);
  assert.equal(none.timers.length, 0);
  assert.equal(none.ctl.error, "no niri");
});

test("reconcile: a dead udev watcher restarts with backoff and rereads", () => {
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.watchStarts, 1);
  simFeed(sim, { kind: "watcherExited", now: 0 });
  simSettle(sim, 1100);
  assert.equal(sim.watchStarts, 2);
  // dies again right away: each restart waits longer.
  simFeed(sim, { kind: "watcherExited", now: 0 });
  const d1 = sim.ctl.watcherDelay;
  simSettle(sim, d1 + 100);
  assert.equal(sim.watchStarts, 3);
  simFeed(sim, { kind: "watcherExited", now: 0 });
  assert.ok(sim.ctl.watcherDelay > d1, "backs off while it keeps dying");
  simSettle(sim);
  assert.equal(sim.watchStarts, 4);
  // one that stayed up a while starts over at the short delay.
  simFeed(sim, { kind: "watcherExited", now: 0 });
  assert.equal(sim.ctl.watcherDelay, 1000);
  simSettle(sim);
  // a screen going away is enough on its own.
  sim.outs["eDP-1"]!.enabled = false;
  delete sim.outs["DP-1"];
  simFeed(sim, { kind: "screens", now: 0 });
  simSettle(sim);
  assert.equal(sim.outs["eDP-1"]!.enabled, true);
});

test("reconcile S4: one rollback at a time; a restart undoes an unconfirmed change", () => {
  const sim = simNew([simEdp(), simDp()]);
  simStart(sim);
  simSettle(sim);
  assert.equal(simOp(sim, "setTransform", { output: "DP-1", transform: "90" }), "accepted");
  simSettle(sim, 1000);
  assert.ok(sim.ctl.revert !== null);
  assert.notEqual(sim.persisted, "null");
  // a second change while the first is unconfirmed: busy, the first's undo stays.
  assert.equal(simOp(sim, "setTransform", { output: "DP-1", transform: "180" }), "busy");
  assert.equal(simOp(sim, "setEnabled", { output: "builtin", on: false }), "busy");
  // a rule toggle doesn't open a prompt: allowed.
  assert.equal(simOp(sim, "setRule", { output: "DP-1", key: "remember", on: true }), "accepted");
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.transform, "Normal", "timed out → the original undone");
  assert.equal(sim.persisted, "null");
  // restart with a change still unconfirmed on disk.
  const pending = JSON.parse(JSON.stringify(revertFor("setEnabled", { output: "builtin", on: false }, st(at(fixture(edp(), dp()))), "displays-9", 0)));
  const after = simNew([Object.assign(simEdp(), { enabled: false }), simDp()]);
  simStart(after, pending);
  simSettle(after, 6);
  assert.equal(after.ctl.job?.kind, "undo", "first read in, the undo running");
  assert.equal(simOp(after, "setTransform", { output: "DP-1", transform: "90" }), "busy", "nothing new on top of a rollback");
  simSettle(after);
  assert.equal(after.outs["eDP-1"]!.enabled, true);
  assert.equal(after.persisted, "null");
  assert.equal(after.ctl.rollback, null);
  // keep confirms: no undo, the file cleared.
  const k = simNew([simEdp(), simDp()]);
  simStart(k);
  simSettle(k);
  simOp(k, "setEnabled", { output: "builtin", on: false });
  simSettle(k, 2000);
  simFeed(k, { kind: "keep", now: 0 });
  simSettle(k);
  assert.equal(k.outs["eDP-1"]!.enabled, false);
  assert.equal(k.persisted, "null");
});

test("reconcile S5: a panel that won't turn on backs off, then notifies once", () => {
  const sim = simNew([Object.assign(simEdp(), { enabled: false })]);
  sim.refuseOn.add("eDP-1");
  simStart(sim);
  simSettle(sim, 30000);
  const fast = sim.ran.filter((x) => x === "eDP-1 on").length;
  assert.equal(fast, panelFastTries);
  assert.equal(sim.notified.length, 1);
  simSettle(sim, 10 * 60000);
  const slow = sim.ran.filter((x) => x === "eDP-1 on").length - fast;
  assert.ok(slow >= 9 && slow <= 11, `about one a minute, got ${slow}`);
  assert.equal(sim.notified.length, 1);
  sim.refuseOn.clear();
  simSettle(sim, 2 * 60000);
  assert.equal(sim.outs["eDP-1"]!.enabled, true);
  assert.equal(sim.timers.length, 0, "no timer once safe");
});

test("reconcile S6: a monitor connected before the rules load gets its rule, not overwritten", () => {
  const rule = ruleG5({ remember: true, transform: "90", scale: 1.25 });
  const sim = simNew([simEdp(), simDp()], rule);
  sim.holdRules = true;
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.transform, "Normal", "waits for the rules");
  simLater(sim, 1, simRulesEvent(sim));
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.transform, "90");
  assert.equal(sim.outs["DP-1"]!.scale, 1.25);
  assert.equal(sim.outs["eDP-1"]!.enabled, false);
  assert.deepEqual(parseRules(JSON.parse(sim.rulesText!)), rule, "the file still says what it said");
});

test("reconcile S7: ConfigLoaded resets outputs → rules apply again", () => {
  const sim = simNew([simEdp(), simDp()], ruleG5({ remember: true, transform: "90" }));
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.transform, "90");
  // niri's reload: transient settings back to the config's.
  sim.outs["DP-1"]!.transform = "Normal";
  sim.outs["eDP-1"]!.enabled = true;
  simFeed(sim, { kind: "configLoaded", now: 0 });
  simSettle(sim);
  assert.equal(sim.outs["DP-1"]!.transform, "90");
  assert.equal(sim.outs["eDP-1"]!.enabled, false);
});

test("reconcile S8: a failed save fails the request and keeps the last good rules", () => {
  const good = ruleG5();
  const sim = simNew([simEdp(), simDp()], good);
  simStart(sim);
  simSettle(sim);
  sim.saveFails = true;
  assert.equal(simOp(sim, "setRule", { output: "DP-1", key: "remember", on: true }), "accepted");
  simSettle(sim);
  assert.deepEqual(sim.failed.map((f) => f.reason), ["driver"]);
  assert.deepEqual(sim.ctl.rules, good);
  // a broken file keeps the last good rules.
  sim.rulesText = "{ nope";
  simFeed(sim, simRulesEvent(sim));
  assert.deepEqual(sim.ctl.rules, good);
  // a save that lands settles on its readback.
  sim.saveFails = false;
  sim.rulesText = rulesText(good);
  const a = adoptIn("displays", ctlReadback(sim.ctl), ++gen);
  const b = invokeIn(emptyBook, "displays", "setRule", { output: "DP-1", key: "remember", on: true }, a, 0);
  simFeed(sim, { kind: "op", now: 0, request: b.dispatch!.request, op: "setRule", input: b.dispatch!.input, target: b.dispatch!.target });
  simSettle(sim);
  const book = observeIn(b.book, "displays", adoptIn("displays", ctlReadback(sim.ctl), ++gen));
  assert.equal((statusIn(book, "displays-1") as { phase: string }).phase, "applied");
});

test("reconcile property: random events and ops never end dark, never send an unsafe off", () => {
  let seed = 12345;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let run = 0; run < 300; run++) {
    const rules = rnd(2) === 0 ? ruleG5({ remember: rnd(2) === 0, transform: "90" }) : null;
    const sim = simNew([Object.assign(simEdp(), { enabled: rnd(3) !== 0 })].concat(rnd(2) ? [simDp("DP-1", "Odyssey G5", rnd(2) === 0)] : []), rules);
    if (rnd(4) === 0) sim.holdRules = true;
    simStart(sim, rnd(5) === 0 ? { undo: [{ output: "eDP-1", action: "on" }], request: "x", output: "eDP-1", label: "l", deadline: 0 } : null);
    for (let i = 0; i < 25; i++) {
      const k = rnd(16);
      if (k === 0) plug(sim, simDp("DP-1", "Odyssey G5", rnd(2) === 0));
      else if (k === 1) plug(sim, simDp("DP-2", "Other", rnd(2) === 0));
      else if (k === 2 && sim.outs["DP-1"]) unplug(sim, "DP-1");
      else if (k === 3 && sim.outs["DP-2"]) unplug(sim, "DP-2");
      else if (k === 4) simOp(sim, "swap", null);
      else if (k === 5) simOp(sim, "setEnabled", { output: ["builtin", "DP-1", "DP-2"][rnd(3)], on: rnd(2) === 0 });
      else if (k === 6) simOp(sim, "setTransform", { output: "main", transform: ["normal", "90", "180"][rnd(3)] });
      else if (k === 7) simFeed(sim, { kind: rnd(2) ? "keep" : "revert", now: 0 });
      else if (k === 8) sim.readFails = rnd(4);
      else if (k === 9) (rnd(2) ? sim.ignoreOn : sim.refuseOn).add(["eDP-1", "DP-1", "DP-2"][rnd(3)]!);
      else if (k === 10) {
        sim.ignoreOn.clear();
        sim.refuseOn.clear();
      } else if (k === 11) simFeed(sim, { kind: "watcherExited", now: 0 });
      else if (k === 12) simFeed(sim, { kind: "configLoaded", now: 0 });
      else if (k === 13 && sim.holdRules) {
        sim.holdRules = false;
        simLater(sim, 1, simRulesEvent(sim));
      } else if (k === 14) simOp(sim, "setRule", { output: "DP-1", key: "builtinOff", on: rnd(2) === 0 });
      simSettle(sim, rnd(3) === 0 ? 3 : rnd(2000));
    }
    // a panel niri refuses can stay dark; that's the notify path. let it work.
    sim.ignoreOn.clear();
    sim.refuseOn.clear();
    simSettle(sim, 10 * 60000);
    assert.deepEqual(sim.violations, [], `run ${run}`);
    assert.equal(simDark(sim), false, `run ${run}: dark at the end: ${JSON.stringify(sim.outs)} ran ${sim.ran.slice(-8).join(", ")}`);
  }
});

test("S12: displays.json `builtin` names the panel; the name guess is the fallback", () => {
  const virt = (name: string, on = true) => dp({ name, make: "vkms", model: name, logical: on ? { x: 0, y: 0, width: 1024, height: 768, scale: 1, transform: "Normal" } : null });
  const rules = { builtin: "Virtual-1", monitors: [] };
  const s = st(at(fixture(virt("Virtual-1"), virt("Virtual-2")), rules));
  assert.deepEqual(s.outputs.map((o) => [o.name, o.builtin]), [["Virtual-1", true], ["Virtual-2", false]]);
  // without the key: none of them is built-in; with eDP the guess still holds.
  assert.equal(st(at(fixture(virt("Virtual-1"), virt("Virtual-2")))).outputs.some((o) => o.builtin), false);
  assert.equal(st(at(fixture(edp(), dp()))).outputs[0]!.builtin, true);
  // an override wins over the guess; a bad name is ignored.
  assert.equal(st(at(fixture(edp(), dp()), { builtin: "DP-1", monitors: [] })).outputs.find((o) => o.builtin)!.name, "DP-1");
  assert.equal(parseRules({ builtin: "x; rm", monitors: [] }).builtin, undefined);
  // the key survives rule edits.
  const r = parseRules(rules);
  const ext = s.outputs[1]!;
  assert.equal(withRule(r, ext, "builtinOff", true).builtin, "Virtual-1");
  assert.match(rulesText(withRule(r, ext, "builtinOff", true)), /"builtin": "Virtual-1"/);
  // the failsafe uses it: Virtual-1 off, the only other one unplugged → Virtual-1 on.
  const sim = simNew([Object.assign(simDp("Virtual-1", "Virtual-1", false)), simDp("Virtual-2", "Virtual-2")], r);
  simStart(sim);
  simSettle(sim);
  assert.equal(sim.outs["Virtual-1"]!.enabled, false);
  unplug(sim, "Virtual-2");
  simSettle(sim);
  assert.equal(sim.outs["Virtual-1"]!.enabled, true);
});
