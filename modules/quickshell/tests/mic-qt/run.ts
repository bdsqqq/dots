/**
 * runs tst_mic.qml against the real MicProvider.qml and Logic.js offscreen:
 * what is written to pipewire, what a reading may claim and when the provider
 * publishes. the stubs model quickshell's cache of a node beside pipewire's
 * own state (stubs/Quickshell/Services/Pipewire/PwNode.qml).
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";
const dir = mkdtempSync(join(tmpdir(), "mic-qt-"));
try {
  mkdirSync(join(dir, "verticals"));
  for (const file of ["MicProvider.qml", "Logic.js"]) copyFileSync(join(shell, "verticals", file), join(dir, "verticals", file));
  cpSync(join(here, "stubs"), join(dir, "stubs"), { recursive: true });
  copyFileSync(join(here, "tst_mic.qml"), join(dir, "tst_mic.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_mic.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
