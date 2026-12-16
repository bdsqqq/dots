/**
 * extracts every symbol in names.ts into a private-assets checkout, as the
 * annotated SVG Apple ships (see extract.swift). mac only. commit and push
 * private-assets afterwards; hosts get the files through the flake input.
 *
 *   node --experimental-strip-types modules/quickshell/symbols/update.ts <private-assets checkout>
 *
 * every written file must parse: a symbol parse.ts can't draw fails here,
 * not on the device.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { symbolNames } from "./names.ts";
import { parseSymbol } from "./parse.ts";

function main(): void {
  const checkout = process.argv[2];
  if (!checkout || !existsSync(join(checkout, ".git"))) {
    throw new Error("pass a private-assets checkout: update.ts <path>");
  }
  const outDir = join(checkout, "sf-symbols");
  const run = spawnSync("swift", [new URL("extract.swift", import.meta.url).pathname, outDir, ...symbolNames], {
    encoding: "utf8",
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (run.status !== 0) throw new Error("extract.swift failed");
  for (const name of symbolNames) parseSymbol(readFileSync(join(outDir, `${name}.svg`), "utf8"));
  console.log(`extracted ${symbolNames.length} symbols into ${outDir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
