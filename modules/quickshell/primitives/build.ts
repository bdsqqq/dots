/**
 * writes FrameLogic.js, the qml-loadable bundle of frame.ts, glass.ts, knob.ts, surfaces.ts, stack.ts, niri.ts, fluid.ts, material.ts, center.ts, edge.ts, osd.ts, navigation.ts and events.ts, the same way
 * ../launcher/build.ts bundles the launcher.
 *
 *   node --experimental-strip-types modules/quickshell/primitives/build.ts [--check]
 *
 * --check exits 1 if the committed FrameLogic.js is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { render } from "../launcher/build.ts";

const here = new URL(".", import.meta.url);
export const sources = ["frame.ts", "glass.ts", "knob.ts", "surfaces.ts", "stack.ts", "niri.ts", "fluid.ts", "material.ts", "center.ts", "edge.ts", "osd.ts", "navigation.ts", "events.ts"] as const;
const outputPath = new URL("FrameLogic.js", here);

export function readSource(name: string): string {
  return readFileSync(new URL(name, here), "utf8");
}

export function renderLogic(read: (name: string) => string = readSource): string {
  return render(read, sources);
}

function main(): void {
  const expected = renderLogic();
  if (process.argv.includes("--check")) {
    if (readFileSync(outputPath, "utf8") !== expected) {
      console.error("FrameLogic.js is stale: run build.ts");
      process.exitCode = 1;
    }
    return;
  }
  writeFileSync(outputPath, expected);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
