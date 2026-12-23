// RecordProvider.qml
// the record vertical's provider (record.ts), over `cleanshot-niri
// record-output <name> [--sound]`, `record-stop` and `record-state`
// (modules/niri). a recording is one systemd user unit, screen-recording,
// whoever started it; it doesn't run under this shell, so it outlives a
// restart, and the next shell finds it with its first look.
//
// nothing polls. the unit touches one file whenever its state may have
// changed; FileView's inotify sees that, and `state` asks systemd. the file
// holds nothing: what is shown always comes from the unit.
//
// the unit announces a recording that ended by itself. this announces what
// this shell asked for: a file saved, a start or a stop that failed.
//
// @prop registry - Registry.qml: niri's focused output, the displays' names,
//   and what's saved ({ sound })
// readback: record.ts RecordReadback, null until systemd was asked
// dispatch(request, "setRecording", { on, output, sound }) |
//   ("stopRecording", { on: false }) | ("setSound", on)
// failed(request, "driver")

import QtQuick
import Quickshell
import Quickshell.Io

import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    // null until looked for.
    property var backend: null
    // record.ts recordSeen's, null before the first answer.
    property var seen: null
    // the requests in flight, "" for none. a stop takes a start's place.
    property string starting: ""
    property string stopping: ""

    // never guess whose picture to take: the focused output, or the only one.
    readonly property string output: {
        const names = Quickshell.screens.map(s => s.name)
        const focus = registry ? registry.focusedOutput : ""
        if (names.indexOf(focus) >= 0) return focus
        return names.length === 1 ? names[0] : ""
    }
    // later, not a binding: the registry's lists change with every readback,
    // this one's too.
    property var labels: ({})
    readonly property var displays: registry ? registry.displaysList : null
    onDisplaysChanged: Qt.callLater(relabel)
    function relabel(): void {
        const out = {}
        for (const o of displays ?? []) out[o.output] = o.label
        if (JSON.stringify(out) !== JSON.stringify(labels)) labels = out
    }
    readonly property var readback: backend === null || (backend && seen === null) || !registry || !registry.savedReady ? null : ({
        backend: backend,
        seen: seen,
        asked: stopping !== "" ? "stop" : starting !== "" ? "start" : "",
        output: output,
        labels: labels,
        sound: registry.saved("record").sound !== false
    })

    function dispatch(request: string, op: string, target: var): void {
        if (op === "setSound") { registry.save("record", { sound: target === true }); return }
        if (op !== "setRecording" && op !== "stopRecording") return
        if (target.on) {
            // an earlier press is still finishing.
            if (starter.running || stopper.running) { failed(request, "driver"); return }
            starting = request
            starter.command = ["cleanshot-niri", "record-output", target.output].concat(target.sound ? ["--sound"] : [])
            starter.running = true
        } else {
            stopping = request
            starting = ""
            stopper.path = ""
            stopper.running = true
        }
    }

    function notify(title: string, body: string): void {
        Quickshell.execDetached(["notify-send", "--app-name=Screen Recording", "--", title, body])
    }
    function fail(request: string, title: string, why: string): void {
        console.warn("record: " + title + ": " + why.trim())
        failed(request, "driver")
        notify(title, "")
    }

    // ---- what is recording?
    property bool again: false
    property bool watching: false
    function look(): void {
        if (state.running) { again = true; return }
        again = false
        state.running = true
    }
    Component.onCompleted: look()

    Process {
        id: state
        command: ["sh", "-c", "command -v cleanshot-niri >/dev/null || exit 127; exec cleanshot-niri record-state"]
        stdout: StdioCollector { id: stateText }
        onExited: code => {
            if (code === 127) { provider.backend = false; return }
            const got = code === 0 ? Logic.recordSeen(stateText.text) : null
            if (got === null) {
                // unknown, so never "off": loading, or what was last seen.
                console.warn("record: can't tell whether something records: " + code)
            } else {
                provider.seen = got
                provider.backend = true
                provider.settle()
            }
            if (!provider.watching) {
                provider.watching = true
                // the file exists from the first answer on. what happened
                // between that and the watch, a second look finds.
                changed.path = Quickshell.env("XDG_RUNTIME_DIR") + "/cleanshot-niri/changed"
                provider.again = true
            }
            if (provider.again) Qt.callLater(provider.look)
        }
    }
    FileView {
        id: changed
        preload: false
        printErrors: false
        watchChanges: true
        onFileChanged: provider.look()
    }

    // after a look: is what was asked for there? while a script still runs,
    // its exit looks again; with another look due, this one may be too old.
    function settle(): void {
        if (again) return
        if (starting !== "" && !starter.running) {
            const request = starting
            starting = ""
            if (seen.phase === "off") fail(request, "Recording failed", "it ended right after it started")
        }
        if (stopping !== "" && !starter.running && !stopper.running) stopping = ""
    }

    // ---- start and stop
    Process {
        id: starter
        stderr: StdioCollector { id: startError }
        onExited: code => {
            // stopped meanwhile. that stop may have come before there was a
            // unit to stop, so it goes again now that there is one, or none.
            if (provider.stopping !== "") {
                if (!stopper.running) Qt.callLater(stopper.go)
                return
            }
            if (code !== 0 && provider.starting !== "") {
                const request = provider.starting
                provider.starting = ""
                // 75: the keybind called it off.
                if (code === 75) provider.failed(request, "replaced")
                else provider.fail(request, "Recording failed", startError.text)
            }
            provider.look()
        }
    }
    Process {
        id: stopper
        property string path: ""
        function go(): void { running = true }
        command: ["cleanshot-niri", "record-stop"]
        stdout: StdioCollector { id: stopped }
        stderr: StdioCollector { id: stopError }
        onExited: code => {
            if (stopped.text.trim() !== "") path = stopped.text.trim()
            if (code !== 0) {
                const request = provider.stopping
                provider.stopping = ""
                provider.fail(request, "Recording failed", stopError.text)
            } else if (starter.running) {
                return // the start's exit runs this again.
            } else if (path !== "") {
                provider.notify("Recording saved", path.slice(path.lastIndexOf("/") + 1))
            }
            provider.look()
        }
    }
}
