/**
 * node --experimental-strip-types timing.ts OLD_SHELL NEW_SHELL OLD_QS NEW_QS
 * Shell paths are modules/quickshell. Needs weston, dbus-run-session, niri
 * and a renderer with dma-buf v4 (or headless-desktop's v3-safe binaries).
 * NIRI and WESTON can name binaries. No session or live config is inherited.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [before, after, oldQs, newQs] = process.argv.slice(2).map(p => resolve(p));
if (!before || !after || !oldQs || !newQs) throw new Error("expected OLD_SHELL NEW_SHELL OLD_QS NEW_QS");
const niri = process.env.NIRI || "niri";
const weston = process.env.WESTON || "weston";

// Only the backdrop and the bar's capture geometry, never the shell's
// services. Stop after the first frame so this can't record its own paints.
function config(shell: string, mode: string): string {
  const bar = readFileSync(join(shell, "Bar.qml"), "utf8");
  const start = bar.indexOf("        mipmap: true");
  const end = bar.indexOf("        // over a fullscreen game", start);
  if (start < 0 || end < 0) throw new Error("bar capture geometry moved");
  return `import QtQuick
import Quickshell
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic
import "design" as Design
ShellRoot {
    PanelWindow { implicitHeight: 32; implicitWidth: 32; color: "black" }
    PanelWindow {
        id: bar
        visible: false
        implicitHeight: 48
        implicitWidth: 1280
        readonly property real band: 48
        property int showing: 0
        property double mappedAt
        property double requested
        property double received
        property double revealed
        property double prefetched
        property double swapped
        property int retries
        property int swaps
        property bool sameTurn
        property bool mapping
        readonly property var view: glass.children.find(i => "captureSource" in i)
        Primitives.GlassBackdrop {
            id: glass
            screen: bar.screen
            mapped: bar.visible
            active: false
            wallpaper: ${JSON.stringify(pathToFileURL(join(shell, "../niri/wallpaper.jpg")).href)}
${bar.slice(start, end)}
            onRevealedChanged: if (revealed && !bar.revealed) bar.revealed = Date.now()
            onWantWallpaperChanged: if (wantWallpaper) bar.prefetched = Date.now()
        }
        Connections {
            target: bar.view
            ${mode === "old" ? "" : "function onRegionalChanged() { if (bar.view.held && !bar.view.regional) bar.retries++ }"}
            function onCaptureSourceChanged() {
                if (!bar.view.captureSource) return
                bar.requested = Date.now()
                bar.sameTurn = bar.mapping
            }
            function onHasContentChanged() {
                if (bar.view.hasContent) { bar.received = Date.now(); finish.start() }
            }
        }
        Connections {
            target: glass.Window.window
            function onFrameSwapped() {
                if (!bar.swapped) bar.swapped = Date.now()
                if (!bar.requested) bar.swaps++
            }
        }
        Timer {
            id: show
            running: true
            interval: bar.showing ? 160 : 1000
            onTriggered: {
                ${mode === "cold" ? "Design.Compositor.scales.clear()" : ""}
                ${mode === "warm" ? "Design.Compositor.scales.forScreen(bar.screen).ratio = 1.5" : ""}
                bar.requested = bar.received = bar.revealed = bar.prefetched = bar.swapped = 0
                bar.retries = bar.swaps = 0
                bar.mapping = true
                bar.mappedAt = Date.now()
                bar.visible = true
                bar.mapping = false
            }
        }
        Timer {
            id: finish
            interval: 120
            onTriggered: {
                const ms = t => t ? t - bar.mappedAt : "-"
                const size = bar.view.sourceSize
                console.log("glass-sample", "${mode}", ++bar.showing, ms(bar.requested), ms(bar.received), ms(bar.revealed),
                            ms(bar.swapped), ms(bar.prefetched), glass.timedOut, bar.sameTurn, bar.swaps, bar.retries,
                            size.width * size.height, glass.pixelRatio)
                bar.visible = false
                if (bar.showing < 3) show.start()
                else Quickshell.execDetached([Quickshell.env("PROBE_NIRI"), "msg", "action", "quit", "--skip-confirmation"])
            }
        }
    }
}
`;
}

function run(shell: string, binary: string, mode: string) {
  const dir = mkdtempSync("/tmp/glass-timing-");
  try {
    for (const sub of ["design", "primitives"]) mkdirSync(join(dir, sub));
    for (const file of ["GlassBackdrop.qml", "FrameLogic.js"]) copyFileSync(join(shell, "primitives", file), join(dir, "primitives", file));
    copyFileSync(join(after!, "design/GlassScales.qml"), join(dir, "design/GlassScales.qml"));
    writeFileSync(join(dir, "design/qmldir"), "singleton Tokens 1.0 Tokens.qml\nsingleton Compositor 1.0 Compositor.qml\nGlassScales 1.0 GlassScales.qml\n");
    writeFileSync(join(dir, "design/Tokens.qml"), `pragma Singleton
import QtQml
QtObject { property bool liveBackdrop: true; property int liveBackdropIntervalMs: 33; property int liveBackdropPrefetchMs: 50 }
`);
    writeFileSync(join(dir, "design/Compositor.qml"), `pragma Singleton
import QtQuick
QtObject { property bool liveCapture: true; property bool probed: true; property bool regionCapture: true; property GlassScales scales: GlassScales {} }
`);
    writeFileSync(join(dir, "shell.qml"), config(shell, mode));
    writeFileSync(join(dir, "config.kdl"), 'output "winit" { scale 1.5; }\nanimations { off; }\n');
    // Force winit even if weston fails. No --session, display socket,
    // D-Bus address, HOME or niri IPC socket from the caller.
    // Weston starts its client in another process group. Bound niri too:
    // a protocol failure can kill the probe before it asks niri to quit.
    const result = spawnSync("timeout", ["-k", "3", "40", "dbus-run-session", "--", weston,
      "--no-config", "--backend=headless", "--shell=kiosk", "--renderer=gl", "--socket=private-weston",
      "--width=1920", "--height=1200", "--idle-time=0", "--", "env", "WAYLAND_DISPLAY=private-weston",
      "timeout", "-k", "2", "25", niri, "-c", join(dir, "config.kdl"), "--", binary, "-p", join(dir, "shell.qml")], {
      cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, XDG_RUNTIME_DIR: dir,
        XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, LANG: "C.UTF-8", PROBE_NIRI: niri, QT_QPA_PLATFORM: "wayland" },
    });
    if (result.error) throw result.error;
    const instances = join(dir, "quickshell/by-id");
    const logs = (existsSync(instances) ? readdirSync(instances) : [])
      .map(id => readFileSync(join(instances, id, "log.log"), "utf8")).join("\n");
    const rows = [...logs.matchAll(/qml: glass-sample (.*)/g)].map(m => m[1]!);
    for (const row of rows) console.log(row);
    if (result.status !== 0 || rows.length !== 3 || rows.some(row => !row.endsWith(" 1.5"))) {
      const reason = result.stderr.includes("falling back to v3") ? " (nested compositor only supports dma-buf v3)" : "";
      throw new Error(`invalid ${mode} run${reason}\n${result.stderr.slice(-1800)}\n${logs.slice(-1400)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("mode map source_ms frame_ms reveal_ms swap_ms prefetch_ms timeout synchronous swaps_before_source fallbacks pixels dpr");
run(before, oldQs, "old");
run(after, newQs, "cold");
run(after, newQs, "warm");
