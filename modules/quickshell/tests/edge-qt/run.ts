/**
 * runs tst_*.qml against the real EdgeStrips.qml, NotificationCenter.qml,
 * ControlCenter.qml, Bar.qml and NiriState.qml offscreen, with stubs for
 * Quickshell's types (stubs/), the capture, what reads the machine and the
 * parts no touch reaches (shell/).
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir] [tst_….qml]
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
  for (const part of ["design", "primitives", "controls", "controlcenter"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  cpSync(join(here, "stubs"), join(dir, "stubs"), { recursive: true });
  for (const file of ["EdgeStrips.qml", "NotificationCenter.qml", "ControlCenter.qml", "Bar.qml", "NiriState.qml"]) {
    // an attached property can't be stubbed in qml.
    writeFileSync(join(dir, file), readFileSync(join(shell, file), "utf8").replace(/\bWlrLayershell\.(\w+):/g, "wlr_$1:"));
  }
  copyFileSync(join(here, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  copyFileSync(join(here, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  copyFileSync(join(here, "shell/DetailCard.qml"), join(dir, "controls/DetailCard.qml"));
  copyFileSync(join(here, "shell/LayoutFile.qml"), join(dir, "controlcenter/LayoutFile.qml"));
  for (const file of ["NotificationItem.qml", "BatteryModule.qml", "BrightnessModule.qml", "BluetoothModule.qml", "NiriWorkspacesLoader.qml", "Registry.qml"]) copyFileSync(join(here, "shell", file), join(dir, file));
  cpSync(join(here, "shell/Symbol.qml"), join(dir, "symbols/Symbol.qml"));
  const tests = process.argv[3] ? [process.argv[3]] : ["tst_edge.qml", "tst_top.qml"];
  for (const file of tests) copyFileSync(join(here, file), join(dir, file));
  for (const file of tests) {
    const run = spawnSync(runner, ["-input", join(dir, file), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
      stdio: "inherit",
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
      timeout: 110_000,
    });
    if (run.error) console.error(String(run.error));
    process.exitCode ||= run.status ?? 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
