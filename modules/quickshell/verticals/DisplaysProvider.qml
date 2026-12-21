// DisplaysProvider.qml
// the displays vertical's provider: a thin executor for the reconciler in
// verticals/displays.ts (ctlStep). every event goes in as plain data, every
// effect that comes out runs here; the decisions (what to read, which niri
// step runs next, when an `off` is safe, the failsafe, rules on connect,
// the revert prompt, rollback after a restart) are all in ctlStep, tested in
// displays.test.ts.
//
// events in: a start, every `niri msg --json outputs` read (ok or not),
// every `niri msg output …` exit, udev drm events (`udevadm monitor --udev
// --subsystem-match=drm`; niri's event stream has no output events), the
// watcher dying, Quickshell.screens changing, niri's ConfigLoaded (reused
// from design/Compositor.qml's event stream), the rules file loading or
// saving, accepted requests (Registry.qml begin), keep/revert, the prompt's
// clock.
//
// effects out: one read or one step at a time, three single-shot timers
// (reads, the failsafe's backoff, the watcher's restart) that run only while
// something is settling, unsafe or unconfirmed, the rules write
// (controlcenter/displays.json; a request settles on the readback of the
// saved file), the pending-change file, failures, a notification when the
// failsafe keeps failing.
//
// the pending change lives in $XDG_RUNTIME_DIR (tmpfs, per boot), never the
// synced checkout: a shell restart with a change still unconfirmed undoes it.
//
// provider contract (Registry.qml):
//   readback: null | { backend: false, error } | { backend: true, outputs, rules, confirming }
//   begin(request, op, input, target, before)
//   failed(request, reason)
//
// @prop driver - false: no process runs, no file is read (fixtures)
// @prop registry - Registry.qml

import QtQuick
import Quickshell
import Quickshell.Io

import "Logic.js" as Logic
import "../design" as Design

