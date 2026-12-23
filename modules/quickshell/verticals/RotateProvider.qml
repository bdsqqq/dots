// RotateProvider.qml
// the rotate vertical's provider: feeds rotate.ts rotateStep what the sensor,
// niri, the recorder and the displays say, and hands its answer to the displays queue
// (DisplaysProvider.qml autoTurn), which turns the panel.
//
// @prop registry - Registry.qml: sensors, niriState, the recorder's state, the
//   displays' provider and state

import QtQuick
import Quickshell
import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    property var machine: Logic.rotateInit
    property bool restored: false
    readonly property var sensors: registry?.sensors ?? null
    readonly property var displays: registry?.providers.displays ?? null
    readonly property string missing: sensors ? Logic.sensorMissing(sensors.state, "accel") : ""
    // as text: a new tilt that changes nothing to show is no news.
    readonly property string shown: restored ? JSON.stringify(Logic.rotateReadback(machine, missing)) : "null"
    readonly property var readback: JSON.parse(shown)
    signal failed(string request, string reason)

    property var asked: ({ on: false, to: null })
    property var events: []
    property bool stepping: false
    function step(event: var): void {
        events.push(event)
        drain()
    }
    function drain(): void {
        if (stepping || !ready) return
        stepping = true
        while (events.length > 0) {
            const next = Logic.rotateStep(machine, events.shift())
            if (next.timer > 0) { settle.interval = next.timer; settle.restart() }
            else if (next.timer === 0) settle.stop()
            // the readback first: a failure's words are in it.
            machine = next.state
            if (next.failed !== "") failed(next.failed, "driver")
            if (next.save !== null) registry.save("rotate", next.save)
            sensors.want("accel", machine.wanted)
            // what is still to be heard may take the turn back.
            if (events.length > 0) continue
            const ask = Logic.rotateAsk(machine)
            if (ask.on !== asked.on || ask.to !== asked.to) {
                asked = ask
                displays.autoTurn(ask.on, ask.to)
            }
        }
        stepping = false
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setEnabled") step({ kind: "enable", request: request, on: target })
    }
    function hold(key: string, on: bool): void { if (on) sensors.look() }

    Timer {
        id: settle
        onTriggered: {
            // news not heard yet may have started it over.
            provider.drain()
            if (!running) provider.step({ kind: "timer" })
        }
    }

    // each is heard a turn of the event loop later: what a step changes comes
    // back through these very bindings. a turn it takes back goes at once,
    // though: what the displays queue does next may be to run it.
    function hear(event: var): void {
        if (displays && asked.to !== null && Logic.rotateAsk(Logic.rotateStep(machine, event).state).to === null) {
            asked = { on: asked.on, to: null }
            displays.autoTurn(asked.on, null)
        }
        events.push(event)
        Qt.callLater(drain)
    }
    readonly property string accel: {
        const s = sensors ? sensors.state : Logic.sensorsInit
        return JSON.stringify({ kind: "sensor", status: s.status.accel, note: s.note.accel, orientation: s.orientation, tilt: s.tilt })
    }
    onAccelChanged: if (restored) hear(JSON.parse(accel))

    readonly property string holding: {
        const n = registry?.niriState ?? null
        if (n === null) return "wait"
        const screen = Quickshell.screens.find(s => s.name === n.focusedOutput) ?? null
        return Logic.rotateHold(n.ready, n.activeApp, n.fullscreenOn(screen), registry.avail["record"])
    }
    onHoldingChanged: if (restored) hear({ kind: "hold", hold: holding })
    readonly property string panel: registry ? Logic.rotatePanel(registry.avail["displays"]) : ""
    onPanelChanged: if (restored) hear({ kind: "panel", panel: panel })

    Connections {
        target: provider.displays
        ignoreUnknownSignals: true
        function onAutoNews(news) { provider.step({ kind: news }) }
    }

    readonly property bool ready: registry !== null && registry.savedReady && sensors !== null && displays !== null
    onReadyChanged: Qt.callLater(restore)
    Component.onCompleted: Qt.callLater(restore)
    function restore(): void {
        if (!ready || restored) return
        restored = true
        step({ kind: "hold", hold: holding })
        step({ kind: "panel", panel: panel })
        step({ kind: "restore", saved: registry.saved("rotate") })
        step(JSON.parse(accel))
    }
}
