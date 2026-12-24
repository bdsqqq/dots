import { test } from "node:test";
import assert from "node:assert/strict";
import { lightInit, lightReadback, lightStep, type LightCtl, type LightEvent } from "./powerlight.ts";
import { adoptIn, detailOf, invokeIn, observeIn, statusIn } from "./registry.ts";
import { emptyBook } from "./vertical.ts";

/** feeds events, returns the commands started and requests failed. */
function play(events: readonly LightEvent[], from: LightCtl = lightInit): { ctl: LightCtl; runs: string[]; fails: string[] } {
  let ctl = from;
  const runs: string[] = [];
  const fails: string[] = [];
  for (const e of events) {
    const s = lightStep(ctl, e);
    ctl = s.ctl;
    if (s.run !== "") runs.push(s.run);
    if (s.fail !== "") fails.push(s.fail);
  }
  return { ctl, runs, fails };
}
const done = (out: string, code = 0): LightEvent => ({ kind: "exit", code, out: `${out}\n` });
const screen = (on: boolean | null): LightEvent => ({ kind: "screen", on });
const set = (policy: "follow" | "on" | "off", request: string): LightEvent => ({ kind: "set", policy, request });
const loaded = (policy?: unknown): LightEvent => ({ kind: "loaded", policy });

test("follows the screen by default: the state at start, off, relit", () => {
  const r = play([loaded(), done("on"), screen(true), done("on"), screen(false), done("off"), screen(true), done("on")]);
  assert.deepEqual(r.runs, ["get", "on", "off", "on"]);
  assert.equal(r.ctl.actual, "on");
  assert.deepEqual(play([screen(false), loaded()]).runs, ["off"]);
});

test("a screen niri says nothing about leaves the light alone; a reconnect applies again", () => {
  assert.deepEqual(play([loaded(), done("on"), screen(null)]).runs, ["get"]);
  assert.deepEqual(play([screen(true), loaded(), done("on"), screen(null), screen(false), done("off")]).runs, ["on", "off"]);
  assert.deepEqual(play([screen(true), loaded(), done("on"), screen(null), screen(true)]).runs, ["on", "on"]);
});

test("always on and always off ignore the screen", () => {
  for (const p of ["on", "off"] as const) assert.deepEqual(play([screen(true), loaded(p), done(p), screen(false), screen(true), screen(null)]).runs, [p]);
});

test("one command at a time, the latest wins", () => {
  const busy = play([screen(true), loaded(), screen(false), screen(true), screen(false)]);
  assert.deepEqual(busy.runs, ["on"]);
  assert.deepEqual(play([done("on"), done("off")], busy.ctl).runs, ["off"]);
  assert.deepEqual(play([screen(true), done("on")], busy.ctl).runs, []);
  // a get says nothing about a write asked for meanwhile.
  assert.deepEqual(play([loaded(), set("on", "a"), done("on"), done("on")]).runs, ["get", "on"]);
});

test("a failure leaves the light unknown, fails its request, and isn't retried", () => {
  for (const bad of [done("", 1), done("off"), done("ok"), done("on", 124)]) {
    const r = play([screen(true), loaded("off"), done("off"), set("on", "a"), bad]);
    assert.deepEqual([r.runs, r.fails, r.ctl.actual, r.ctl.failed], [["off", "on"], ["a"], "", true]);
    assert.deepEqual(play([set("on", "b"), done("on")], r.ctl).runs, ["on"]);
  }
  // the failed one was already replaced: only the last answers.
  assert.deepEqual(play([screen(true), loaded("off"), done("off"), set("on", "a"), set("off", "b"), done("", 1), done("off")]).fails, []);
});

test("opening the detail reads it, and puts back what something else changed, once", () => {
  const r = play([screen(true), loaded(), done("on"), { kind: "look" }, done("off"), done("", 1)]);
  assert.deepEqual(r.runs, ["on", "get", "on"]);
  assert.deepEqual(play([screen(true), loaded(), done("on"), { kind: "look" }, done("on")]).runs, ["on", "get"]);
});

const battery = (ctl: LightCtl, generation: number) => adoptIn("battery", { backend: true, percent: 50, status: "discharging", watts: 0, profile: "balanced", light: lightReadback(ctl) }, generation);
const rows = (ctl: LightCtl): string[] => detailOf(emptyBook, "battery", battery(ctl, 1), null, "").sections.filter((s) => s.title === "Power Button Light").flatMap((s) => s.rows.map((r) => (r.checked ? "*" : "") + r.label));

test("the detail: hidden until read, no choices without the command, problems said", () => {
  assert.deepEqual(rows(lightInit), []);
  assert.deepEqual(rows(play([screen(true), loaded(), done("on")]).ctl), ["*Follow Screen", "Always On", "Always Off"]);
  const gone = play([screen(true), loaded(), done("", 127), screen(false)]);
  assert.deepEqual(gone.runs, ["on"]);
  assert.deepEqual(rows(gone.ctl), ["Not available"]);
  assert.deepEqual(invokeIn(emptyBook, "battery", "setPowerLight", "on", battery(gone.ctl, 1), 0).start, { error: "unavailable" });
  assert.equal(rows(play([loaded(), done("on")]).ctl)[0], "Can't tell if the screen is on");
  assert.equal(rows(play([loaded("off"), done("", 1)]).ctl)[0], "Couldn't turn the light off");
});

test("a request applies once read back, and a newer one replaces it", () => {
  const start = play([screen(true), loaded(), done("on")]).ctl;
  assert.deepEqual(invokeIn(emptyBook, "battery", "setPowerLight", "dim", battery(start, 1), 0).start, { error: "invalid" });
  const a = invokeIn(emptyBook, "battery", "setPowerLight", "off", battery(start, 1), 0);
  const asked = play([set("off", "battery-1")], start).ctl;
  let book = observeIn(a.book, "battery", battery(asked, 2));
  assert.equal((statusIn(book, "battery-1") as { phase: string }).phase, "pending");
  assert.equal((statusIn(observeIn(book, "battery", battery(play([done("off")], asked).ctl, 3)), "battery-1") as { phase: string }).phase, "applied");
  book = invokeIn(book, "battery", "setPowerLight", "on", battery(asked, 2), 0).book;
  assert.equal((statusIn(book, "battery-1") as { reason: string }).reason, "replaced");
  const back = play([set("on", "battery-2"), done("off"), done("on")], asked);
  assert.equal((statusIn(observeIn(book, "battery", battery(back.ctl, 4)), "battery-2") as { phase: string }).phase, "applied");
});
