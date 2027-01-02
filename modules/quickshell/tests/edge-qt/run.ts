/**
 * runs tst_*.qml against the real EdgeStrips.qml, NotificationCenter.qml,
 * ControlCenter.qml, Bar.qml and NiriState.qml offscreen, tst_shell.qml,
 * tst_droplet.qml, tst_bar.qml and tst_together.qml against the real shell.qml
 * (ShellCase.qml), with stubs for Quickshell's types (stubs/), the capture, what reads the
 * machine and the parts no touch reaches (shell/). tst_layers.qml and
 * tst_center.qml keep the real cards.
 *
 *   QMLTESTRUNNER=<qtdeclarative>/bin/qmltestrunner node --experimental-strip-types run.ts [shell dir] [tst_….qml]
 */
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildTouch, findRunner } from "./touch.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const shell = resolve(process.argv[2] ?? join(here, "../.."));
const runner = findRunner(process.env["QMLTESTRUNNER"] ?? "qmltestrunner");
const dir = mkdtempSync(join(tmpdir(), "edge-qt-"));
try {
  for (const part of ["design", "primitives", "controls", "controlcenter", "launcher", "overlays"]) cpSync(join(shell, part), join(dir, part), { recursive: true });
  cpSync(join(here, "stubs"), join(dir, "stubs"), { recursive: true });
  if (!process.argv[3] || readFileSync(join(here, process.argv[3]), "utf8").includes("import Touch")) buildTouch(runner, join(dir, "stubs"));
  for (const file of ["EdgeStream.qml", "EdgeStrips.qml", "Navigation.qml", "NotificationCenter.qml", "ControlCenter.qml", "Bar.qml", "NiriState.qml", "NotificationPopups.qml", "NotificationHistory.qml", "ScreenCorners.qml", "ShellEvents.qml", "launcher/Launcher.qml", "overlays/DisplayRevert.qml", "overlays/OverlayHost.qml"]) {
    // an attached property can't be stubbed in qml, and requiring one that
    // stubs/ shadows never sees it bound.
    writeFileSync(join(dir, file), readFileSync(join(shell, file), "utf8").replace(/\bWlrLayershell\.(\w+):/g, "wlr_$1:").replace(/^ +required screen$/gm, ""));
  }
  // its niri says what the test wants (shell/TestNiri.qml).
  writeFileSync(join(dir, "Shell.qml"), readFileSync(join(shell, "shell.qml"), "utf8").replace(/\bNiriState \{/, "TestNiri {"));
  copyFileSync(join(here, "shell/TestNiri.qml"), join(dir, "TestNiri.qml"));
  mkdirSync(join(dir, "verticals"));
  // beside each copy of shell/Registry.qml, which imports it: here and in verticals/.
  for (const at of ["Logic.js", "verticals/Logic.js"]) copyFileSync(join(shell, "verticals/Logic.js"), join(dir, at));
  copyFileSync(join(shell, "verticals/NiriOutputs.qml"), join(dir, "NiriOutputs.qml"));
  copyFileSync(join(shell, "NetworkModule.qml"), join(dir, "NetworkModule.qml"));
  copyFileSync(join(shell, "verticals/WatchWait.qml"), join(dir, "verticals/WatchWait.qml"));
  copyFileSync(join(shell, "verticals/SoundProvider.qml"), join(dir, "verticals/SoundProvider.qml"));
  // by another name: the shell itself keeps its stub.
  copyFileSync(join(shell, "verticals/NiriOutputs.qml"), join(dir, "verticals/NiriOutputs.qml"));
  copyFileSync(join(shell, "verticals/DisplaysProvider.qml"), join(dir, "verticals/RealDisplaysProvider.qml"));
  copyFileSync(join(here, "shell/Sound.qml"), join(dir, "verticals/Sound.qml"));
  copyFileSync(join(here, "shell/Registry.qml"), join(dir, "verticals/Registry.qml"));
  writeFileSync(join(dir, "design/Probe.qml"), readFileSync(join(shell, "design/Compositor.qml"), "utf8").replace("pragma Singleton", ""));
  copyFileSync(join(here, "shell/Compositor.qml"), join(dir, "design/Compositor.qml"));
  // Keep the real capture lifecycle too. Only the attached window is
  // replaced: the test drives its transient DPR during each map.
  writeFileSync(join(dir, "primitives/Capture.qml"), readFileSync(join(shell, "primitives/GlassBackdrop.qml"), "utf8").replaceAll("QsWindow.window", "Quickshell.captureWindow"));
  copyFileSync(join(here, "shell/GlassBackdrop.qml"), join(dir, "primitives/GlassBackdrop.qml"));
  copyFileSync(join(here, "shell/DetailCard.qml"), join(dir, "controls/DetailCard.qml"));
  copyFileSync(join(here, "shell/LayoutFile.qml"), join(dir, "controlcenter/LayoutFile.qml"));
  for (const file of ["NotificationItem.qml", "BatteryModule.qml", "BrightnessModule.qml", "BluetoothModule.qml", "NiriWorkspacesLoader.qml", "Registry.qml"]) copyFileSync(join(here, "shell", file), join(dir, file));
  for (const file of ["Symbol.qml", "PlainSymbol.qml"]) cpSync(join(here, "shell", file), join(dir, "symbols", file));
  const tests = process.argv[3] ? [process.argv[3]] : ["tst_capture.qml", "tst_workspaces.qml", "tst_edge.qml", "tst_top.qml", "tst_navigation.qml", "tst_stream.qml", "tst_shell.qml", "tst_droplet.qml", "tst_stretch.qml", "tst_results.qml", "tst_bar.qml", "tst_band.qml", "tst_osd.qml", "tst_together.qml", "tst_layers.qml", "tst_center.qml", "tst_noevents.qml"];
  if (tests.includes("tst_workspaces.qml")) copyFileSync(join(shell, "NiriWorkspacesLoader.qml"), join(dir, "WorkspaceLabels.qml"));
  const real = join(dir, "real");
  const kept = ["tst_layers.qml", "tst_center.qml"];
  if (tests.some((t) => kept.includes(t))) {
    cpSync(dir, `${dir}-real`, { recursive: true });
    renameSync(`${dir}-real`, real);
    copyFileSync(join(shell, "controls/DetailCard.qml"), join(real, "controls/DetailCard.qml"));
    copyFileSync(join(shell, "NotificationItem.qml"), join(real, "NotificationItem.qml"));
    // what the center's list costs, for tst_center.qml.
    let center = readFileSync(join(real, "NotificationCenter.qml"), "utf8");
    for (const [at, counted] of [
      ["property bool isOpen: false", "$&; property var counts: ({ syncs: 0, layouts: 0, made: 0 }); readonly property bool busy: making || catchingUp"],
      ["function syncModel(): void {", "$& counts.syncs++;"],
      ["list.forceLayout()", "{ counts.layouts++; $& }"],
      ["required property int eid", "$&; readonly property QtObject counter: QtObject { Component.onCompleted: center.counts.made++ }"],
    ] as const) {
      if (!center.includes(at)) throw new Error(`NotificationCenter.qml: no "${at}"`);
      center = center.replace(at, counted);
    }
    writeFileSync(join(real, "NotificationCenter.qml"), center);
  }
  // the shell with every event call broken, for tst_noevents.qml.
  const broken = join(dir, "broken");
  if (tests.includes("tst_noevents.qml")) {
    cpSync(dir, `${dir}-broken`, { recursive: true });
    renameSync(`${dir}-broken`, broken);
    const logic = join(broken, "primitives/FrameLogic.js");
    writeFileSync(logic, readFileSync(logic, "utf8") + `
var eventBreaks = "begin", eventBroke = 0;
function breakEvents(at) { eventBreaks = at; eventBroke = 0; }
function eventsBroke() { return eventBroke; }
function breakEvent() { eventBroke++; throw new Error("broken event"); }
function recordEvent() { breakEvent(); }
function beginEvent() { if (eventBreaks === "begin") breakEvent(); return { started: 0, finish: breakEvent, drop: breakEvent }; }
`);
  }
  const home = (file: string) => join(kept.includes(file) ? real : file === "tst_noevents.qml" ? broken : dir, file);
  for (const at of tests.includes("tst_noevents.qml") ? [dir, broken] : [dir]) copyFileSync(join(here, "ShellCase.qml"), join(at, "ShellCase.qml"));
  for (const file of tests) copyFileSync(join(here, file), home(file));
  // all at once: they mostly wait for springs.
  const runs = tests.map((file) => {
    const child = spawn(runner, ["-input", home(file), "-import", join(dir, "stubs"), "-import", join(dirname(runner), "../lib/qt-6/qml")], {
      // glibc writes over what is freed, so reading it later shows.
      env: Object.assign({ MALLOC_PERTURB_: "165" }, process.env, { QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software" }),
      timeout: 500_000,
    });
    let log = "";
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => (log += d));
    return new Promise<void>((done) => {
      child.on("error", (e) => (log += String(e)));
      child.on("close", (code) => {
        console.log(log);
        process.exitCode ||= code ?? 1;
        done();
      });
    });
  });
  await Promise.all(runs);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
