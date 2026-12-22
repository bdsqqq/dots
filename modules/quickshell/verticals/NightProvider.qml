// NightProvider.qml
// the night vertical's provider: runs what night.ts nightStep decides, and
// decides nothing itself. off, no process exists; stopping the relay is what
// gives the displays their own colors back.
//
// the relay dies with the shell however the shell goes (pdeathsig), so a crash
// can't leave a tint nobody owns; the next shell starts it again if it was on.
//
// @prop registry - Registry.qml: `saved` / `save`

import QtQuick
import Quickshell
import Quickshell.Io
import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    property var machine: Logic.nightInit
    property bool restored: false
    readonly property var readback: restored ? Logic.nightReadback(machine) : null
    signal failed(string request, string reason)

    // events that arrive while one is handled (a process starting or ending) wait.
    property var events: []
    property bool stepping: false
    function step(event: var): void {
        events.push(event)
        if (stepping) return
        stepping = true
        while (events.length > 0) {
            const next = Logic.nightStep(machine, events.shift())
            // the failure first: the readback that follows says why.
            if (next.failed !== "") failed(next.failed, "driver")
            machine = next.state
            if (next.timer > 0) { wait.interval = next.timer; wait.restart() }
            else if (next.timer === 0) wait.stop()
            if (next.save !== null) registry.save("night", next.save)
            if (relay.running !== next.run) relay.running = next.run
            if (next.apply > 0) setter.set(next.apply)
        }
        stepping = false
    }

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setEnabled") step({ kind: "enable", request: request, on: target })
        else if (op === "setWarmth") step({ kind: "warm", request: request, percent: target })
    }

    // connectors with a screen; Qt's stand-in for "none" has no name.
    readonly property var screens: Quickshell.screens.map(s => s.name).filter(n => n !== "")
    onScreensChanged: if (restored) step({ kind: "screens", names: screens })

    readonly property bool ready: registry !== null && registry.savedReady
    onReadyChanged: restore()
    Component.onCompleted: restore()
    function restore(): void {
        if (!ready || restored) return
        step({ kind: "screens", names: screens })
        step({ kind: "restore", saved: registry.saved("night") })
        restored = true
    }

    Timer {
        id: wait
        onTriggered: provider.step({ kind: "timer" })
    }

    // both streams in one, so what it says stays in order.
    Process {
        id: relay
        command: ["sh", "-c", "exec setpriv --pdeathsig TERM wl-gammarelay-rs watch 'T{t}' 2>&1"]
        stdout: SplitParser { onRead: line => provider.step({ kind: "line", line: line }) }
        onExited: provider.step({ kind: "exit" })
    }

    // set, then read: the relay signals a new temperature even when no display took it.
    Process {
        id: setter
        property int kelvin: 0
        property int queued: 0
        property bool heard: false
        function set(k: int): void {
            queued = k
            if (!running) next()
        }
        function next(): void {
            kelvin = queued
            queued = 0
            heard = false
            running = true
        }
        // the output's end and the process's come in either order.
        function done(): void {
            if (running || !heard) return
            heard = false
            const got = /^q (\d+)\s*$/.exec(reply.text)
            if (queued > 0) next()
            else provider.step({ kind: "read", kelvin: got ? Number(got[1]) : 0 })
        }
        command: ["sh", "-c",
            "busctl --user --timeout=2 set-property rs.wl-gammarelay / rs.wl.gammarelay Temperature q \"$1\" && "
            + "busctl --user --timeout=2 get-property rs.wl-gammarelay / rs.wl.gammarelay Temperature", "sh", String(kelvin)]
        stdout: StdioCollector {
            id: reply
            onStreamFinished: { setter.heard = true; setter.done() }
        }
        onRunningChanged: done()
    }
}
