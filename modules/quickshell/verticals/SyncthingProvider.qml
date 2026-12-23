// SyncthingProvider.qml
// the syncthing vertical's provider: runs what syncthing.ts stStep decides, and
// decides nothing itself. three curls: a chain of long polls while a view or a
// request needs it, one read (several GETs) at a time, one change at a time.
//
// the api key is read from Syncthing's own config.xml and leaves this file only
// on curl's stdin, for this device (`stConfig`). never log it, an answer, or a
// url, or put one in an argv: folder ids and names are in those.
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

    property var machine: Logic.stInit
    // as text, which notifies only when it differs: an empty poll changes nothing.
    readonly property string snapshot: JSON.stringify(Logic.stReadback(machine))
    readonly property var readback: JSON.parse(snapshot)

    // events that arrive while one is handled (a request settling, a read
    // that fails at once) wait. not Qt.callLater: it keeps only the last of several.
    property var events: []
    property bool stepping: false
    function step(event: var): void {
        events.push(event)
        if (stepping) return
        stepping = true
        while (events.length > 0) {
            const next = Logic.stStep(machine, events.shift())
            machine = next.state
            // after the readback, which says why.
            if (next.failed !== null) failed(next.failed.request, next.failed.reason)
            if (next.timer > 0) { wait.interval = next.timer; wait.restart() }
            else if (next.timer === 0) wait.stop()
            if (next.read !== 0) reader.make(next.read)
            if (next.write !== null) writer.send(next.write.request, next.write.body)
            poll.follow()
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
        step({ kind: "hold", on: Object.keys(next).length > 0 })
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

    // ---- the key. looked up again for every read, so a new one counts at once.
    FileView {
        id: config
        path: (Quickshell.env("XDG_CONFIG_HOME") || Quickshell.env("HOME") + "/.config") + "/syncthing/config.xml"
        preload: false
        blockLoading: true
        printErrors: false
    }
    function access(): var {
        config.reload()
        return Logic.stConfig(config.text() || "")
    }

    // what curl should do goes in on stdin, which closing ends.
    function tell(curl: var, text: string): void {
        curl.write(text)
        curl.stdinEnabled = false
    }

    // one long poll after another, all of one stream.
    Process {
        id: poll
        property int number: 0
        property var cursor: Logic.stFirst
        property var paths: []
        property var to: null
        property int code: -1
        command: Logic.stCurl
        function follow(): void {
            const n = provider.machine.stream
            if (running) {
                if (number !== n) running = false
            } else if (n !== 0 && number !== n) {
                number = n
                cursor = Logic.stFirst
                to = provider.access()
                if (to) go()
                else provider.step({ kind: "ended", stream: n })
            }
        }
        function go(): void {
            paths = Logic.stPoll(cursor.since)
            code = -1
            stdinEnabled = true
            running = true
        }
        stdout: StdioCollector { id: happened }
        onStarted: provider.tell(poll, Logic.stRequest(to, "GET", paths, Logic.stWaitSeconds))
        onExited: (code, status) => poll.code = status === 0 ? code : -1
        // not `exited`: one that couldn't be started never exits.
        onRunningChanged: {
            if (running) return
            const mine = number
            if (mine !== provider.machine.stream) { follow(); return }
            const answers = code === 0 ? Logic.stAnswers(happened.text) : []
            const got = Logic.stDown(code, answers, paths.length) === "" ? Logic.stEvents(answers.map(a => a.body), cursor) : null
            if (got === null) { provider.step({ kind: "ended", stream: mine }); return }
            cursor = got
            go()
            provider.step({ kind: "line", stream: mine, news: got.news, at: Date.now() })
        }
    }

    // a read: what stPaths asks for, until it asks for nothing.
    Process {
        id: reader
        property int ask: 0
        property var to: null
        property var parts: ({})
        property var paths: []
        property int code: -1
        command: Logic.stCurl
        function make(n: int): void {
            ask = n
            parts = {}
            to = provider.access()
            if (to) gather()
            else reply("refused", "")
        }
        function gather(): void {
            paths = Logic.stPaths(parts)
            if (paths.length === 0) { reply("", JSON.stringify(parts)); return }
            code = -1
            stdinEnabled = true
            running = true
        }
        function reply(down: string, text: string): void {
            parts = {}
            provider.step({ kind: "reply", ask: ask, down: down, text: text, at: Date.now() })
        }
        stdout: StdioCollector { id: answer }
        onStarted: provider.tell(reader, Logic.stRequest(to, "GET", paths, Logic.stReadSeconds))
        onExited: (code, status) => reader.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            const answers = code === 0 ? Logic.stAnswers(answer.text) : []
            const down = Logic.stDown(code, answers, paths.length)
            if (down !== "") { reply(down, ""); return }
            paths.forEach((path, i) => parts[path] = answers[i].body)
            gather()
        }
    }

    // a change. it ends with its request: a scan goes on in the daemon anyway.
    Process {
        id: writer
        property string request: ""
        property var next: null
        property var to: null
        property var change: null
        property int code: -1
        command: Logic.stCurl
        function send(id: string, body: string): void {
            next = { request: id, change: JSON.parse(body) }
            if (!running) launch()
        }
        function follow(): void {
            if (running && request !== provider.machine.write) running = false
        }
        function launch(): void {
            request = next.request
            change = next.change
            next = null
            if (request !== provider.machine.write) return
            to = provider.access()
            if (!to) { provider.step({ kind: "wrote", request: request, status: 403 }); return }
            code = -1
            stdinEnabled = true
            running = true
        }
        stdout: StdioCollector { id: written }
        onStarted: provider.tell(writer, Logic.stRequest(to, "POST", change.paths, change.seconds))
        onExited: (code, status) => writer.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            if (next !== null) { launch(); return }
            const answers = code === 0 ? Logic.stAnswers(written.text) : []
            const down = Logic.stDown(code, answers, change.paths.length)
            provider.step({ kind: "wrote", request: request, status: down === "" ? 200 : down === "refused" ? 403 : 0 })
        }
    }
}
