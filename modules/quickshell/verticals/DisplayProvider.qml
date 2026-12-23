// DisplayProvider.qml
// the display vertical's provider (verticals/display.ts): reads an attached
// BrightnessModule's sysfs level (`readPercent`, inotify-driven) and writes
// with brightnessctl. it is the control center's only brightness writer: the
// slider's levels and auto-brightness's steps both go through `write`, one at
// a time, and ambient.ts ambientStep decides the latter. the readback is the
// real read, never the slider's optimistic `brightness`. the percent is a
// parsed, bounded integer: nothing a caller typed reaches the command line as
// text.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: null (loading: no module, not probed, or not read yet)
//           | { backend: false }                 no backlight
//           | { backend: true, percent: int, auto }    last sysfs read, 0..100;
//             auto: ambient.ts ambientReadback, null without a light sensor
//   dispatch(request, "setBrightness", percent: int 3..100)
//   dispatch(request, "setAuto", on: bool)
//   failed(request, reason)                       "driver" (brightnessctl exit ≠ 0; the sensor)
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
    // a level written again reads the same: this makes that a new reading.
    property int written: 0
    readonly property var readback: {
        void written
        const m = source
        if (!m || !m.probed) return null
        if (!m.hasBacklight) return { backend: false }
        return m.readPercent >= 0 ? { backend: true, percent: m.readPercent, auto: auto } : null
    }
    signal failed(string request, string reason)

    // ---- the writer. a level by hand has the request it settles; a newer
    // level replaces the one waiting.
    property string active: ""
    property var next: null
    Process {
        id: setter
        property int percent: 50
        property bool ok: false
        command: ["brightnessctl", "set", percent + "%"]
        onStarted: ok = false
        onExited: function(code) { ok = code === 0 }
        // not onExited: a binary that can't start never exits.
        onRunningChanged: {
            if (running) return
            const request = provider.active
            const ok = setter.ok
            setter.ok = false
            provider.active = ""
            Qt.callLater(provider.wrote, request, ok)
        }
    }
    function write(percent: int, request: string): void {
        next = { percent: Math.max(3, Math.min(100, Math.round(percent))), request: request }
        if (!setter.running) launch()
    }
    function launch(): void {
        if (next === null || setter.running) return
        const what = next
        next = null
        active = what.request
        setter.percent = what.percent
        setter.running = true
    }
    function wrote(request: string, ok: bool): void {
        if (request !== "") {
            if (ok) written += 1
            else failed(request, "driver")
        }
        step({ kind: "wrote", hand: request !== "", ok: ok })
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
