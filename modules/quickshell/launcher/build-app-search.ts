/**
 * writes AppSearch.js, the qml-loadable copy of app-search.ts.
 *
 * qml only imports plain `.pragma library` scripts: no `export`, no types. so
 * types are stripped by node itself (stripTypeScriptTypes, no extra tooling)
 * and the `export` keywords dropped. app-search.ts must stay erasable syntax
 * with top-level `export function` / `export const` / `export type` only.
 *
 *   node --experimental-strip-types modules/quickshell/launcher/build-app-search.ts [--check]
 *
 * --check exits 1 if the committed AppSearch.js is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const here = new URL(".", import.meta.url);
const sourcePath = new URL("app-search.ts", here);
const outputPath = new URL("AppSearch.js", here);

export function render(source: string): string {
  const stripped = stripTypeScriptTypes(source, { mode: "strip" })
    // type-only declarations strip to blank lines; exports become plain declarations.
    .replace(/^export (function|const) /gm, "$1 ");
  if (/^\s*(export|import)\b/m.test(stripped)) {
    throw new Error("app-search.ts uses an export/import form qml can't load");
  }
  // stripping keeps column positions, so types leave trailing blanks and
  // type-only declarations leave whitespace-only lines; tidy both.
  const body = stripped
    .split("\n")
    .map((line) => line.trimEnd().replace(/(\S) {2,}/g, "$1 ").replace(/ ([,)])/g, "$1").replace(/^(function \w+) \(/, "$1("))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `.pragma library\n\n// GENERATED from app-search.ts by build-app-search.ts. edit the .ts, then rerun.\n\n${body}\n`;
}

function main(): void {
  const expected = render(readFileSync(sourcePath, "utf8"));
  if (process.argv.includes("--check")) {
    const actual = readFileSync(outputPath, "utf8");
    if (actual !== expected) {
      console.error("AppSearch.js is stale: run build-app-search.ts");
      process.exitCode = 1;
    }
    return;
  }
  writeFileSync(outputPath, expected);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
