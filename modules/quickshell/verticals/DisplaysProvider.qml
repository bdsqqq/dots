// DisplaysProvider.qml
// the displays vertical's provider (verticals/displays.ts): niri's outputs,
// the remembered per-monitor rules, and the revert prompt's clock.
//
// reads: `niri msg --json outputs` once at start, after every write it runs,
// and when udev reports a drm change (`udevadm monitor --udev
// --subsystem-match=drm`; niri's event stream has no output events). udev
// sends bursts, so reads wait for a short single-shot quiet period, only
// while events arrive. nothing runs while nothing changes.
//
// writes: `niri msg output <name> …` from resolved steps (displays.ts
// stepArgv), one at a time, then one reread. niri keeps these until its
// config changes that output's block. the rules file
// (controlcenter/displays.json, beside layout.json in the live checkout) is
// written whole with FileView and read back the same way; settle compares
// the text.
//
// on its own, after each read (displays.ts hotplugSteps): a newly seen
// monitor with a rule gets its mode/scale/orientation and turns the panel
// off if asked; no external left and the panel off turns the panel back on
// at its last orientation (also at start: a failsafe). then outputs are
// placed side by side. kept changes to a remembered monitor update its rule.
//
// revert: an accepted orientation/scale/mode change, or the panel going off,
// opens `revert` (displays.ts revertFor). keep() closes it; revertNow() or
// its 15 s deadline runs the undo through the registry, with the same checks
// as a tap. the deadline is one single-shot timer, only while it's open.
//
// provider contract (Registry.qml):
//   readback: null | { backend: false, error } | { backend: true, outputs, rules }
//   begin(request, op, input, target, before) → dispatch + revert
//   failed(request, reason)
//
// @prop driver - false: no process runs, no file is read (fixtures)
// @prop registry - Registry.qml, for undo through the checked path

import QtQuick
import Quickshell
import Quickshell.Io

import "Logic.js" as Logic

