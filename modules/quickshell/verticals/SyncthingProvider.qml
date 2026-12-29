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
    // Only IPC reads the check time. A retry with the same answer should
    // advance it without invalidating every tile through Registry.avail.
    readonly property string snapshot: JSON.stringify(Logic.stReadback(machine))
    property var readback: Logic.stReadback(Logic.stInit)
    onSnapshotChanged: {
        const next = JSON.parse(snapshot)
        if (JSON.stringify(Object.assign({}, readback, { at: next.at })) === snapshot)
            readback.at = next.at
        else
            readback = next
    }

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
            wait.apply(next)
            if (next.write !== null) writer.send(next.write.request, next.write.body)
            poll.follow()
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

    WatchWait {
        id: wait
        onTriggered: provider.step({ kind: "timer" })
    }

    // ---- the key. looked up again for every curl, so that none goes out by
    // settings that are over. `to`: what the last look found, null for no access.
    property var to: null
    property bool found: false
    FileView {
        id: config
        path: (Quickshell.env("XDG_CONFIG_HOME") || Quickshell.env("HOME") + "/.config") + "/syncthing/config.xml"
        preload: false
        // blockLoading isn't enough: after a reload it hands out the old text.
        blockAllReads: true
        printErrors: false
        onLoaded: provider.found = true
    }
    function access(): bool {
        found = false
        config.reload()
        const text = config.text()
        to = found ? Logic.stConfig(text) : null
        return to !== null
    }

    // what curl should do goes in on stdin, which closing ends. nothing for one
    // that is over before it began: curl then asks nobody.
    function tell(curl: var, wanted: bool, method: string, paths: var, seconds: real): void {
        if (wanted && to !== null) curl.write(Logic.stRequest(to, method, paths, seconds))
        curl.stdinEnabled = false
    }

    // one long poll after another, all of one stream.
    Process {
        id: poll
        property int number: 0
        property var cursor: Logic.stFirst
        property var paths: []
        property real seconds: 0
        property int code: -1
        command: Logic.stCurl
        function follow(): void {
            const n = provider.machine.stream
            if (number !== n) gap.stop()
            if (running) {
                if (number !== n) running = false
            } else if (n !== 0 && number !== n) {
                number = n
                cursor = Logic.stFirst
                if (!go()) provider.step({ kind: "ended", stream: n })
            }
        }
        function go(): bool {
            if (!provider.access()) return false
            const calm = Logic.watchCalm(provider.machine)
            paths = Logic.stPoll(cursor.since, calm)
            seconds = Logic.stPollSecondsMost(calm)
            code = -1
            stdinEnabled = true
            running = true
            return true
        }
        stdout: StdioCollector { id: happened }
        onStarted: provider.tell(poll, number === provider.machine.stream, "GET", paths, seconds)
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
            // a sync in progress has news all the time, a tile at rest hears of it
            // now and then: its events wait for the next poll.
            if (got.news && Logic.watchCalm(provider.machine)) {
                gap.restart()
                provider.step({ kind: "line", stream: mine, news: true, at: Date.now() })
            } else if (go()) provider.step({ kind: "line", stream: mine, news: got.news, at: Date.now() })
            else provider.step({ kind: "ended", stream: mine })
        }
    }

    Timer {
        id: gap
        interval: Logic.stCalmGapMs
        onTriggered: if (!poll.go()) provider.step({ kind: "ended", stream: poll.number })
    }

    // a read: what stPaths asks for, until it asks for nothing or nobody waits
    // for it any more. the next starts when that one is gone.
    Process {
        id: reader
        property int ask: 0
        // the settings that `parts` came by.
        property string by: ""
        property var parts: ({})
        property var paths: []
        // the folders of the last read, by the same settings: asked for along
        // with the list of them, which takes one curl instead of two. the last
        // `guessed` of `paths`; one that answers no is no failure:
        // it's asked again if it is still listed.
        property var known: []
        property int guessed: 0
        property int code: -1
        command: Logic.stCurl
        function follow(): void {
            const n = provider.machine.ask
            if (running) {
                if (ask !== n) running = false
            } else if (n !== 0 && ask !== n) {
                ask = n
                parts = {}
                gather()
            }
        }
        function gather(): void {
            if (!provider.access()) { reply("refused", ""); return }
            const now = JSON.stringify(provider.to)
            // half from one Syncthing and half from another is no state.
            if (by !== now) { by = now; parts = {}; known = [] }
            const fresh = Object.keys(parts).length === 0
            const need = Logic.stPaths(parts)
            if (need.length === 0) { known = Logic.stFolderPaths(parts); reply("", JSON.stringify(parts)); return }
            guessed = fresh ? known.length : 0
            paths = fresh ? need.concat(known) : need
            code = -1
            stdinEnabled = true
            running = true
        }
        function reply(down: string, text: string): void {
            parts = {}
            provider.step({ kind: "reply", ask: ask, down: down, text: text, at: Date.now() })
        }
        stdout: StdioCollector { id: answer }
        onStarted: provider.tell(reader, ask === provider.machine.ask, "GET", paths, Logic.stReadSeconds)
        onExited: (code, status) => reader.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            if (ask !== provider.machine.ask) { follow(); return }
            const answers = code === 0 ? Logic.stAnswers(answer.text) : []
            const gone = answers.map((a, i) => i >= paths.length - guessed && [200, 401, 403].indexOf(a.status) < 0)
            const down = Logic.stDown(code, answers.filter((a, i) => !gone[i]), paths.length - gone.filter(g => g).length)
            // the guess may be why: the next read does without.
            if (down !== "") { known = []; reply(down, ""); return }
            paths.forEach((path, i) => { if (!gone[i]) parts[path] = answers[i].body })
            gather()
        }
    }

    // a change. it ends with its request: a scan goes on in the daemon anyway.
    Process {
        id: writer
        property string request: ""
        property var next: null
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
            if (!provider.access()) { provider.step({ kind: "wrote", request: request, status: 403 }); return }
            code = -1
            stdinEnabled = true
            running = true
        }
        stdout: StdioCollector { id: written }
        onStarted: provider.tell(writer, request === provider.machine.write, "POST", change.paths, change.seconds)
        onExited: (code, status) => writer.code = status === 0 ? code : -1
        onRunningChanged: {
            if (running) return
            if (next !== null) { launch(); return }
            const answers = code === 0 ? Logic.stAnswers(written.text) : []
            provider.step({ kind: "wrote", request: request, status: Logic.stWrote(code, answers, change.paths.length) })
        }
    }
}
