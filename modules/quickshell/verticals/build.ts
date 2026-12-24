/**
 * writes Logic.js, the qml-loadable bundle of the verticals, the same way
 * ../launcher/build.ts bundles the launcher.
 *
 *   node --experimental-strip-types modules/quickshell/verticals/build.ts [--check]
 *
 * --check exits 1 if the committed Logic.js is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { render } from "../launcher/build.ts";

const here = new URL(".", import.meta.url);
/** dependency order: a file may only use what an earlier file declares. */
export const sources = ["vertical.ts", "ids.ts", "watch.ts", "wifi.ts", "bluetooth.ts", "sound.ts", "sensors.ts", "ambient.ts", "display.ts", "powerlight.ts", "battery.ts", "displays.ts",
  "media.ts", "mic.ts", "dnd.ts", "rotate.ts", "night.ts", "awake.ts", "record.ts", "tailscale.ts", "syncthing.ts", "bar.ts",
  "registry.ts", "store.ts"] as const;
const outputPath = new URL("Logic.js", here);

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
      console.error("Logic.js is stale: run build.ts");
      process.exitCode = 1;
    }
    return;
  }
  writeFileSync(outputPath, expected);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
