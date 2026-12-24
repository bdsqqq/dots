// TailscaleProvider.qml
// the tailscale vertical's provider: runs what tailscale.ts tsStep decides, and
// decides nothing itself. three curls on tailscaled's socket: the event stream
// while a view or a request needs it, one read at a time, one change at a time.
//
// device names, ids and the login link pass through here: never log them.
//
// @prop registry - Registry.qml: other verticals' state and `invoke`

import QtQuick
import Quickshell
import Quickshell.Io
import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    property string socket: "/var/run/tailscale/tailscaled.sock"

    property var machine: Logic.tsInit
    // Only IPC reads the check time. A retry with the same answer should
    // advance it without invalidating every tile through Registry.avail.
    readonly property string snapshot: JSON.stringify(Logic.tsReadback(machine))
    property var readback: Logic.tsReadback(Logic.tsInit)
    onSnapshotChanged: {
        const next = JSON.parse(snapshot)
        if (JSON.stringify(Object.assign({}, readback, { at: next.at })) === snapshot)
            readback.at = next.at
        else
            readback = next
    }

    // events that arrive while one is handled (a request settling) wait.
    property var events: []
    property bool stepping: false
    function step(event: var): void {
        events.push(event)
        if (stepping) return
        stepping = true
        while (events.length > 0) {
            const next = Logic.tsStep(machine, events.shift())
            machine = next.state
            // after the readback, which says why.
            if (next.failed !== null) failed(next.failed.request, next.failed.reason)
            if (next.timer > 0) { wait.interval = next.timer; wait.restart() }
            else if (next.timer === 0) wait.stop()
            if (next.write !== null) writer.send(next.write.request, next.write.body)
            stream.follow()
            reader.follow()
            writer.follow()
        }
        stepping = false
    }

    property var holds: ({})
    function hold(key: string, on: bool): void {
        const next = Object.assign({}, holds)
        if (on) next[key] = true
        else delete next[key]
        holds = next
        const keys = Object.keys(next)
        step({ kind: "hold", on: keys.length > 0, calm: Logic.watchTiles(keys) })
    }
    function refresh(): void { step({ kind: "peek" }) }
    function dispatch(request: string, op: string, target: var): void {
        step({ kind: "request", request: request, op: op, value: target })
    }
    function settled(request: string): void { step({ kind: "settled", request: request }) }

    Timer {
        id: wait
        onTriggered: provider.step({ kind: "timer" })
    }

    Process {
        id: stream
        property int number: 0
        function follow(): void {
            const n = provider.machine.stream
            if (running) {
                if (number !== n) running = false
            } else if (n !== 0) {
                number = n
                command = Logic.tsWatchCommand(provider.socket, Logic.watchCalm(provider.machine))
                running = true
            }
        }
        stdout: SplitParser {
            onRead: line => provider.step({ kind: "line", stream: stream.number, news: Logic.tsNews(line), at: Date.now() })
        }
        // not `exited`: one that couldn't be started never exits.
        onRunningChanged: if (!running) provider.step({ kind: "ended", stream: number })
    }

    Process {
        id: reader
        property int ask: 0
        property int code: -1
        // one that nobody waits for any more is ended; the next starts when it's gone.
        function follow(): void {
            const n = provider.machine.ask
            if (running) {
                if (ask !== n) running = false
                return
            }
            if (n === 0 || ask === n) return
            ask = n
            code = -1
            command = Logic.tsReadCommand(provider.socket)
            running = true
        }
        stdout: StdioCollector { id: answer }
        onExited: (code, status) => reader.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            if (ask !== provider.machine.ask) follow()
            else provider.step({ kind: "reply", ask: ask, down: Logic.tsDown(code), text: code === 0 ? answer.text : "", at: Date.now() })
        }
    }

    // it ends with its request.
    Process {
        id: writer
        property string request: ""
        property var next: null
        property string body: ""
        property int code: -1
        command: Logic.tsWriteCommand(provider.socket)
        function send(id: string, body: string): void {
            next = { request: id, body: body }
            if (!running) launch()
        }
        function follow(): void {
            if (running && request !== provider.machine.write) running = false
        }
        function launch(): void {
            request = next.request
            body = next.body
            next = null
            if (request !== provider.machine.write) return
            code = -1
            stdinEnabled = true
            running = true
        }
        // closing stdin ends the body.
        onStarted: { write(body); stdinEnabled = false }
        stdout: StdioCollector { id: status }
        onExited: (code, status) => writer.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            if (next !== null) launch()
            else provider.step({ kind: "wrote", request: request, status: Logic.tsWrote(code, status.text) })
        }
    }
}
