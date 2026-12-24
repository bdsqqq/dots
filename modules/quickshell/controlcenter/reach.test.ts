/**
 * the tracked layout.json against the registry and the launcher: moving a
 * vertical's place never takes away a way to it.
 *
 *   node --experimental-strip-types --test modules/quickshell/controlcenter/reach.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detailTile, detailView, guestsOf, layoutPanel, shownVerticals, tileOfKey } from "./grid.ts";
import { parseLayoutText } from "./layout.ts";
import { commands } from "../launcher/commands.ts";
import { emptyBook } from "../verticals/vertical.ts";
import { adoptIn, invokeJson, readOut, signOf, verticalIds, verticals } from "../verticals/registry.ts";
import { micEar, micKnown } from "../verticals/mic.ts";

const read = parseLayoutText(readFileSync(new URL("layout.json", import.meta.url), "utf8"));
assert.ok(read.ok);
const slots = read.layout.slots;

test("touch: every built vertical has a tile, a place in the group, or a card that hosts it", () => {
  for (const width of [420, 360]) {
    const grid = layoutPanel({ width, top: 8, slots, built: verticalIds() });
    for (const id of verticalIds()) {
      const key = detailTile(grid, id, "");
      const tile = tileOfKey(grid, key);
      assert.ok(tile, `${id} has no tile`);
      const view = detailView(grid, key, id);
      // what a tap on that tile brings lists it: its card, a cell of the group, or a hosted part.
      assert.ok(view === id || guestsOf(grid, key, view).includes(id), `${id} isn't in ${key}'s card`);
      if (tile.id !== "") assert.ok(shownVerticals(grid, true, "").includes(id), `${id} isn't read while open`);
    }
    assert.deepEqual(shownVerticals(grid, false, ""), []);
  }
});

test("launcher: every vertical's commands are listed, wherever it's placed", () => {
  const listed = new Set(commands.map((c) => c.id));
  for (const id of verticalIds()) for (const c of verticals[id]!.commands ?? []) assert.ok(listed.has(c.id), `${id}: ${c.id}`);
  for (const id of ["mic-mute", "mic-input", "night-on", "night-off", "night-warmth", "output-device", "volume", "mute", "tailscale-on", "syncthing-pause"]) assert.ok(listed.has(id), id);
});

test("ipc: read and invoke answer for every vertical by its own id", () => {
  for (const id of verticalIds()) {
    assert.notDeepEqual(readOut(emptyBook, id, { status: "loading" }), { error: "unknown" }, id);
    for (const op of Object.keys(verticals[id]!.ops)) assert.ok("error" in invokeJson(emptyBook, id, op, "{", { status: "loading" }, 0).start, `${id} ${op}`);
  }
  assert.deepEqual(invokeJson(emptyBook, "mic", "setMuted", "true", { status: "loading" }, 0).start, { error: "unavailable" });
  assert.deepEqual(invokeJson(emptyBook, "night", "setEnabled", "true", { status: "loading" }, 0).start, { error: "unavailable" });
});

test("the sound tile's mark: only a microphone known to be muted", () => {
  const known = (muted: boolean | null, unread = false, unsure = false) =>
    adoptIn("mic", { backend: true, sources: [{ node: 5, name: "a", gen: 1, label: "Mic" }], current: 1, known: Object.assign({}, micKnown(micEar, null), { muted, unread, unsure }) }, 1);
  assert.equal(signOf("mic", known(true))?.symbol, "microphone.slash.fill");
  for (const other of [known(false), known(null), known(null, true), known(null, false, true), { status: "loading" } as const, undefined]) assert.equal(signOf("mic", other), null);
  assert.equal(signOf("night", { status: "ready", state: {}, generation: 1 }), null);
});
