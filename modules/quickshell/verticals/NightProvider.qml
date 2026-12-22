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
            if (next.run && !relay.running) relay.gen = machine.gen
            if (relay.running !== next.run) relay.running = next.run
            // only ever our own child: `signal` goes to the pid this Process started.
            if (next.kill && relay.running) relay.signal(9)
            if (next.call !== null) call.make(next.call)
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
        property int gen: 0
        command: ["sh", "-c", "exec setpriv --pdeathsig TERM wl-gammarelay-rs watch 'T{t}' 2>&1"]
        stdout: SplitParser { onRead: line => provider.step({ kind: "line", gen: relay.gen, line: line }) }
        // not `exited`: one that couldn't be started never exits.
        onRunningChanged: if (!running) provider.step({ kind: "exit", gen: relay.gen })
    }

    // one bus call at a time; a newer one replaces the one waiting, and one the
    // machine no longer waits for is never made.
    Process {
        id: call
        property int ask: 0
        property var next: null
        property string said: ""
        function make(what: var): void {
            next = what
            if (!running) launch()
        }
        function launch(): void {
            const what = next
            next = null
            if (what === null || what.ask !== provider.machine.ask) return
            ask = what.ask
            said = ""
            command = what.bus === ""
                ? ["sh", "-c", "own=$(busctl --user --timeout=2 call org.freedesktop.DBus / org.freedesktop.DBus GetNameOwner s rs.wl-gammarelay) && "
                    + "id=${own#*\"} && echo \"$own\" && "
                    + "busctl --user --timeout=2 call org.freedesktop.DBus / org.freedesktop.DBus GetConnectionUnixProcessID s \"${id%\\\"}\""]
                // set, then read: the relay signals a new temperature even when no display took it.
                : ["sh", "-c", "busctl --user --timeout=2 set-property \"$1\" / rs.wl.gammarelay Temperature q \"$2\" && "
                    + "busctl --user --timeout=2 get-property \"$1\" / rs.wl.gammarelay Temperature", "sh", what.bus, String(what.kelvin)]
            running = true
        }
        stdout: StdioCollector { id: reply }
        onExited: said = reply.text
        onRunningChanged: {
            if (running) return
            provider.step({ kind: "reply", ask: ask, text: said, child: relay.processId || 0 })
            if (!running) launch()
        }
    }
}