Scope {
    id: provider

    property bool driver: true
    property var registry: null
    property string rulesPath: Quickshell.shellPath("controlcenter/displays.json")
    readonly property string pendingPath: {
        const dir = Quickshell.env("XDG_RUNTIME_DIR")
        return dir ? dir + "/quickshell-displays-pending.json" : ""
    }

    property var ctl: Logic.displaysInit()
    // replaced only when what it says changes: each new one is a registry readback.
    property var readback: null
    readonly property var revert: ctl.revert
    property int revertLeft: 0
    signal failed(string request, string reason)

    // one event in, its effects out. effects can't re-enter: processes and
    // timers report back on a later turn of the event loop.
    function feed(e: var): void {
        if (!driver) return
        e.now = Date.now()
        const out = Logic.displaysStep(ctl, e)
        ctl = out.ctl
        const rb = Logic.displaysReadback(ctl)
        // every good read is news (requests settle on a newer one), else only a change.
        if ((e.kind === "read" && e.ok) || JSON.stringify(rb) !== JSON.stringify(readback)) readback = rb
        revertLeft = ctl.revert ? Logic.displaysRevertLeft(ctl.revert, e.now) : 0
        for (const fx of out.effects) run(fx)
    }

    function run(fx: var): void {
        switch (fx.kind) {
        case "read": reader.running = true; break
        case "run":
            runner.command = fx.argv
            runner.running = true
            break
        case "timer": {
            const t = fx.name === "panel" ? panelTimer : fx.name === "watcher" ? watcherTimer : readTimer
            t.interval = Math.max(1, fx.ms)
            t.restart()
            break
        }
        case "watch": udev.running = true; break
        case "writeRules": rulesFile.setText(fx.text); break
        case "reloadRules": rulesFile.reload(); break
        case "persist":
            if (provider.pendingPath !== "") pendingFile.setText(fx.revert ? JSON.stringify(fx.revert) + "\n" : "null\n")
            break
        case "failed": provider.failed(fx.request, fx.reason); break
        case "notify":
            console.warn(fx.text)
            Quickshell.execDetached(["notify-send", "--urgency=critical", "--app-name=Displays", "Displays", fx.text])
            break
        case "games":
            gamesOutput = fx.output
            windows.running = true
            break
        case "log": console.info(fx.text); break
        }
    }

    // ---- reads
    Process {
        id: reader
        command: ["niri", "msg", "--json", "outputs"]
        stdout: StdioCollector { id: readerOut }
        onExited: function(code) {
            let raw = null
            if (code === 0) {
                try { raw = JSON.parse(readerOut.text) } catch (e) { raw = null }
            }
            provider.feed(raw !== null ? { kind: "read", ok: true, outputs: raw } : { kind: "read", ok: false })
        }
    }
    Timer { id: readTimer; onTriggered: provider.feed({ kind: "timer", name: "read" }) }
    Timer { id: panelTimer; onTriggered: provider.feed({ kind: "timer", name: "panel" }) }
    Timer { id: watcherTimer; onTriggered: provider.feed({ kind: "timer", name: "watcher" }) }

    // ---- steps: one niri call at a time; the reconciler reads after each.
    Process {
        id: runner
        stderr: StdioCollector { id: runnerErr }
        onExited: function(code) {
            const detail = code === 0 ? "" : runner.command.join(" ") + " exited " + code + ": " + runnerErr.text.trim()
            provider.feed({ kind: "ran", ok: code === 0, detail: detail })
        }
    }

    // ---- hotplug: udev drm events; a watcher that dies restarts with backoff.
    Process {
        id: udev
        command: ["udevadm", "monitor", "--udev", "--subsystem-match=drm"]
        stdout: SplitParser {
            onRead: function(line) {
                if (/ (change|add|remove) /.test(line)) provider.feed({ kind: "udev" })
            }
        }
        onExited: provider.feed({ kind: "watcherExited" })
    }
    // a screen going away (or coming) is the same news from the other side.
    Connections {
        target: Quickshell
        function onScreensChanged() { provider.feed({ kind: "screens" }) }
    }
    // a config reload resets transient output settings without a drm event.
    Connections {
        target: provider.driver ? Design.Compositor : null
        ignoreUnknownSignals: true
        function onConfigLoaded() { provider.feed({ kind: "configLoaded" }) }
    }

    // ---- rules file: only a saved-and-read-back write settles a request.
    FileView {
        id: rulesFile
        path: provider.driver ? provider.rulesPath : ""
        watchChanges: true
        printErrors: false
        atomicWrites: true
        onFileChanged: rulesDebounce.restart()
        onLoaded: provider.feed({ kind: "rulesLoaded", ok: true, text: text() })
        onLoadFailed: provider.feed({ kind: "rulesLoaded", ok: false })
        onSaved: provider.feed({ kind: "rulesSaved", ok: true })
        onSaveFailed: provider.feed({ kind: "rulesSaved", ok: false })
    }
    // editors save in bursts (truncate, write, rename): read once it settles.
    Timer { id: rulesDebounce; interval: 150; onTriggered: rulesFile.reload() }

    // ---- the change awaiting keep/revert, for a restart to find.
    FileView {
        id: pendingFile
        path: provider.driver ? provider.pendingPath : ""
        blockLoading: true
        printErrors: false
        atomicWrites: true
    }

    // ---- games to an output: find their windows, move each.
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
                provider.feed({ kind: "timer", name: "read" })
            }
        }
    }

    function begin(request: string, op: string, input: var, target: var, before: var): void {
        if (!driver) { failed(request, "disappeared"); return }
        feed({ kind: "op", request: request, op: op, input: input, target: target })
    }
    function dispatch(request: string, op: string, target: var): void {
        begin(request, op, null, target, null)
    }
    function settled(request: string): void {}

    // ---- revert prompt
    function keep(): void { feed({ kind: "keep" }) }
    function revertNow(): void { feed({ kind: "revert" }) }
    // the countdown, once a second, only while a change awaits keep/revert.
    Timer {
        interval: 1000
        repeat: true
        running: provider.ctl.revert !== null
        onTriggered: provider.feed({ kind: "tick" })
    }

    Component.onCompleted: {
        if (!driver) return
        let persisted = null
        if (pendingPath !== "") {
            try { persisted = JSON.parse(pendingFile.text()) } catch (e) { persisted = null }
        }
        feed({ kind: "start", persisted: persisted })
    }
}
