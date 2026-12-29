// DisplayProvider.qml
// the display vertical's provider (verticals/display.ts): reads an attached
// BrightnessModule's sysfs level (`readPercent`, inotify-driven) and writes
// that file, or where it may not, asks brightnessctl (logind). it is the control center's only brightness writer: the
// slider's levels and auto-brightness's steps both go through `write`, one at
// a time, and ambient.ts ambientStep decides the latter. the readback is the
// real read, never the slider's optimistic `brightness`. the percent is a
// parsed, bounded integer: nothing a caller typed reaches the command line as
// text.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback, with `writing`, the request being written, "" for none:
//             null (loading: no module, not probed, or not read yet)
//           | { backend: false }                 no backlight
//           | { backend: true, percent: int, auto }    last sysfs read, 0..100;
//             auto: ambient.ts ambientReadback, null without a light sensor
//   dispatch(request, "setBrightness", percent: int 3..100)
//   dispatch(request, "setAuto", on: bool)
//   failed(request, reason)                       "driver" (neither way of writing took; the sensor)
//
// @prop registry - Registry.qml: sensors, saved state, the displays; null (fixtures): no auto-brightness

import QtQuick
import Quickshell
import Quickshell.Io
import "Logic.js" as Logic

Scope {
    id: provider

    property var source: null
    property var registry: null
    property var machine: Logic.ambientInit
    property bool restored: false
    readonly property var sensors: registry?.sensors ?? null
    // as text: light that changes nothing to show is no news.
    readonly property string shown: restored && sensors ? JSON.stringify(Logic.ambientReadback(machine, Logic.sensorMissing(sensors.state, "light"))) : "null"
    readonly property var auto: JSON.parse(shown)
    // the request whose write hasn't been read back: until then a readback
    // says nothing about it, whatever its level.
    property string writing: ""
    readonly property var readback: {
        const m = source
        if (!m || !m.probed) return null
        if (!m.hasBacklight) return { backend: false }
        return m.readPercent >= 0 ? { backend: true, percent: m.readPercent, auto: auto, writing: writing } : null
    }
    signal failed(string request, string reason)

    // ---- the writer. a level by hand has the request it settles; a newer
    // level replaces the one waiting. each write reads the level back itself:
    // that one, unlike the module's, is known to have started after it.
    property string active: ""
    property var next: null
    // kept: the control center whose module this is may go while a step runs.
    property string levelPath: ""
    property int levelMax: 0
    readonly property string sourceDir: source ? source.sysfsDir : ""
    onSourceDirChanged: {
        if (sourceDir === "") return
        levelPath = sourceDir + "brightness"
        levelMax = source.maxBrightness
    }
    // in here: a ramp is dozens of steps, and a process for each costs more than
    // the rest of it. read just before too: `saved` isn't proof (FileView says
    // it when the flush failed), a level that didn't move is the failure.
    FileView {
        id: levelFile
        property int target: 0
        property int before: -1
        preload: false
        blockAllReads: true
        atomicWrites: false
        printErrors: false
        function raw(): int {
            reload()
            const n = parseInt(text())
            return isNaN(n) ? -1 : n
        }
        function put(percent: int): bool {
            if (provider.levelPath === "" || !(provider.levelMax > 0)) return false
            path = provider.levelPath
            before = raw()
            if (before < 0) return false
            // as brightnessctl rounds.
            target = Math.round(percent * provider.levelMax / 100)
            // FileView skips, and never says so, a write of the text it has.
            const same = text() === String(target)
            setText(String(target) + (same ? "\n" : ""))
            return true
        }
        // later: FileView drops what is started from inside its signals.
        onSaved: Qt.callLater(provider.landed)
        onSaveFailed: Qt.callLater(provider.ask)
    }
    function landed(): void {
        const now = levelFile.raw()
        if (now < 0 || now !== levelFile.target && now === levelFile.before) { ask(); return }
        done(now)
    }
    function ask(): void { setter.running = true }
    function done(raw: real): void {
        const request = active
        active = ""
        busy = false
        Qt.callLater(wrote, request, setter.percent, raw)
    }
    property bool busy: false
    Process {
        id: setter
        property int percent: 50
        property bool ok: false
        command: ["sh", "-c", "brightnessctl -q set \"$1\" && cat \"$2\"", "sh", percent + "%", provider.levelPath]
        stdout: StdioCollector { id: setterOut }
        onStarted: ok = false
        onExited: function(code) { ok = code === 0 }
        // not onExited: a binary that can't start never exits.
        onRunningChanged: {
            if (running) return
            const raw = setter.ok ? parseInt(setterOut.text) : NaN
            setter.ok = false
            provider.done(raw)
        }
    }
    function write(percent: int, request: string): void {
        next = { percent: Math.max(3, Math.min(100, Math.round(percent))), request: request }
        if (!busy) launch()
    }
    function launch(): void {
        if (next === null || busy) return
        const what = next
        next = null
        active = what.request
        busy = true
        setter.percent = what.percent
        if (!levelFile.put(what.percent)) ask()
    }
    // the level first, then that it was read, or the failure first.
    function wrote(request: string, percent: int, raw: real): void {
        const ok = !isNaN(raw)
        if (ok && source) source.adopt(raw)
        if (!ok && request !== "") failed(request, "driver")
        step({ kind: "wrote", hand: request !== "", percent: percent, ok: ok, level: ok ? Math.round(raw * 100 / levelMax) : level < 0 ? null : level })
        if (request === writing) writing = ""
        launch()
    }

    property var events: []
    property bool stepping: false
    function step(event: var, request = ""): void {
        events.push({ event: event, request: request })
        if (stepping) return
        stepping = true
        while (events.length > 0) {
            const e = events.shift()
            const out = Logic.ambientStep(machine, e.event)
            if (out.timer > 0) { wait.interval = out.timer; wait.restart() }
            else if (out.timer === 0) wait.stop()
            // the readback first: a failure's words are in it.
            machine = out.state
            if (out.failed !== "") failed(out.failed, "driver")
            if (out.save !== null && registry) registry.save("display", out.save)
            if (out.write !== null) write(out.write, e.request)
            if (sensors) sensors.want("light", machine.wanted)
        }
        stepping = false
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setAuto") { step({ kind: "enable", request: request, on: target }); return }
        if (op !== "setBrightness") return
        if (!source) { failed(request, "disappeared"); return }
        writing = request
        step({ kind: "hand", percent: target }, request)
    }
    function hold(key: string, on: bool): void { if (on && sensors) sensors.look() }

    Timer {
        id: wait
        onTriggered: provider.step({ kind: "timer" })
    }

    // each is heard a turn of the event loop later: what a step changes comes
    // back through these very bindings.
    readonly property int level: source && source.probed && source.hasBacklight ? source.readPercent : -1
    onLevelChanged: Qt.callLater(hearLevel)
    function hearLevel(): void { step({ kind: "level", percent: level < 0 ? null : level }) }
    readonly property string light: {
        const s = sensors ? sensors.state : Logic.sensorsInit
        return JSON.stringify({ kind: "sensor", status: s.status.light, note: s.note.light, lux: s.lux })
    }
    onLightChanged: Qt.callLater(hearLight)
    function hearLight(): void { if (restored) step(JSON.parse(light)) }
    // off, or not read yet: nobody would see it.
    readonly property bool panelOff: {
        const p = registry ? Logic.rotatePanel(registry.avail["displays"]) : ""
        return p === "off" || p === ""
    }
    onPanelOffChanged: Qt.callLater(hearPanel)
    function hearPanel(): void { step({ kind: "paused", paused: panelOff }) }

    readonly property bool ready: registry !== null && registry.savedReady
    onReadyChanged: Qt.callLater(restore)
    Component.onCompleted: Qt.callLater(restore)
    function restore(): void {
        if (!ready || restored) return
        hearPanel()
        hearLevel()
        step({ kind: "restore", saved: registry.saved("display") })
        restored = true
        hearLight()
    }

    // the curve, editable while auto-brightness is on.
    FileView {
        id: curveFile
        path: provider.machine.wanted ? Quickshell.shellPath("controlcenter/ambient.json") : ""
        watchChanges: true
        printErrors: false
        onFileChanged: curveSettle.restart()
        onLoaded: {
            const curve = Logic.ambientParse(text())
            if (curve !== null) provider.step({ kind: "curve", curve: curve })
            else console.warn("display: controlcenter/ambient.json isn't a curve, keeping the last one")
        }
        onLoadFailed: if (path !== "") console.warn("display: can't read controlcenter/ambient.json, keeping the last curve")
    }
    // editors save in bursts.
    Timer { id: curveSettle; interval: 150; onTriggered: curveFile.reload() }
}
