/**
 * runs tst_wake.qml offscreen against the real WakeGate.qml, with stand-ins
 * for Quickshell's types.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";

const stubs: Record<string, Record<string, string>> = {
  "Quickshell": {
    Scope: "import QtQuick\nItem {}\n",
    ExclusionMode: "import QtQml\nQtObject { enum E { Normal, Ignore } }\n",
    Edges: "import QtQml\nQtObject { property bool top; property bool bottom; property bool left; property bool right }\n",
    Quickshell: 'pragma Singleton\nimport QtQml\nQtObject { property var screens: [{ name: "eDP-1" }]; property var ran: []; function env(name: string): var { return "" } function execDetached(argv: var): void { ran = ran.concat([argv.join(" ")]) } }\n',
    Variants: "import QtQuick\nInstantiator {}\n",
    // `WlrLayershell.x` is rewritten to `wlr_x` below: a stand-in can't attach.
    PanelWindow: "import QtQuick\nimport QtQuick.Window\nWindow { property var screen: null; property Edges anchors: Edges {} property int exclusionMode: 0; property int wlr_layer: 0; property string wlr_namespace; width: 1280; height: 800 }\n",
  },
  "Quickshell/Wayland": { WlrLayer: "import QtQml\nQtObject { enum E { Background, Bottom, Top, Overlay } }\n" },
  "Quickshell/Services/Notifications": { NotificationUrgency: "import QtQml\nQtObject { enum E { Low, Normal, Critical } }\n" },
  "Quickshell/Io": {
    FileView: "import QtQml\nQtObject { property string path; property bool blockLoading; property bool blockWrites; property bool watchChanges; property bool printErrors; signal loaded(); signal loadFailed(); signal fileChanged(); function reload(): void {} function text(): string { return \"\" } }\n",
    IpcHandler: "import QtQml\nQtObject { property string target }\n",
    SplitParser: "import QtQml\nQtObject { signal read(string data) }\n",
    Process: "import QtQml\nQtObject { property var command: []; property bool stdinEnabled; property var stdout: null; property var stderr: null; property bool running: false; property var lines: []; signal exited(int code, int status); function write(s: string): void { lines = lines.concat([s.trim()]) } }\n",
  },
};

const dir = mkdtempSync(join(tmpdir(), "wake-qt-"));
try {
  for (const part of ["design", "primitives", "verticals"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  mkdirSync(join(dir, "overlays"));
  writeFileSync(join(dir, "design/Compositor.qml"), "pragma Singleton\nimport QtQml\nQtObject { property bool liveCapture: false; property bool probed: true }\n");
  // the test reaches the helper, the timer and the window by name.
  const source = readFileSync(join(shell, "overlays/WakeGate.qml"), "utf8")
    .replace(/WlrLayershell\.(\w+):/g, "wlr_$1:")
    .replace("id: helper\n", 'id: helper\n        Component.onCompleted: gate.helper = helper\n')
    .replace("id: suspender\n", 'id: suspender\n        Component.onCompleted: gate.suspender = suspender\n')
    .replace("Timer { id: timer;", "Timer { id: timer; Component.onCompleted: gate.timer = timer;")
    .replace("id: win\n", "id: win\n            Component.onCompleted: gate.win = win\n")
    .replace("    property var server: null\n", "    property var server: null\n    property var helper: null\n    property var suspender: null\n    property var timer: null\n    property var win: null\n");
  writeFileSync(join(dir, "overlays/WakeGate.qml"), source);
  for (const [name, types] of Object.entries(stubs)) {
    const to = join(dir, "stubs", name);
    mkdirSync(to, { recursive: true });
    const listed = Object.keys(types).map((t) => `${types[t]!.startsWith("pragma Singleton") ? "singleton " : ""}${t} 1.0 ${t}.qml`);
    writeFileSync(join(to, "qmldir"), [`module ${name.replaceAll("/", ".")}`, ...listed, ""].join("\n"));
    for (const [type, body] of Object.entries(types)) writeFileSync(join(to, `${type}.qml`), body);
  }
  copyFileSync(join(here, "tst_wake.qml"), join(dir, "tst_wake.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_wake.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
