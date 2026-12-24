/**
 * the plug points a new vertical uses: stubs stay out of the registry and the
 * launcher, and one definition gives a tile everything it draws and sends.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/slot.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { commandsOf, verticalCommands } from "./commands.ts";
import { results } from "../launcher/results.ts";
import { allVerticals, builtOnly, choicesIn, choicesOf, detailOf, invokeIn, readOut, slotModel, slotOf, slotRangeCall, verticalIds, verticalOf } from "./registry.ts";
import { adoptWith, begin, emptyBook, observe, pendingOf, stub, type AnyVertical, type Call, type Vertical } from "./vertical.ts";
import { sound } from "./sound.ts";
import { verticalIds as layoutIds } from "../controlcenter/layout.ts";

type Lamp = { on: boolean; level: number };
type LampOps = { setOn: boolean; setLevel: number; blink: null };
const set = (input: boolean): Call<LampOps> => ({ op: "setOn", input });
const level = (p: number): Call<LampOps> => ({ op: "setLevel", input: Math.round(p) });
const lamp = {
  id: "lamp",
  title: "Lamp",
  keywords: [],
  supports: ["disc", "pill", "card"],
  symbol: "moon",
  ops: {
    setOn: { parse: (raw) => (typeof raw === "boolean" ? raw : undefined), settle: (next, s) => (s.on === next ? "applied" : "pending"), timeoutMs: 1000 },
    setLevel: { parse: (raw) => (typeof raw === "number" ? raw : undefined), settle: (p, s) => (s.level === p ? "applied" : "pending"), timeoutMs: 1000 },
    blink: { parse: (raw) => (raw === null ? null : undefined), settle: () => "applied", timeoutMs: 1000 },
  },
  adopt: (raw) => (raw === undefined ? undefined : raw === null ? { unavailable: "no lamp" } : { state: raw as Lamp }),
  publish: (s) => s,
  face: (s) => ({ symbol: s.on ? "sun.max.fill" : "moon", summary: s.on ? `${s.level}%` : "off", title: s.on ? "Desk" : "Lamp" }),
  toggle: (s) => ({ on: s.on, change: set }),
  range: (s) => ({ percent: s.level, min: 20, max: 100, change: level }),
  actions: (s) => [
    { key: "blink", label: "Blink", symbol: "bolt.fill", disabled: !s.on, action: { op: "blink", input: null } },
    ...["a", "b", "c"].map((key) => ({ key, label: key, symbol: "xmark" as const, action: set(true) })),
  ],
  sections: (s) => [{ title: "Lamp", rows: [{ key: "power", kind: "toggle", label: "Lamp", checked: s.on, action: set(!s.on) }] }],
  commands: [{ id: "lamp-on", kind: "run", title: "lamp on", icon: "moon", tags: ["shell"], steps: [["qs", "ipc", "call", "controls", "invoke", "lamp", "setOn", "true"]] }],
} satisfies Vertical<Lamp, LampOps>;
const ready = (s: Lamp, generation = 1) => adoptWith(lamp, s, generation);

test("a stub is in no public map: not listed, read, invoked or drawn", () => {
  const out = allVerticals.filter((v) => v.built === false);
  for (const v of out) {
    assert.ok(!verticalIds().includes(v.id), v.id);
    assert.equal(verticalOf(v.id), undefined);
    assert.equal(slotOf(emptyBook, v.id, undefined), null);
    assert.deepEqual(readOut(emptyBook, v.id, { status: "loading" }), { error: "unknown" });
    assert.deepEqual(invokeIn(emptyBook, v.id, "setEnabled", true, { status: "loading" }, 0).start, { error: "invalid" });
  }
  assert.deepEqual(Object.keys(builtOnly([stub("nope", "Nope", "moon"), lamp])), ["lamp"]);
});

test("every definition has a place in layout.ts and a provider in Registry.qml", () => {
  const qml = readFileSync(new URL("Registry.qml", import.meta.url), "utf8");
  for (const v of allVerticals) {
    assert.ok((layoutIds as readonly string[]).includes(v.id), v.id);
    assert.match(qml, new RegExp(`^        ${v.id}: `, "m"));
  }
});

test("a provider made in a LazyLoader gets the registry, not its own null property", () => {
  const qml = readFileSync(new URL("Registry.qml", import.meta.url), "utf8");
  const lazy = qml.split("\n").filter((l) => l.includes("LazyLoader {") && l.includes("registry:"));
  assert.equal(lazy.length, 9);
  for (const l of lazy) assert.match(l, /Provider \{ registry: shared \}/);
});

test("a vertical supplies its own launcher choices, live", () => {
  const picks: AnyVertical = Object.assign({}, lamp, {
    choices: (s: Lamp) => [20, 60].map((n) => ({ id: String(n), title: `${n}%`, current: s.level === n })),
    commands: [{ id: "lamp-level", kind: "choose", title: "lamp level", icon: "moon", tags: ["shell"], source: { provider: "vertical:lamp" }, steps: [["qs", "ipc", "call", "controls", "invoke", "lamp", "setLevel", "{id}"]] }],
  });
  const list = choicesIn(picks, ready({ on: true, level: 60 }));
  const rows = results({ query: "", scope: { kind: "command", commandId: "lamp-level" }, apps: [], commands: commandsOf([picks]), providers: { "vertical:lamp": list } });
  assert.deepEqual(rows.map((r) => [r.title, r.subtitle]), [["20%", ""], ["60%", "current"]]);
  assert.deepEqual(rows[0]!.action, { kind: "exec", commandId: "lamp-level", steps: [["qs", "ipc", "call", "controls", "invoke", "lamp", "setLevel", "20"]] });
  assert.deepEqual(choicesIn(picks, { status: "loading" }), []);
  assert.deepEqual(choicesOf("mic", { status: "loading" }), []);
  // a command naming a vertical's choices needs that vertical to have some.
  for (const c of verticalCommands)
    if (c.kind === "choose" && "provider" in c.source && c.source.provider.startsWith("vertical:")) assert.ok(verticalOf(c.source.provider.split(":")[1])?.choices, c.id);
});

test("commands reach the launcher only from a built vertical", () => {
  const hidden: AnyVertical = Object.assign({}, lamp, { built: false });
  assert.deepEqual(commandsOf([lamp]).map((c) => c.id), ["lamp-on"]);
  assert.deepEqual(commandsOf([hidden, stub("nope", "Nope", "moon")]), []);
  assert.deepEqual(verticalCommands, commandsOf(allVerticals));
});

test("slotModel: face, toggle, range and at most three actions, as plain data", () => {
  const m = slotModel(lamp, ready({ on: true, level: 60 }), undefined);
  assert.deepEqual([m.title, m.summary, m.symbol, m.ready], ["Desk", "60%", "sun.max.fill", true]);
  assert.deepEqual(m.toggle, { on: true, busy: false, asks: false, target: m.toggle!.target, action: { op: "setOn", input: false } });
  assert.deepEqual([m.range?.percent, m.range?.min, m.range?.max], [60, 20, 100]);
  assert.deepEqual(m.actions.map((a) => a.key), ["blink", "a", "b"]);
  assert.deepEqual(m.actions[0], { key: "blink", label: "Blink", symbol: "bolt.fill", enabled: true, busy: false, action: { op: "blink", input: null } });
  assert.equal(slotModel(lamp, ready({ on: false, level: 60 }), undefined).actions[0]!.enabled, false);
});

test("slotModel: without state, the resting glyph and the reason; nothing to tap but the detail", () => {
  const loading = slotModel(lamp, undefined, undefined);
  assert.deepEqual([loading.symbol, loading.summary, loading.toggle, loading.range, loading.actions], ["moon", "…", null, null, []]);
  assert.equal(slotModel(lamp, adoptWith(lamp, null, 1), undefined).summary, "no lamp");
});

test("a tile's tap is a checked request: busy until a readback shows it", () => {
  const off = ready({ on: false, level: 60 });
  const tap = slotModel(lamp, off, undefined).toggle!.action;
  const begun = begin(emptyBook, lamp, tap.op, tap.input, off, 0);
  assert.ok("accepted" in begun.start);
  const waiting = slotModel(lamp, off, pendingOf(begun.book, "lamp")).toggle!;
  assert.deepEqual([waiting.on, waiting.busy], [false, true]);
  const now = ready({ on: true, level: 60 }, 2);
  const settled = slotModel(lamp, now, pendingOf(observe(begun.book, lamp, now), "lamp")).toggle!;
  assert.deepEqual([settled.on, settled.busy], [true, false]);
});

test("slotRangeCall: the vertical's own bounds; nothing without a range or state", () => {
  const display = { status: "ready", state: { percent: 50 }, generation: 1 } as const;
  assert.deepEqual(slotRangeCall("display", display, 0), { op: "setBrightness", input: 3 });
  assert.deepEqual(slotRangeCall("display", display, 2), { op: "setBrightness", input: 100 });
  assert.equal(slotRangeCall("display", { status: "loading" }, 0.5), null);
  assert.equal(slotRangeCall("bluetooth", { status: "ready", state: { enabled: true, scanning: false, devices: [] }, generation: 1 }, 0.5), null);
});

test("a toggle that asks first opens the detail, whose row does the asking", () => {
  const confirm = { title: "Turn off Lamp?", detail: "it gets dark", action: "Turn off" };
  const asks: AnyVertical = Object.assign({}, lamp, { toggle: (s: Lamp) => (s.on ? { on: true, change: set, confirm } : { on: false, change: set }) });
  assert.equal(slotModel(asks, ready({ on: true, level: 60 }), undefined).toggle!.asks, true);
  assert.equal(slotModel(asks, ready({ on: false, level: 60 }), undefined).toggle!.asks, false);
});

test("wi-fi keeps its header switch in the detail card", () => {
  const s = { enabled: false, hardware: true, current: null, scanning: false, networks: [] };
  const d = detailOf(emptyBook, "wifi", { status: "ready", state: s, generation: 1 }, null, "");
  assert.deepEqual(d.toggle, { on: false, busy: false, target: d.toggle!.target, action: { op: "setEnabled", input: true } });
});

test("no definition uses syntax Qt 6.12's QML engine rejects: one would take the whole shell down", () => {
  for (const file of ["Logic.js", "../launcher/LauncherLogic.js", "../controlcenter/GridLogic.js"]) {
    const js = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of [".flat(", ".flatMap(", ".findLast(", ".at("]) assert.ok(!js.includes(m), `${file} uses ${m}`);
    assert.doesNotMatch(js, /catch\s*\{/, `${file}: a bare catch`);
    assert.deepEqual(objectSpreads(js), [], `${file}: object spread, use Object.assign`);
  }
  assert.deepEqual(objectSpreads("f({ a: 1, ...b }); g([...a, ...b]); h(...c); ({ ...d })").length, 2);
});

/** every `...` whose innermost open bracket is a brace. strings are blanked first. */
function objectSpreads(source: string): string[] {
  const js = source.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  const open: string[] = [];
  const found: string[] = [];
  for (let i = 0; i < js.length; i++) {
    const c = js[i]!;
    if (c === "{" || c === "[" || c === "(") open.push(c);
    else if (c === "}" || c === "]" || c === ")") open.pop();
    else if (c === "." && js.startsWith("...", i)) {
      if (open[open.length - 1] === "{") found.push(js.slice(i, i + 40));
      i += 2;
    }
  }
  return found;
}

test("a range's target names what it changes, not the value: a drag survives a readback, not another sink", () => {
  const at = (current: string, volume: number) =>
    slotModel(sound as unknown as AnyVertical, { status: "ready", generation: 1, state: { bound: true, current, sinks: [], volume, muted: false } } as never, undefined).range!.target;
  assert.equal(at("a#1", 20), at("a#1", 60));
  assert.notEqual(at("a#1", 20), at("b#2", 20));
});
