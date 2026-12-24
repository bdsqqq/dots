/**
 * layout.ts: layout.json's checks, errors and fallback.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/layout.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fallbackLayout, keepExpansion, parseLayout, parseLayoutText, readLayout, type Layout } from "./layout.ts";

const tracked = readFileSync(new URL("layout.json", import.meta.url), "utf8");
const errorsOf = (raw: unknown): readonly string[] => {
  const r = parseLayout(raw);
  assert.equal(r.ok, false, "expected rejection");
  return r.ok ? [] : r.errors;
};
const one = (slot: object): unknown => ({ slots: [slot] });

test("the tracked layout.json is the handheld default", () => {
  const r = parseLayoutText(tracked);
  assert.ok(r.ok, r.ok ? "" : r.errors.join("\n"));
  assert.deepEqual(
    r.layout.slots.map((s) => [s.key, s.size]),
    [["links", "2x2"], ["tailnet", "2x1"], ["sync", "2x1"], ["screen", "4x1"], ["volume", "4x1"],
      ["playing", "4x1"], ["power", "2x1"], ["rotate", "1x1"], ["awake", "1x1"], ["focus", "2x1"], ["record", "2x1"]],
  );
  const links = r.layout.slots[0]!;
  assert.ok(links.size === "2x2");
  assert.deepEqual(links.ids, ["wifi", "bluetooth", "network"]);
  assert.deepEqual(r.layout.slots.flatMap((s) => (s.size !== "2x2" && s.with ? [[s.id, ...s.with]] : [])), [["display", "night"], ["sound", "mic"]]);
});

test("a card hosts known verticals, each once, never its own; a group hosts none", () => {
  const host = (guests: unknown) => one({ key: "v", size: "4x1", id: "sound", with: guests });
  assert.ok(parseLayout(host(["mic", "night"])).ok);
  assert.deepEqual(errorsOf(host([])), ["slots[0].with: expected a nonempty list of vertical ids, got []"]);
  assert.deepEqual(errorsOf(host("mic")), [`slots[0].with: expected a nonempty list of vertical ids, got "mic"`]);
  assert.match(errorsOf(host(["mik"]))[0]!, /^slots\[0\]\.with\[0\]: unknown "mik" \(known: /);
  assert.deepEqual(errorsOf(host(["sound"])), [`slots[0].with[0]: "sound" is the slot's own`]);
  assert.deepEqual(errorsOf(host(["mic", "mic"])), [`slots[0].with[1]: repeats "mic"`]);
  assert.deepEqual(errorsOf(one({ key: "g", size: "2x2", group: "x", ids: ["wifi", "bluetooth"], with: ["mic"] })), [`slots[0].with: unknown field; only a slot with one "id" hosts others`]);
});

test("repeating a vertical across slots is allowed; repeating a key isn't", () => {
  assert.ok(parseLayout({ slots: [{ key: "a", size: "1x1", id: "wifi" }, { key: "b", size: "4x1", id: "wifi" }] }).ok);
  assert.deepEqual(errorsOf({ slots: [{ key: "a", size: "1x1", id: "wifi" }, { key: "a", size: "2x1", id: "sound" }] }), [
    `slots[1].key: repeats "a" from slots[0]; keys name one placement each`,
  ]);
});

test("a group's members are distinct and number 2–7", () => {
  const group = (ids: unknown) => one({ key: "g", size: "2x2", group: "x", ids });
  assert.deepEqual(errorsOf(group(["wifi", "bluetooth", "wifi"])), [`slots[0].ids[2]: repeats "wifi" from ids[0]; group members are distinct`]);
  assert.deepEqual(errorsOf(group(["wifi"])), ["slots[0].ids: 1 ids; a group takes 2–7"]);
  assert.match(errorsOf(group(["wifi", "a", "b", "c", "d", "e", "f", "g"]))[0]!, /8 ids; a group takes 2–7/);
  assert.ok(parseLayout(group(["wifi", "bluetooth"])).ok);
});

test("the links group must hold the radios its tile switches", () => {
  const links = (...ids: string[]) => one({ key: "links", size: "2x2", group: "x", ids });
  assert.deepEqual(errorsOf(links("sound", "battery")), [
    `slots[0].ids: "links" draws the wifi radio; add "wifi"`,
    `slots[0].ids: "links" draws the bluetooth radio; add "bluetooth"`,
  ]);
  assert.ok(parseLayout(links("tailscale", "bluetooth", "wifi")).ok);
});

test("unknown ids name the offending value and the path", () => {
  assert.deepEqual(errorsOf({ slots: [{ key: "a", size: "1x1", id: "wifi" }, { key: "b", size: "1x1", id: "bluetooth" }, { key: "c", size: "1x1", id: "wfi" }] }), [
    `slots[2].id: unknown "wfi" (known: network, bluetooth, wifi, tailscale, syncthing, sound, battery, display, displays, media, mic, dnd, rotate, night, awake, record)`,
  ]);
});

test("bad sizes, mixed shapes and unknown fields are rejected", () => {
  assert.deepEqual(errorsOf(one({ key: "a", size: "3x1", id: "wifi" })), [`slots[0].size: "3x1" isn't one of 1x1, 2x1, 2x2, 4x1`]);
  assert.deepEqual(errorsOf(one({ key: "a", size: "2x2", id: "wifi" })), [
    `slots[0].id: unknown field; a 2x2 takes "group" and "ids"`,
    `slots[0].group: expected a nonempty label, got undefined`,
    `slots[0].ids: expected 2–7 vertical ids, got undefined`,
  ]);
  assert.deepEqual(errorsOf(one({ key: "a", size: "1x1", id: "wifi", ids: ["x"] })), [`slots[0].ids: unknown field; only a 2x2 takes "ids", 1x1 takes one "id"`]);
  assert.deepEqual(errorsOf(one({ key: "a", size: "1x1", id: "wifi", command: "rm -rf" })), ["slots[0].command: unknown field"]);
  assert.deepEqual(errorsOf({ slots: [], theme: "x" }), [`theme: unknown field; a layout has only "slots"`, "slots: expected a nonempty list, got []"]);
  assert.deepEqual(errorsOf(one({ size: "1x1", id: "wifi" })), ["slots[0].key: expected a nonempty string, got undefined"]);
});

test("invalid edits keep the last good layout, or start with a Wi-Fi disc", () => {
  const good = parseLayoutText(tracked);
  assert.ok(good.ok);
  const half = tracked.slice(0, tracked.length / 2);
  const kept = readLayout(half, good.layout);
  assert.equal(kept.source, "last-good");
  assert.equal(kept.layout, good.layout);
  assert.match(kept.error, /^layout: invalid JSON/);

  const cold = readLayout("", null);
  assert.equal(cold.source, "fallback");
  assert.deepEqual(cold.layout, fallbackLayout);
  assert.deepEqual(fallbackLayout.slots, [{ key: "wifi", size: "1x1", id: "wifi" }]);
  assert.equal(cold.error, "layout: file is empty");

  const fresh = readLayout(tracked, fallbackLayout);
  assert.equal(fresh.source, "file");
  assert.equal(fresh.error, "");
});

test("expansion survives a reload only for an unchanged key and target", () => {
  const a: Layout = { slots: [{ key: "nearby", size: "4x1", id: "wifi" }, { key: "s", size: "2x1", id: "sound" }] };
  assert.equal(keepExpansion(a, a, "nearby"), "nearby");
  assert.equal(keepExpansion(a, { slots: [{ key: "nearby", size: "4x1", id: "bluetooth" }] }, "nearby"), null);
  assert.equal(keepExpansion(a, { slots: [{ key: "elsewhere", size: "4x1", id: "wifi" }] }, "nearby"), null);
  // a resize keeps the target: same vertical, different family.
  assert.equal(keepExpansion(a, { slots: [{ key: "nearby", size: "1x1", id: "wifi" }] }, "nearby"), "nearby");
  assert.equal(keepExpansion(a, a, null), null);
});

test("a bad size still reports unknown fields and ids", () => {
  const r = parseLayout({ version: 1, slots: [{ key: "a", size: "3x1", id: "wfi", foo: 1 }] });
  assert.ok(!r.ok);
  const text = r.errors.join("\n");
  assert.match(text, /size/);
  assert.match(text, /foo: unknown field/);
  assert.match(text, /"wfi"/);
});

test("the bundle avoids array methods Qt 6.12's QML engine lacks", async () => {
  const { readFile } = await import("node:fs/promises");
  const js = await readFile(new URL("./GridLogic.js", import.meta.url), "utf8");
  for (const m of [".flat(", ".flatMap(", ".findLast(", ".at("]) assert.ok(!js.includes(m), `GridLogic.js uses ${m}`);
});
