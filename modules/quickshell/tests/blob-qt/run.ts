/**
 * runs tst_blob.qml against the real primitives/NavigationBlob.qml, and
 * tst_veil.qml against the bar's shaders, with
 * ../edge-qt/stubs for Quickshell's types and a stand-in design/Compositor.qml.
 * offscreen qt has no shaders, so the pixels are skipped there; under a
 * compositor (any, headless too) they are checked:
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner [QT_QPA_PLATFORM=wayland] node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRunner } from "../edge-qt/touch.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = findRunner(process.env["QMLTESTRUNNER"] ?? "qmltestrunner");
const dir = mkdtempSync(join(tmpdir(), "blob-qt-"));
try {
  for (const part of ["design", "primitives", "launcher"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  writeFileSync(join(dir, "design/Compositor.qml"), "pragma Singleton\nimport QtQml\nQtObject { property bool liveCapture: false; property bool probed: true }\n");
  for (const file of ["tst_blob.qml", "tst_veil.qml"]) copyFileSync(join(here, file), join(dir, file));
  // the directory: every tst_*.qml in it, in one run.
  const run = spawnSync(runner, ["-input", dir, "-import", join(here, "../edge-qt/stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({ QT_QPA_PLATFORM: "offscreen" }, process.env),
    timeout: 400_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
