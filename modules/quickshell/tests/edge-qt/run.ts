/**
 * runs tst_edge.qml against the real EdgeStrips.qml, NotificationCenter.qml
 * and NiriState.qml offscreen, with stubs for Quickshell's types (stubs/), the capture and the
 * parts of the center no touch reaches (shell/).
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";
const dir = mkdtempSync(join(tmpdir(), "edge-qt-"));
try {
  for (const part of ["design", "primitives"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  cpSync(join(here, "stubs"), join(dir, "stubs"), { recursive: true });
  for (const file of ["EdgeStrips.qml", "NotificationCenter.qml", "NiriState.qml"]) {
    // an attached property can't be stubbed in qml.
    writeFileSync(join(dir, file), readFileSync(join(shell, file), "utf8").replace(/\bWlrLayershell\.(\w+):/g, "wlr_$1:"));
  }
  copyFileSync(join(here, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  copyFileSync(join(here, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  copyFileSync(join(here, "shell/NotificationItem.qml"), join(dir, "NotificationItem.qml"));
  cpSync(join(here, "shell/Symbol.qml"), join(dir, "symbols/Symbol.qml"));
  copyFileSync(join(here, "tst_edge.qml"), join(dir, "tst_edge.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_edge.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
