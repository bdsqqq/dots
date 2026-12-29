/**
 * runs tst_sensors.qml against the real DisplayProvider.qml, RotateProvider.qml
 * and Sections.qml offscreen: which readback may settle a brightness request,
 * what a recording does to auto-rotate, and which segments answer a tap.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const edge = join(here, "../edge-qt");
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";

/** the parts of Quickshell the files under test touch. */
const stubs: Record<string, Record<string, string>> = {
  "Quickshell": {
    Scope: "import QtQuick\nItem {}\n",
    Region: "import QtQuick\nItem {}\n",
    Quickshell: 'pragma Singleton\nimport QtQml\nQtObject { property var screens: [{ name: "eDP-1" }]; function env(name: string): var { return "" } function shellPath(p: string): string { return p } }\n',
  },
  "Quickshell/Io": {
    // the backlight is Backlight: what is written lands there a moment later, as
    // from FileView's thread. any other file is empty.
    FileView: `import QtQml
QtObject {
    id: root
    property string path
    property bool preload
    property bool atomicWrites
    property bool blockAllReads
    property bool blockLoading
    property bool blockWrites
    property bool watchChanges
    property bool printErrors
    signal loaded()
    signal loadFailed()
    signal fileChanged()
    signal saved()
    signal saveFailed(var error)
    readonly property bool light: path.indexOf("/backlight/") >= 0
    function reload(): void {}
    function text(): string { return light && Backlight.raw >= 0 ? Backlight.raw + "\\n" : "" }
    property string to
    function setText(t: string): void { to = t; later.start() }
    readonly property Timer later: Timer {
        interval: 5
        onTriggered: {
            if (Backlight.mode === "denied") { root.saveFailed(2); return }
            if (Backlight.mode === "") { Backlight.raw = Number(root.to); Backlight.writes = Backlight.writes.concat([root.to]) }
            root.saved()
        }
    }
}
`,
    Backlight: 'pragma Singleton\nimport QtQml\nQtObject { property int raw: -1; property string mode: ""; property var writes: [] }\n',
    Socket: "import QtQml\nQtObject { property string path; property bool connected; property var parser; signal error(var e); function write(s: string): void {} function flush(): void {} }\n",
    SplitParser: "import QtQml\nQtObject { signal read(string data) }\n",
    StdioCollector: 'import QtQml\nQtObject { property string text: "" }\n',
    Process: `import QtQml
QtObject {
    property var command: []
    property bool running: false
    property var stdout: null
    signal started()
    signal exited(int code, int status)
    onRunningChanged: if (running) { Procs.live = Procs.live.concat([this]); started() }
    function end(text: string, code: int): void {
        Procs.live = Procs.live.filter(x => x !== this)
        if (stdout) stdout.text = text
        exited(code, 0)
        running = false
    }
}
`,
    Procs: "pragma Singleton\nimport QtQml\nQtObject { property var live: [] }\n",
  },
};
const singletons = ["Quickshell", "Procs", "Backlight"];

const dir = mkdtempSync(join(tmpdir(), "sensors-qt-"));
try {
  for (const part of ["design", "primitives", "verticals", "controls", "symbols"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  for (const [module, types] of Object.entries(stubs)) {
    const at = join(dir, "stubs", module);
    mkdirSync(at, { recursive: true });
    const names = Object.keys(types);
    for (const name of names) writeFileSync(join(at, `${name}.qml`), types[name]!);
    writeFileSync(join(at, "qmldir"), `module ${module.replace("/", ".")}\n${names.map((n) => `${singletons.includes(n) ? "singleton " : ""}${n} 1.0 ${n}.qml`).join("\n")}\n`);
  }
  copyFileSync(join(edge, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  copyFileSync(join(edge, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  copyFileSync(join(here, "tst_sensors.qml"), join(dir, "tst_sensors.qml"));
  const run = spawnSync(runner, ["-input", join(dir, "tst_sensors.qml"), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
