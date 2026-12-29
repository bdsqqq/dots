/**
 * runs tst_backdrop.qml offscreen: the real primitives/GlassBackdrop.qml over
 * a capture the test lands by hand, with niri's own wallpaper as its image.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";

const modules: Record<string, Record<string, string>> = {
  "stubs/Quickshell": { Quickshell: "pragma Singleton\nimport QtQml\nQtObject {}\n" },
  "stubs/Quickshell/Wayland": {
    // a new source, or none, has no frame yet.
    ScreencopyView: `import QtQuick
Item {
    property var captureSource: null
    property bool live
    property bool hasContent
    property size sourceSize
    property int sources
    onCaptureSourceChanged: { hasContent = false; if (captureSource) sources++ }
    function land(): void { sourceSize = Qt.size(1920, 1200); hasContent = true }
}
`,
  },
  "design": {
    Compositor: "pragma Singleton\nimport QtQml\nQtObject { property bool probed: true; property bool liveCapture: true }\n",
    Tokens: "pragma Singleton\nimport QtQml\nQtObject { property bool liveBackdrop: true; property int liveBackdropIntervalMs: 33; property int liveBackdropPrefetchMs: 50 }\n",
  },
};

const dir = mkdtempSync(join(tmpdir(), "backdrop-qt-"));
try {
  for (const [name, types] of Object.entries(modules)) {
    const to = join(dir, name);
    mkdirSync(to, { recursive: true });
    const listed = Object.keys(types).map((t) => `${types[t]!.startsWith("pragma Singleton") ? "singleton " : ""}${t} 1.0 ${t}.qml`);
    if (name.startsWith("stubs/")) listed.unshift(`module ${name.slice("stubs/".length).replace("/", ".")}`);
    writeFileSync(join(to, "qmldir"), [...listed, ""].join("\n"));
    for (const [type, body] of Object.entries(types)) writeFileSync(join(to, `${type}.qml`), body);
  }
  mkdirSync(join(dir, "primitives"));
  // an attached property can't be stubbed in qml.
  writeFileSync(join(dir, "primitives/GlassBackdrop.qml"), readFileSync(join(shell, "primitives/GlassBackdrop.qml"), "utf8").replace(/\bQsWindow\.window\b/g, "Window.window"));
  copyFileSync(join(shell, "primitives/FrameLogic.js"), join(dir, "primitives/FrameLogic.js"));
  for (const name of ["wallpaper.jpg", "other.jpg"]) copyFileSync(join(shell, "../niri/wallpaper.jpg"), join(dir, name));
  copyFileSync(join(here, "tst_backdrop.qml"), join(dir, "tst_backdrop.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_backdrop.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
