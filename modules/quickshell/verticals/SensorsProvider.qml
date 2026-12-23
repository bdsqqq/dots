// SensorsProvider.qml
// the one `monitor-sensor` process behind auto-rotate and auto-brightness:
// runs what sensors.ts sensorsStep decides, and decides nothing itself. it
// exists only while a control `want`s a sensor.
//
// not a vertical. RotateProvider.qml and DisplayProvider.qml read `state`.
//
// @prop driver - false: no process runs (fixtures)

import QtQuick
import Quickshell
import Quickshell.Io
import "Logic.js" as Logic

Scope {
    id: provider

    property bool driver: true
    property var state: Logic.sensorsInit

    // what arrives while one event is handled waits.
    property var events: []
    property bool stepping: false
    function step(event: var): void {
        events.push(event)
        if (stepping) return
        stepping = true
        while (events.length > 0) {
            const next = Logic.sensorsStep(state, events.shift())
            if (next.timer > 0) { wait.interval = next.timer; wait.restart() }
            else if (next.timer === 0) wait.stop()
            state = next.state
            // it holds nothing: the daemon lets go of the sensors when its bus name goes.
            if (next.kill && monitor.running) monitor.signal(9)
            if (next.start !== "") {
                monitor.gen = state.gen
                monitor.command = ["sh", "-c", "exec setpriv --pdeathsig KILL monitor-sensor " + next.start + " 2>&1"]
                monitor.running = true
            }
        }
        stepping = false
    }

    function want(sensor: string, on: bool): void {
        if (driver) step({ kind: "want", sensor: sensor, on: on })
    }

    Timer {
        id: wait
        onTriggered: provider.step({ kind: "timer" })
    }

    Process {
        id: monitor
        property int gen: 0
        stdout: SplitParser { onRead: line => provider.step({ kind: "line", gen: monitor.gen, line: line, at: Date.now() }) }
        // later: `running` can't be set from inside its own change. not
        // `exited`: one that couldn't be started never exits.
        onRunningChanged: if (!running) Qt.callLater(provider.step, { kind: "exit", gen: gen, at: Date.now() })
    }

    // what sensors there are, asked once, and again when a panel opens while
    // one is missing.
    function look(): void {
        if (driver && Logic.sensorsIncomplete(state) && !probe.running) probe.running = true
    }
    Process {
        id: probe
        property bool ok: false
        command: Logic.sensorsProbe
        stdout: StdioCollector { id: found }
        stderr: StdioCollector {}
        onStarted: ok = false
        onExited: code => ok = code === 0
        onRunningChanged: if (!running) provider.step({ kind: "probe", text: ok ? found.text : "" })
    }
    Component.onCompleted: look()
}
