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
import { adoptIn, detailOf, displaysAuto, displaysFollow, displaysRevert, displaysTileShown, invokeIn, invokeJson, observeIn, readOut, statusIn } from "./registry.ts";
import { emptyBook, type Availability } from "./vertical.ts";
import {
  displaysSummary,
  gameWindows,
  hotplugSteps,
  modeArg,
  modeChoices,
  parseOutputs,
  parseRules,
  positionSteps,
  revertFor,
  revertMs,
  revertStep,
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

test("hotplug: a known monitor applies its rule; the last external leaving brings the panel back", () => {
  const none = st(at(fixture(edp())));
  const plugged = st(at(fixture(edp(), dp()), ruleG5({ remember: true, transform: "90", scale: 1.25, mode: "2560x1440@59951" })));
  assert.deepEqual(hotplugSteps(none, plugged, "normal"), [
    { output: "DP-1", action: "mode", value: "2560x1440@59.951" },
    { output: "DP-1", action: "scale", value: "1.25" },
    { output: "DP-1", action: "transform", value: "90" },
    { output: "eDP-1", action: "off" },
  ]);
  // already seen: nothing again (a later readback doesn't re-apply).
  assert.deepEqual(hotplugSteps(plugged, plugged, "normal"), []);
  // unknown monitor: nothing.
  assert.deepEqual(hotplugSteps(none, st(at(fixture(edp(), dp()))), "normal"), []);
  // remember off: only the panel rule.
  assert.deepEqual(hotplugSteps(none, st(at(fixture(edp(), dp()), ruleG5({ transform: "90" }))), "normal"), [{ output: "eDP-1", action: "off" }]);
  // unplug with the panel off: on, at its last transform.
  const gone = st(at(fixture(edp(off)), ruleG5()));
  assert.deepEqual(hotplugSteps(plugged, gone, "270"), [
    { output: "eDP-1", action: "on" },
    { output: "eDP-1", action: "transform", value: "270" },
  ]);
  // start (no previous) with nothing external and the panel off: failsafe on.
  assert.deepEqual(hotplugSteps(null, gone, "normal"), [{ output: "eDP-1", action: "on" }]);
  // start with the monitor already there: its rule applies too.
  assert.deepEqual(hotplugSteps(null, st(at(fixture(edp(), dp()), ruleG5())), "normal"), [{ output: "eDP-1", action: "off" }]);
  // through the registry.
  assert.deepEqual(displaysAuto(at(fixture(edp())), at(fixture(edp(), dp()), ruleG5()), "normal"), [{ output: "eDP-1", action: "off" }]);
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
  // a kept rotation updates a remembered snapshot; an unremembered one doesn't.
  const prev = at(fixture(edp(), dp()), ruleG5({ remember: true, transform: "normal", scale: 1, mode: "2560x1440@143998" }));
  const next = at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } })), ruleG5({ remember: true, transform: "normal", scale: 1, mode: "2560x1440@143998" }));
  assert.match(displaysFollow(prev, next), /"transform": "90"/);
  // a rule that already matches: nothing to write.
  assert.equal(displaysFollow(prev, prev), "");
  assert.equal(displaysFollow(at(fixture(edp(), dp()), ruleG5()), at(fixture(edp(), dp({ logical: { x: 1280, y: 0, width: 1440, height: 2560, scale: 1, transform: "90" } })), ruleG5())), "");
  // garbage rules are dropped, not trusted.
  assert.deepEqual(parseRules({ monitors: [{ make: "", model: "" }, { make: "A", model: "B", transform: "sideways", scale: 99, mode: "x" }] }).monitors, [{ make: "A", model: "B", builtinOff: false, remember: false }]);
});

test("revert prompt: transform/scale/mode and panel-off; keep, revert, timeout, failed", () => {
  const s = st(at(fixture(edp(), dp())));
  const r = revertFor("setTransform", { output: "DP-1", transform: "90" }, s, "displays-3", 1000)!;
  assert.deepEqual(r, { request: "displays-3", output: "DP-1", label: "orientation", undo: { op: "setTransform", input: { output: "DP-1", transform: "normal" } }, deadline: 1000 + revertMs });
  assert.equal(revertFor("setEnabled", { output: "DP-1", on: false }, s, "x", 0), null);
  assert.deepEqual(revertFor("setEnabled", { output: "builtin", on: false }, s, "x", 0)!.undo, { op: "setEnabled", input: { output: "eDP-1", on: true } });
  assert.deepEqual(revertFor("setMode", { output: "DP-1", mode: "1920x1080@60000" }, s, "x", 0)!.undo.input, { output: "DP-1", mode: "2560x1440@143998" });
  assert.equal(revertFor("setRule", { output: "DP-1", key: "remember", on: true }, s, "x", 0), null);
  assert.deepEqual(displaysRevert("swap", null, at(fixture(edp(), dp())), "x", 0)!.undo, { op: "setEnabled", input: { output: "eDP-1", on: true } });
  assert.equal(displaysRevert("swap", null, at(fixture(edp(off), dp())), "x", 0), null);
  assert.deepEqual(revertStep(r, { kind: "keep" }), { revert: null, undo: null });
  assert.deepEqual(revertStep(r, { kind: "revert" }), { revert: null, undo: r.undo });
  assert.deepEqual(revertStep(r, { kind: "tick", now: 1000 + revertMs - 1 }), { revert: r, undo: null });
  assert.deepEqual(revertStep(r, { kind: "tick", now: 1000 + revertMs }), { revert: null, undo: r.undo });
  assert.deepEqual(revertStep(r, { kind: "failed", request: "displays-3" }), { revert: null, undo: null });
  assert.deepEqual(revertStep(r, { kind: "failed", request: "other" }), { revert: r, undo: null });
  assert.deepEqual(revertStep(null, { kind: "revert" }), { revert: null, undo: null });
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
