/**
 * glass.ts niriLens against the shader's own names, and niri's copies of the
 * shared shader sources.
 *
 *   node --experimental-strip-types --test modules/quickshell/primitives/niriglass.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { addedFile, differing, shared } from "./build-shaders.ts";
import { niriLens, packShapes, resolveTint } from "./glass.ts";

const patch = readFileSync(new URL("../../niri/niri-shell-glass.patch", import.meta.url), "utf8");
const spec = {
  stainedVeil: 0.94, clearVeil: 0.38, clearLift: 0.03, insetLift: 0.1,
  bevelMax: 14, bevelShare: 0.16, bevelDepth: 3, refraction: 2, ior: 1.5,
  rimLit: 0.4, rimBottom: 0.42, rimQuiet: 0.11, rimDamp: 0.88,
  edgeLight: 0.74, edgeFrom: 0.68, edgeFull: 0.97, edgeGlow: 0.16,
  fresnel: 0.35, contact: 1.2, glare: 0.25, glareRadius: 3.5,
  shadow: 0.18, shadowRadius: 15, shadowOffsetY: 4,
};
const shape = { x: 0, y: 0, width: 100, height: 40, metrics: { topLeft: 1, topRight: 2, bottomRight: 3, bottomLeft: 4, padding: 0, border: 0 } };

test("every value is where niri's shader reads it", () => {
  const packed = packShapes([shape, { ...shape, x: 110 }], 18);
  const tint = resolveTint({ attached: { top: 50 }, startVeil: 0.9, endVeil: 0.3 }, [18, 18, 210, 40], spec);
  const values = niriLens({
    width: 246, height: 76, packed, merge: 24, progress: 0.7, tint,
    pour: [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 1]], spec, light: [-0.6, -0.8],
  });
  assert.equal(values.length, 28 * 4);
  const shader = addedFile(patch, "src/render_helpers/shaders/shell_glass.frag")!;
  const at = (name: string): number | number[] => {
    const found = new RegExp(`#define ${name} lens\\[(\\d+)\\](?:\\.(\\w+))?\\n`).exec(shader);
    assert.ok(found, name);
    const vector = values.slice(Number(found[1]) * 4, Number(found[1]) * 4 + 4);
    const parts = [...(found[2] ?? "xyzw")].map((c) => vector["xyzw".indexOf(c)]!);
    return parts.length === 1 ? parts[0]! : parts;
  };
  const expected: Record<string, number | readonly number[]> = {
    size: [246, 76], count: 2, merge: 24, progress: 0.7,
    rect0: [18, 18, 100, 40], rect1: [128, 18, 100, 40], radii0: [1, 2, 3, 4], radii4: packed.radii[4]!,
    pourDrop: [1, 2, 3, 4], pourNeck: [5, 6, 7, 8], pourFrom: [9, 10, 1],
    tintRamp: tint.ramp, tintVeil: tint.veil, tintEdges: tint.edges, tintContact: tint.contact, tintBridge: tint.bridge,
    bevel: [14, 0.16, 3, 2], refraction: 2, rim: [0.4, 0.42, 0.11, 0.88], edgeLight: [0.74, 0.68, 0.97, 0.16],
    ior: 1.5, fresnel: 0.35, contact: 1.2, glare: 0.25, glareRadius: 3.5, shadow: 0.18, shadowRadius: 15,
    light: [-0.6, -0.8], shadowOffset: [0, 4],
  };
  for (const [name, value] of Object.entries(expected)) assert.deepEqual(at(name), value, name);
});

test("niri draws from the same sources", () => {
  assert.deepEqual(differing(patch), []);
  for (const name of shared) {
    const changed = patch.replace(`+++ b/src/render_helpers/shaders/${name}\n`, "$&").split("\n");
    const start = changed.indexOf(`+++ b/src/render_helpers/shaders/${name}`);
    changed[start + 12] += " ";
    assert.deepEqual(differing(changed.join("\n")), [name], "one space more is found");
  }
});

test("both sides have the same protocol", () => {
  const ours = readFileSync(new URL("../quickshell-shell-glass.patch", import.meta.url), "utf8");
  const niri = addedFile(patch, "resources/niri-shell-glass-v1.xml");
  assert.ok(niri);
  assert.equal(addedFile(ours, "src/wayland/shell_glass/niri-shell-glass-v1.xml"), niri);
});