Scope {
    id: provider

    property bool driver: true
    property var registry: null
    property string rulesPath: Quickshell.shellPath("controlcenter/displays.json")

    // ---- readback
    property var outputs: null
    property var rules: ({ monitors: [] })
    property string error: ""
    readonly property var readback: !driver ? null
        : error !== "" ? { backend: false, error: error }
        : outputs === null ? null
        : { backend: true, outputs: outputs, rules: rules }
    signal failed(string request, string reason)

    // the panel's orientation while it last showed: restored when it comes back.
    property string builtinTransform: "normal"
    // the previous read, for hotplug (what's new) and rule following.
    property var lastAvail: null
    property int generation: 0
    property string lastPlaced: ""

    Process {
        id: reader
        command: ["niri", "msg", "--json", "outputs"]
        stdout: StdioCollector {
            onStreamFinished: provider.adopt(text)
        }
        onExited: function(code) {
            if (code !== 0 && provider.outputs === null) provider.error = "no niri"
            if (provider.readAgain) { provider.readAgain = false; Qt.callLater(provider.read) }
        }
    }
    property bool readAgain: false
    function read(): void {
        if (!driver) return
        if (reader.running) { readAgain = true; return }
        reader.running = true
    }

    function adopt(text: string): void {
        let raw = null
        try { raw = JSON.parse(text) } catch (e) { return }
        error = ""
        outputs = raw
        const next = Logic.adoptIn("displays", readback, ++generation)
        const prev = lastAvail
        lastAvail = next
        if (next.status !== "ready") return
        const b = next.state.outputs.find(o => o.builtin)
        if (b && b.enabled) builtinTransform = b.transform
        // our own steps, a pending request or an open prompt: wait for them.
        if (running !== "" || queue.length > 0) return
        const auto = Logic.displaysAuto(prev, next, builtinTransform)
        if (auto.length > 0) {
            console.info("displays: applying " + auto.map(s => s.output + " " + s.action + (s.value ? " " + s.value : "")).join(", "))
            enqueue("", auto)
            return
        }
        // once per layout: a compositor that places differently can't loop us.
        const place = Logic.displaysPositions(next)
        const placeKey = JSON.stringify(place)
        if (place.length > 0 && placeKey !== lastPlaced) { lastPlaced = placeKey; enqueue("", place); return }
        if (revert === null && registry && registry.pendingFor("displays") === null) {
            const text2 = Logic.displaysFollow(prev, next)
            if (text2 !== "") writeRules(text2)
        }
    }

    // ---- hotplug: udev drm events, debounced while they arrive.
    Process {
        id: udev
        running: provider.driver
        command: ["udevadm", "monitor", "--udev", "--subsystem-match=drm"]
        stdout: SplitParser {
            onRead: function(line) {
                if (/ (change|add|remove) /.test(line)) settle.restart()
            }
        }
    }
    Timer {
        id: settle
        interval: 400
        onTriggered: provider.read()
    }

    // ---- rules file
    FileView {
        id: rulesFile
        path: provider.driver ? provider.rulesPath : ""
        watchChanges: true
        printErrors: false
        atomicWrites: true
        onFileChanged: reload()
        onLoaded: {
            let raw = null
            try { raw = JSON.parse(text()) } catch (e) { console.warn("displays: " + provider.rulesPath + " isn't JSON, ignoring it") }
            provider.rules = raw ?? { monitors: [] }
        }
        onLoadFailed: provider.rules = { monitors: [] }
    }
    function writeRules(text: string): void {
        rulesFile.setText(text)
        rules = JSON.parse(text)
    }

    // ---- the step runner: one niri call at a time, then a reread.
    property var queue: []
    property string running: ""
    property string current: ""
    function enqueue(request: string, steps: var): void {
        queue = queue.concat(steps.map(s => ({ request: request, step: s })))
        pump()
    }
    function pump(): void {
        if (runner.running) return
        if (queue.length === 0) {
            running = ""
            read()
            return
        }
        const next = queue[0]
        queue = queue.slice(1)
        running = next.request === "" ? "auto" : next.request
        current = next.request
        runner.command = Logic.displaysArgv(next.step)
        runner.running = true
    }
    Process {
        id: runner
        stderr: StdioCollector { id: runnerErr }
        onExited: function(code) {
            if (code !== 0) {
                console.warn("displays: " + runner.command.join(" ") + " exited " + code + ": " + runnerErr.text.trim())
                if (provider.current !== "") {
                    provider.failed(provider.current, "driver")
                    // drop the rest of that request's steps.
                    const r = provider.current
                    provider.queue = provider.queue.filter(q => q.request !== r)
                }
            }
            Qt.callLater(provider.pump)
        }
    }

    // ---- games to an output: find their windows, move each.
    property string gamesRequest: ""
    property string gamesOutput: ""
    Process {
        id: windows
        command: ["niri", "msg", "--json", "windows"]
        stdout: StdioCollector {
            onStreamFinished: {
                let raw = null
                try { raw = JSON.parse(text) } catch (e) { raw = null }
                const ids = Logic.displaysGameWindows(raw)
                if (ids.length === 0) console.info("displays: no game window to move")
                for (const id of ids) Quickshell.execDetached(["niri", "msg", "action", "move-window-to-monitor", "--id", String(id), provider.gamesOutput])
                provider.read()
            }
        }
    }

    function begin(request: string, op: string, input: var, target: var, before: var): void {
        if (!driver) { failed(request, "disappeared"); return }
        if (op === "setRule") { writeRules(target.text); return }
        if (op === "sendGames") {
            gamesRequest = request
            gamesOutput = target.output
            windows.running = true
            return
        }
        // an undo (the prompt's own) never opens another prompt.
        const r = undoing ? null : Logic.displaysRevert(op, input, before, request, Date.now())
        enqueue(request, target)
        if (r !== null) openRevert(r)
    }
    function dispatch(request: string, op: string, target: var): void {
        begin(request, op, null, target, null)
    }
    function settled(request: string): void {}

    // ---- revert prompt
    property var revert: null
    property int revertLeft: 0
    function openRevert(r: var): void {
        revert = r
        revertLeft = Logic.displaysRevertLeft(r, Date.now())
        countdown.restart()
    }
    function step(e: var): void {
        const out = Logic.displaysRevertStep(revert, e)
        revert = out.revert
        if (revert === null) countdown.stop()
        else revertLeft = Logic.displaysRevertLeft(revert, Date.now())
        if (out.undo) undo(out.undo)
        if (revert === null && e.kind === "keep") read()
    }
    // the undo goes through the registry's checks like a tap. the change it
    // undoes may still be settling (busy): try again shortly, a few times.
    property bool undoing: false
    property var undoWanted: null
    property int undoTries: 0
    function undo(u: var): void {
        if (!registry) return
        undoing = true
        const res = registry.invoke("displays", u.op, u.input)
        undoing = false
        console.info("displays: revert " + JSON.stringify(u) + " → " + JSON.stringify(res))
        if (res && res.error === "busy" && undoTries < 20) {
            undoWanted = u
            undoTries += 1
            undoRetry.restart()
        } else {
            undoWanted = null
            undoTries = 0
        }
    }
    Timer {
        id: undoRetry
        interval: 250
        onTriggered: if (provider.undoWanted) provider.undo(provider.undoWanted)
    }
    function keep(): void { step({ kind: "keep" }) }
    function revertNow(): void { step({ kind: "revert" }) }
    onFailed: function(request, reason) { if (revert !== null) step({ kind: "failed", request: request }) }
    // the countdown label, once a second, only while the prompt is open.
    Timer {
        id: countdown
        interval: 1000
        repeat: true
        onTriggered: provider.step({ kind: "tick", now: Date.now() })
    }

    Component.onCompleted: read()
}
