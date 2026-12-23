// WakeGate.qml
// the shell's end of the wake gate: after an accidental wake the screens stay
// black until one button is pressed three times. `quickshell-wake`
// (verticals/wake-gate.c) does all of that by itself, black included; it is
// asked nothing here but to turn the screens off, and told one thing: whether
// a critical notification is up, which is never covered. no answer counts as
// a shell in trouble, and wakes normally.
//
// it blocks on logind for as long as the shell runs. our pipe closing ends it.
//
// `qs ipc call wake dark`: every screen off, and a touch asks first
// instead of lighting the desktop. the launcher and the displays card use it.
//
// @prop server - the NotificationServer

import Quickshell
import Quickshell.Io
import Quickshell.Services.Notifications
import QtQuick

Scope {
    id: gate

    property var server: null
    // the helper holds its lock and listens.
    property bool ready: false
    // it turned the screens off at least once: they aren't left to it.
    property bool dimmed: false
    property int failures: 0
    readonly property bool critical: {
        const list = server?.trackedNotifications?.values ?? []
        for (let i = 0; i < list.length; i++) if (list[i].urgency === NotificationUrgency.Critical) return true
        return false
    }
    onCriticalChanged: tell()

    function tell(): void {
        if (ready) helper.write("critical " + (critical ? 1 : 0) + "\n")
    }

    function monitors(on: bool): void {
        Quickshell.execDetached(["niri", "msg", "action", on ? "power-on-monitors" : "power-off-monitors"])
    }

    function heard(line: string): void {
        if (line === "ready") {
            ready = true
            failures = 0
            tell()
        } else if (line === "state") {
            tell()
        }
    }

    function ended(): void {
        ready = false
        if (dimmed) monitors(true)
        dimmed = false
        if (++failures < 5) {
            restarter.interval = 1000 * Math.pow(2, failures)
            restarter.restart()
        }
    }

    function dark(): void {
        if (!ready) {
            monitors(false)
            return
        }
        dimmed = true
        helper.write("dark\n")
    }

    Timer { id: restarter; onTriggered: helper.running = true }

    Process {
        id: helper
        running: true
        stdinEnabled: true
        command: ["quickshell-wake"]
        stdout: SplitParser { onRead: line => gate.heard(line) }
        stderr: SplitParser { onRead: line => console.info(line) }
        // not onExited: a binary that can't start never exits.
        onRunningChanged: if (!running) gate.ended()
    }

    IpcHandler {
        target: "wake"

        function dark(): void {
            gate.dark()
        }

        function read(): string {
            return JSON.stringify({ ready: gate.ready, critical: gate.critical })
        }
    }
}
