/**
 * runs tst_mount.qml offscreen: the real controlcenter/Slot.qml, controls/ and
 * symbols/, with stand-ins for Quickshell's types and made-up symbols. an older
 * tree runs too: nothing the fix added is set.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir]
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = process.env["QMLTESTRUNNER"] ?? "qmltestrunner";

const stubs: Record<string, Record<string, string>> = {
  "Quickshell": {
    Quickshell: 'pragma Singleton\nimport QtQml\nQtObject { property var screens: []; function env(name: string): var { return "/x" } }\n',
  },
  "Quickshell/Io": {
    // like fileview.cpp: a new path loads later, unless `blockAllReads` has
    // text() read it there. each symbol is as wide as its name is long.
    FileView: `import QtQml
QtObject {
    id: root
    property string path
    property bool preload: true
    property bool blockAllReads
    property bool printErrors
    property bool watchChanges
    property bool blockLoading
    property bool blockWrites
    signal fileChanged()
    property string had
    property string loadedPath
    signal loaded()
    signal loadFailed()
    readonly property Timer later: Timer { interval: 5; onTriggered: root.read() }
    function read(): void {
        const name = path.split("/").pop().replace(".svg", "")
        const css = t => "{-sfsymbols-layer-tags:a;-sfsymbols-variable-threshold:" + t + ";}"
        had = '<svg viewBox="0 0 ' + name.length + ' 10"><defs><style>.hierarchical-0:primary' + css("0.0") + '.hierarchical-1:primary' + css("0.6")
            + '</style></defs><g id="s" transform="matrix(0.01 0 0 0.01 1 9)"><path class="hierarchical-0:primary" d="m100-300h300v300h-300Z"/><path class="hierarchical-1:primary" d="m500-300h300v300h-300Z"/></g></svg>'
        // no such file, or not a symbol.
        if (name === "missing" || name === "malformed") had = name === "missing" ? "" : "<svg/>"
        loadedPath = path
        if (had === "") loadFailed()
        else loaded()
    }
    onPathChanged: if (preload && path.endsWith(".svg")) later.restart()
    function text(): string {
        if (blockAllReads && loadedPath !== path) read()
        return had
    }
}
`,
  },
};

const dir = mkdtempSync(join(tmpdir(), "mount-qt-"));
try {
  for (const part of ["design", "primitives", "controls", "controlcenter", "symbols"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  // plain qt only knows a singleton from a qmldir; quickshell finds them itself.
  const symbols = readdirSync(join(dir, "symbols")).filter((f) => f.endsWith(".qml"));
  writeFileSync(join(dir, "symbols/qmldir"), symbols.map((f) => `${readFileSync(join(dir, "symbols", f), "utf8").startsWith("pragma Singleton") ? "singleton " : ""}${f.slice(0, -4)} 1.0 ${f}\n`).join(""));
  writeFileSync(join(dir, "design/Compositor.qml"), "pragma Singleton\nimport QtQml\nQtObject { property bool liveCapture: false; property bool probed: true }\n");
  for (const file of ["GlassBackdrop", "FrameRegion"]) writeFileSync(join(dir, `primitives/${file}.qml`), "import QtQuick\nItem {}\n");
  for (const [name, types] of Object.entries(stubs)) {
    const to = join(dir, "stubs", name);
    mkdirSync(to, { recursive: true });
    const listed = Object.keys(types).map((t) => `${types[t]!.startsWith("pragma Singleton") ? "singleton " : ""}${t} 1.0 ${t}.qml`);
    writeFileSync(join(to, "qmldir"), [`module ${name.replace("/", ".")}`, ...listed, ""].join("\n"));
    for (const [type, body] of Object.entries(types)) writeFileSync(join(to, `${type}.qml`), body);
  }
  copyFileSync(join(here, "tst_mount.qml"), join(dir, "tst_mount.qml"));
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
