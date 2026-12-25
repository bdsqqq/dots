/**
 * runs tst_awake.qml (the real AwakeProvider.qml and DetailCard.qml) and
 * tst_header.qml (DetailCard.qml's header buttons) offscreen, with stand-ins for Quickshell's types.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";
/** or another suite with the same stand-ins (../sync-qt). */
const suites = process.env["QMLTESTSUITE"] ? [process.env["QMLTESTSUITE"]] : ["tst_awake.qml", "tst_header.qml"].map((file) => join(here, file));

const anything = "import QtQuick\nItem {}\n";
/** the parts of Quickshell the files under test touch. */
const stubs: Record<string, Record<string, string>> = {
  "Quickshell": {
    Scope: anything,
    Region: anything,
    ElapsedTimer: `import QtQml
QtObject {
    property double start: Date.now()
    function elapsedMs() { return Date.now() - start }
    function restartMs() { const elapsed = elapsedMs(); start = Date.now(); return elapsed }
}
`,
    Quickshell: 'pragma Singleton\nimport QtQml\nQtObject { property var screens: []; function env(name: string): var { return "" } }\n',
  },
  "Quickshell/Io": {
    // `content`: the file, "" for none. like the real one (0.3.2, fileview.cpp),
    // text() after a reload is the old text unless blockAllReads.
    FileView: `import QtQml
QtObject {
    property string path
    property bool preload
    property bool blockLoading
    property bool blockAllReads
    property bool blockWrites
    property bool watchChanges
    property bool printErrors
    signal loaded()
    signal loadFailed()
    signal fileChanged()
    property string content
    property string had
    property bool fresh: false
    function reload(): void { fresh = false }
    function text(): string {
        if (!fresh && (blockAllReads || (blockLoading && had === ""))) {
            fresh = true
            had = content
            if (content === "") loadFailed()
            else loaded()
        }
        return had
    }
}
`,
    StdioCollector: "import QtQml\nQtObject { property string text }\n",
    Socket: "import QtQml\nQtObject { property string path; property bool connected; property var parser; signal error(var e); function write(s: string): void {} function flush(): void {} }\n",
    SplitParser: "import QtQml\nQtObject { signal read(string data) }\n",
    // a stop is only asked for; `end` is the process going.
    Process: `import QtQml
QtObject {
    id: root
    property var command: []
    property bool stdinEnabled: false
    property var stdout: null
    property var stderr: null
    property bool alive: false
    property bool running: false
    property bool stopped: false
    property var lines: []
    property int starts: 0
    signal exited(int code, int status)
    signal started()
    function write(s: string): void { lines = lines.concat([s]) }
    onRunningChanged: {
        if (running && !alive) { alive = true; stopped = false; starts++ }
        else if (!running && alive) { stopped = true; running = true }
    }
    function end(code: int, status: int): void { alive = false; exited(code, status); running = false }
}
`,
  },
};

const dir = mkdtempSync(join(tmpdir(), "awake-qt-"));
try {
  for (const part of ["design", "primitives", "controls", "verticals"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  copyFileSync(join(shell, "NiriState.qml"), join(dir, "NiriState.qml"));
  mkdirSync(join(dir, "symbols"));
  writeFileSync(join(dir, "symbols/Symbol.qml"), "import QtQuick\nItem { property string name; property real pointSize; property real value; property color color; property bool known }\n");
  writeFileSync(join(dir, "design/Compositor.qml"), "pragma Singleton\nimport QtQml\nQtObject { property bool liveCapture: false; property bool probed: true }\n");
  // needs the compositor; nothing here is glass.
  for (const file of ["GlassBackdrop", "FrameRegion"]) writeFileSync(join(dir, `primitives/${file}.qml`), anything);
  for (const [name, types] of Object.entries(stubs)) {
    const to = join(dir, "stubs", name);
    mkdirSync(to, { recursive: true });
    const listed = Object.keys(types).map((t) => `${types[t]!.startsWith("pragma Singleton") ? "singleton " : ""}${t} 1.0 ${t}.qml`);
    writeFileSync(join(to, "qmldir"), [`module ${name.replace("/", ".")}`, ...listed, ""].join("\n"));
    for (const [type, body] of Object.entries(types)) writeFileSync(join(to, `${type}.qml`), body);
  }
  for (const file of suites) copyFileSync(file, join(dir, basename(file)));
  const run = spawnSync(runner, ["-input", dir, "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
    stdio: "inherit",
    env: Object.assign({}, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
    timeout: 100_000,
  });
  if (run.error) console.error(String(run.error));
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
