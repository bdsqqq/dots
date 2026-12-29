/**
 * runs tst_wifi.qml: the real NetworkModule.qml, Registry.qml and DetailCard.qml
 * over made-up networks, offscreen: how often a burst publishes and how many
 * rows it makes. prints both, and ms, per number of networks; an older tree
 * prints them too, then fails. Quickshell's stubs are ../edge-qt's plus the
 * ones here; the other verticals' providers are empty.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const edge = join(here, "../edge-qt");
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";

const stubs: Record<string, string> = {
  LazyLoader: "import QtQml\nQtObject { default property Component content; property bool active; property var item: null }\n",
  ElapsedTimer: readFileSync(join(edge, "stubs/Quickshell/ElapsedTimer.qml"), "utf8"),
};
const fileView = `import QtQml
QtObject {
    property string path
    property bool blockLoading
    property bool blockWrites
    property bool watchChanges
    property bool atomicWrites
    property bool printErrors
    signal loaded()
    signal loadFailed(int error)
    signal fileChanged()
    signal saved()
    signal saveFailed(int error)
    function reload(): void {}
    function text(): string { return "" }
    function setText(t: string): void {}
    function waitForJob(): void {}
}
`;

const dir = mkdtempSync(join(tmpdir(), "wifi-qt-"));
try {
  for (const part of ["design", "primitives", "controls", "verticals"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  copyFileSync(join(shell, "NetworkModule.qml"), join(dir, "NetworkModule.qml"));
  for (const file of readdirSync(join(dir, "verticals")).filter((f) => f.endsWith("Provider.qml")))
    writeFileSync(join(dir, "verticals", file), "import QtQml\nQtObject { property var registry; property var source; property bool driver; property var readback: null }\n");
  cpSync(join(edge, "stubs"), join(dir, "stubs"), { recursive: true });
  const quickshell = join(dir, "stubs/Quickshell");
  for (const [type, body] of Object.entries(stubs)) {
    writeFileSync(join(quickshell, `${type}.qml`), body);
    if (!readFileSync(join(quickshell, "qmldir"), "utf8").includes(`${type} 1.0`)) appendFileSync(join(quickshell, "qmldir"), `${type} 1.0 ${type}.qml\n`);
  }
  writeFileSync(join(quickshell, "Io/FileView.qml"), fileView);
  writeFileSync(join(quickshell, "Io/FileViewError.qml"), "import QtQml\nQtObject { enum E { FileNotFound } }\n");
  appendFileSync(join(quickshell, "Io/qmldir"), "FileViewError 1.0 FileViewError.qml\n");
  // every row says when it is made.
  mkdirSync(join(dir, "stubs/Made"));
  writeFileSync(join(dir, "stubs/Made/qmldir"), "module Made\nsingleton Made 1.0 Made.qml\n");
  writeFileSync(join(dir, "stubs/Made/Made.qml"), "pragma Singleton\nimport QtQml\nQtObject { property int rows: 0; readonly property var symbols: ({ built: 0 }) }\n");
  const row = join(dir, "controls/MenuItem.qml");
  const counted = readFileSync(row, "utf8").replace(/^import QtQuick$/m, "import QtQuick\nimport Made").replace(/^    signal selected.*$/m, "$&\n    Component.onCompleted: Made.rows++");
  if (!counted.includes("Made.rows++")) throw new Error("MenuItem.qml: nowhere to count rows");
  writeFileSync(row, counted);
  copyFileSync(join(edge, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  copyFileSync(join(edge, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  // as Symbol.qml's `layout`: the layers are built for a name and a size, and again when either changes.
  const symbol = readFileSync(join(edge, "shell/Symbol.qml"), "utf8").replace(/^import QtQuick$/m, "$&\nimport Made").replace(/ }\s*$/, "; readonly property var layout: { if (name !== \"\") Made.symbols.built++; return [name, width, height] } }\n");
  if (!symbol.includes("Made.symbols.built++")) throw new Error("Symbol.qml: nowhere to count builds");
  mkdirSync(join(dir, "symbols"), { recursive: true });
  writeFileSync(join(dir, "symbols/Symbol.qml"), symbol);
  copyFileSync(join(here, "tst_wifi.qml"), join(dir, "tst_wifi.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_wifi.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 200_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
