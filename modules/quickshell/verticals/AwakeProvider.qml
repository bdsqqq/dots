// AwakeProvider.qml
// the awake vertical's provider (awake.ts). one helper, `quickshell-awake`
// (awake-hold.c), holds both locks and the time limit while keep awake is on;
// off, nothing runs. it exits when either lock is refused or lost, when the
// time comes, and when our pipe closes, so nothing outlives the shell.
// nothing is saved: a restarted shell starts off.
//
// `on` is what the helper confirmed, never what was asked for.
//
// @prop registry - Registry.qml: other verticals' state and `invoke`

import QtQuick
import Quickshell
import Quickshell.Io

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    // what was asked for, and what the helper confirmed. each is replaced
    // whole, so a readback never mixes two requests.
    readonly property var nothing: ({ on: false, minutes: 0, until: 0, by: "" })
    property var ask: nothing
    property var held: nothing
    property bool stopping: false
    property bool expired: false
    property bool lost: false

    readonly property var readback: ({ on: held.on, holding: helper.running, minutes: held.minutes, until: held.until, by: held.by, lost: lost })

    function dispatch(request: string, op: string, target: var): void {
        lost = false
        if (op === "setEnabled" && !target) {
            release()
            return
        }
        const minutes = op === "setFor" ? target : 0
        ask = { on: true, minutes: minutes, until: minutes > 0 ? Date.now() + minutes * 60000 : 0, by: request }
        if (!helper.running) helper.running = true
        else if (!stopping) tell()
    }

    // a request that ended unconfirmed (a timeout) leaves nothing held.
    function settled(request: string): void {
        if (request === ask.by && held.by !== request) release()
    }

    function tell(): void {
        helper.write(ask.until + "\n")
    }

    function release(): void {
        ask = nothing
        held = nothing
        if (helper.running) {
            stopping = true
            helper.running = false
        }
    }

    Process {
        id: helper
        stdinEnabled: true
        command: ["quickshell-awake"]
        stdout: SplitParser {
            onRead: line => {
                if (!provider.stopping && provider.ask.on && line === "held " + provider.ask.until) provider.held = provider.ask
            }
        }
        stderr: SplitParser { onRead: line => console.warn(line) }
        onExited: (code, status) => provider.expired = code === 0 && status === 0
        // not onExited: a binary that can't start never exits.
        onRunningChanged: {
            if (running) {
                if (!provider.stopping) provider.tell()
                return
            }
            const over = provider.expired
            const asked = provider.stopping
            provider.expired = false
            provider.stopping = false
            if (!provider.ask.on) return
            const request = provider.ask.by
            // asked for again while the last one was still ending.
            if (asked || (over && provider.held.by !== request)) {
                provider.held = provider.nothing
                running = true
                return
            }
            provider.lost = !over
            provider.release()
            if (!over) provider.failed(request, "driver")
        }
    }
}
