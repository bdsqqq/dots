/**
 * runs tst_dnd.qml against the real NotificationPopups.qml and
 * NotificationHistory.qml offscreen: do not disturb, expiry and exits. the
 * Quickshell stubs are ../edge-qt's plus the ones here; shell/ stands in for
 * the capture and the card's content.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const edge = join(here, "../edge-qt");
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";
const dir = mkdtempSync(join(tmpdir(), "dnd-qt-"));
try {
  for (const part of ["design", "primitives", "verticals"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  cpSync(join(edge, "stubs"), join(dir, "stubs"), { recursive: true });
  cpSync(join(here, "stubs"), join(dir, "stubs"), { recursive: true });
  appendFileSync(join(dir, "stubs/Quickshell/qmldir"), "RetainableLock 1.0 RetainableLock.qml\n");
  // an attached property can't be stubbed in qml.
  const popups = readFileSync(join(shell, "NotificationPopups.qml"), "utf8").replace(/\bWlrLayershell\.(\w+):/g, "wlr_$1:");
  writeFileSync(join(dir, "NotificationPopups.qml"), popups);
  copyFileSync(join(shell, "NotificationHistory.qml"), join(dir, "NotificationHistory.qml"));
  copyFileSync(join(edge, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  copyFileSync(join(here, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  copyFileSync(join(here, "shell/NotificationItem.qml"), join(dir, "NotificationItem.qml"));
  for (const file of ["Symbol.qml", "PlainSymbol.qml"]) cpSync(join(edge, "shell", file), join(dir, "symbols", file));
  copyFileSync(join(here, "tst_dnd.qml"), join(dir, "tst_dnd.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_dnd.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
