// DisplaysProvider.qml
// the displays vertical's provider: a thin executor for the reconciler in
// verticals/displays.ts (ctlStep). every event goes in as plain data, every
// effect that comes out runs here; the decisions (what to read, which niri
// step runs next, when an `off` is safe, the failsafe, rules on connect,
// the revert prompt, rollback after a restart) are all in ctlStep, tested in
// displays.test.ts.
//
// events in: a start, every niri Outputs read (ok or not),
// every `niri msg output …` exit, udev drm events (`udevadm monitor --udev
// --subsystem-match=drm`; niri's event stream has no output events), the
// watcher dying, Quickshell.screens changing, niri's ConfigLoaded (reused
// from NiriState via design/Compositor.qml), the rules file loading or
// saving, accepted requests (Registry.qml begin), keep/revert, the prompt's
// clock.
//
// tap-to-wake: while the built-in is off (only then), wake-touch.sh grabs
// its touchscreen and reports finger downs; the first turns the panel on
// (no confirm: on is always safe). the grab keeps that touch from landing on
// the external through niri's touch mapping. the watcher holds the grab
// until the finger lifts, then it's stopped.
//
// effects out: one read or one step at a time, the failsafe's own `on`
// (separate from the job's runner: safety never waits on the queue),
// single-shot timers (reads, the failsafe's backoff, a rollback's retry, the
// watcher's restart) that run only while something is settling, unsafe or
// unconfirmed, and are cancelled once it isn't, the rules write
// (controlcenter/displays.json; a request settles on the readback of the
// saved file), the pending-change file, failures, a notification when the
// failsafe keeps failing.
//
// the pending change lives in $XDG_RUNTIME_DIR (tmpfs, per boot), never the
// synced checkout, bound to this niri session ($NIRI_SOCKET names its pid)
// and to each output's make/model/serial hash: a shell restart with a change
// still unconfirmed undoes it. it's written by a process and the change runs
// only once that exits 0.
//
// the primary display, the mirror and DDC/CI brightness are effects too:
// `focus` runs `niri msg action focus-monitor`; `mirrorStart` runs wl-mirror
// in its own user scope (systemd-run --scope), `mirrorStop` kills that
// process (on unplug, a connect-mode change, the built-in going off, or the
// shell going away); `ddc` runs one ddcutil at a time (detect once per
// connect, getvcp once, debounced setvcp). nothing polls: `refreshDdc` (the
// list card opening) reads again.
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
import "../primitives/FrameLogic.js" as Events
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

    readonly property string session: Quickshell.env("NIRI_SOCKET") ?? ""
    property var ctl: Logic.displaysInit()
    // replaced only when what it says changes: each new one is a registry readback.
    property var readback: null
    readonly property var revert: ctl.revert
    property int revertLeft: 0
    signal failed(string request, string reason)
    // what the driver said about the failure it tells of next (Registry.qml report).
    property string failedWhy: ""

    // the panel's edge gestures (lisgd, modules/niri/home.nix) read its
    // rotation once at start: restart them when it turns. "" (no panel, or
    // off) changes nothing; the first value is what lisgd already started on.
    property string panelTransform: ""
    property string gesturesFor: ""
    onPanelTransformChanged: {
        if (panelTransform === "") return
        if (gesturesFor !== "" && gesturesFor !== panelTransform)
            Quickshell.execDetached(["systemctl", "--user", "try-restart", "lisgd-niri.service"])
        gesturesFor = panelTransform
    }

    // one event in, its effects out. what arrives while one is handled waits:
    // a prompt that opens or closes maps windows, and that can come straight
    // back here as a screen's news.
    property var events: []
    property bool feeding: false
    function feed(e: var): void {
        if (!driver) return
        events.push(e)
        if (feeding) return
        feeding = true
        try { while (events.length > 0) take(events.shift()) }
        finally { feeding = false }
    }
    function take(e: var): void {
        e.now = Date.now()
        const out = Logic.displaysStep(ctl, e)
        const asked = ctl.revert
        // told only after the readback that follows (displays.ts `failing`).
        if (e.kind === "op") failedWhy = ""
        else if (e.kind === "ran" && !e.ok) failedWhy = e.detail
        ctl = out.ctl
        const rb = Logic.displaysReadback(ctl)
        // every good read is news (requests settle on a newer one), else only a change.
        if ((e.kind === "read" && e.ok) || JSON.stringify(rb) !== JSON.stringify(readback)) {
            readback = rb
            panelTransform = Logic.displaysPanelTransform(rb)
        }
        revertLeft = ctl.revert ? Logic.displaysRevertLeft(ctl.revert, e.now) : 0
        for (const fx of out.effects) run(fx)
        // the prompt is answered, runs out, or its change never took.
        if (asked && !out.ctl.revert) Events.recordEvent("display.confirm", "interactive", e.kind === "keep" ? "succeeded" : e.kind === "revert" || e.kind === "tick" || e.kind === "touched" ? "skipped" : "failed",
            Math.max(0, e.now - (asked.deadline - Logic.revertMs)), { output: asked.output, reasonCode: { keep: "", revert: "reverted", tick: "timeout", touched: "touched" }[e.kind] ?? "not_applied", error: e.detail })
    }

    function run(fx: var): void {
        switch (fx.kind) {
        case "read":
            reader.createObject(provider, { generation: fx.gen })
            break
        case "rescue":
            rescuer.command = fx.argv
            rescuer.running = true
            break
        case "run":
            runner.command = fx.argv
            runner.running = true
            break
        case "timer": {
            const t = timerFor(fx.name)
            t.interval = Math.max(1, fx.ms)
            t.restart()
            break
        }
        case "cancel": timerFor(fx.name).stop(); break
        case "watch": udev.running = true; break
        case "wakeWatch": wakeStopping = false; waker.running = true; break
        // let the finger lift first: a grab dropped mid-touch hands niri the rest of it.
        case "wakeStop": if (waker.running) { wakeStopping = true; if (!wakeDown) waker.running = false } break
        case "writeRules": rulesFile.setText(fx.text); break
        // after onSaved returns: FileView isn't reentrant from its own signal.
        case "reloadRules": Qt.callLater(() => rulesFile.reload()); break
        case "persist":
            writes.push({ token: fx.token, text: fx.pending ? JSON.stringify(fx.pending) + "\n" : "null\n" })
            nextWrite()
            break
        case "failed": provider.failed(fx.request, fx.reason); break
        case "notify":
            console.warn(fx.text)
            Quickshell.execDetached(["notify-send", "--urgency=critical", "--app-name=Displays", "Displays", fx.text])
            break
        case "sleep": Quickshell.execDetached(["niri", "msg", "action", "power-off-monitors"]); break
        case "games":
            gamesOutput = fx.output
            windows.running = true
            break
        case "log": console.info(fx.text); break
        case "focus": Quickshell.execDetached(fx.argv); break
        case "mirrorStart":
            mirror.command = fx.argv
            mirror.running = true
            break
        // later: auto-rotate answers with an event of its own.
        case "auto": Qt.callLater(provider.autoNews, fx.news); break
        case "mirrorStop": mirrorStopping = true; mirror.running = false; break
        case "ddc":
            ddc.command = fx.argv
            ddc.running = true
            break
        }
    }

    function timerFor(name: string): var {
        return name === "safety" ? safetyTimer : name === "rollback" ? rollbackTimer : name === "watcher" ? watcherTimer : name === "wake" ? wakeTimer : name === "ddc" ? ddcTimer : readTimer
    }

    // ---- reads: each tagged with the generation it started under.
    Component {
        id: reader
        NiriOutputs {
            path: provider.session
            onResult: event => provider.feed(event)
        }
    }
    Timer { id: readTimer; onTriggered: provider.feed({ kind: "timer", name: "read" }) }
    Timer { id: safetyTimer; onTriggered: provider.feed({ kind: "timer", name: "safety" }) }
    Timer { id: rollbackTimer; onTriggered: provider.feed({ kind: "timer", name: "rollback" }) }

    // ---- the failsafe's `on`: its own process, never behind a job.
    Process {
        id: rescuer
        onExited: function(code) { provider.feed({ kind: "rescued", ok: code === 0 }) }
    }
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
    // ---- tap-to-wake: a grab on the built-in's touchscreen, only while it's off.
    property bool wakeDown: false
    property bool wakeStopping: false
    Process {
        id: waker
        command: ["sh", Qt.resolvedUrl("wake-touch.sh").toString().replace(/^file:\/\//, "")]
        stdout: SplitParser {
            onRead: function(line) {
                if (line.indexOf("(BTN_TOUCH), value 1") >= 0) {
                    provider.wakeDown = true
                    provider.feed({ kind: "touched" })
                } else if (line.indexOf("(BTN_TOUCH), value 0") >= 0) {
                    provider.wakeDown = false
                    if (provider.wakeStopping) waker.running = false
                }
            }
        }
        onExited: function(code) {
            provider.wakeDown = false
            const stopping = provider.wakeStopping
            provider.wakeStopping = false
            if (!stopping) provider.feed({ kind: "wakeExited", code: code })
        }
    }
    Timer { id: wakeTimer; onTriggered: provider.feed({ kind: "timer", name: "wake" }) }
    // a finger held past this: let go anyway.
    Timer { interval: 5000; running: provider.wakeStopping && provider.wakeDown; onTriggered: waker.running = false }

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

    // ---- the change awaiting keep/revert, for a restart to find. read once
    // at start; written in order by a process (tmp + rename), each write
    // confirmed back by its token before the change it guards runs.
    FileView {
        id: pendingFile
        path: provider.driver ? provider.pendingPath : ""
        blockLoading: true
        printErrors: false
    }
    property var writes: []
    property int writing: 0
    function nextWrite(): void {
        if (writer.running || writes.length === 0) return
        const w = writes.shift()
        if (pendingPath === "") {
            Qt.callLater(() => provider.feed({ kind: "persisted", token: w.token, ok: false }))
            return
        }
        writing = w.token
        writer.command = ["sh", "-c", "printf '%s' \"$1\" > \"$2.tmp\" && mv -f \"$2.tmp\" \"$2\"", "sh", w.text, pendingPath]
        writer.running = true
    }
    Process {
        id: writer
        onExited: function(code) {
            provider.feed({ kind: "persisted", token: provider.writing, ok: code === 0 })
            provider.nextWrite()
        }
    }

    // ---- the mirror: wl-mirror in its own scope; a stop we asked for isn't news.
    property bool mirrorStopping: false
    Process {
        id: mirror
        onExited: {
            const asked = provider.mirrorStopping
            provider.mirrorStopping = false
            if (!asked) provider.feed({ kind: "mirrorExited" })
        }
    }
    Component.onDestruction: if (mirror.running) mirror.running = false

    // ---- DDC/CI: one ddcutil at a time, its stdout back to the reconciler.
    Process {
        id: ddc
        stdout: StdioCollector { id: ddcOut }
        onExited: function(code) { provider.feed({ kind: "ddcDone", ok: code === 0, text: ddcOut.text }) }
    }
    Timer { id: ddcTimer; onTriggered: provider.feed({ kind: "timer", name: "ddc" }) }
    // auto-rotate (RotateProvider.qml): the way the panel is to be; and what
    // became of it: "picked" by hand instead, or "stuck".
    signal autoNews(string news)
    function autoTurn(on: bool, to: var): void { feed({ kind: "auto", on: on, to: to }) }
    function refreshDdc(): void { feed({ kind: "ddcRefresh" }) }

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
        feed({ kind: "start", persisted: persisted, session: session })
    }
}
