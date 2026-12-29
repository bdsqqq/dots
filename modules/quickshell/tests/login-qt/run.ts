/**
 * runs tst_*.qml against the real login screen, offscreen. tst_session.qml also
 * has the real greetd/, on stubs for Quickshell's types (stubs/).
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir] [tst_….qml]
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRunner } from "../edge-qt/touch.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = findRunner(process.env["QMLTESTRUNNER"] ?? "qmltestrunner");
const dir = mkdtempSync(join(tmpdir(), "login-qt-"));
try {
  for (const part of ["greetd", "primitives", "LoginGlass.qml", "LoginKeyboard.qml", "LoginScreen.qml", "LoginSessions.qml"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  const tests = join(dir, "tests/login-qt");
  cpSync(here, tests, { recursive: true });
  // greetd's enum has the name of the folder's own singleton. Quickshell takes
  // the enum, plain Qt the singleton, so here the enum has another.
  const controller = join(dir, "greetd/GreetdController.qml");
  // directories answer when the test says so, and giving up doesn't take the runner along.
  writeFileSync(controller, readFileSync(controller, "utf8").replace(/(?<!\.)\bGreetdState\./g, "GreetdPhase.")
    .replace("import Qt.labs.folderlistmodel", "import Folders").replaceAll("Qt.exit(", "Quickshell.exit("));
  for (const file of process.argv[3] ? [process.argv[3]] : ["tst_keyboard.qml", "tst_screen.qml", "tst_session.qml"]) {
    const run = spawnSync(runner, ["-input", join(tests, file), "-import", join(tests, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
      env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
      stdio: "inherit",
      timeout: 300_000,
    });
    process.exitCode ||= run.status ?? 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
