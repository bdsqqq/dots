// AwakeProvider.qml
// the awake vertical's provider (awake.ts). keep awake is two locks, because
// two things can act on idleness and neither asks the other:
// - logind's IdleAction: a `systemd-inhibit --what=idle` block lock.
// - daemons told by niri (swayidle): a wayland idle inhibitor. niri honours
//   one only while its surface is drawn, hence `pixels`: a clear pixel per
//   screen on the overlay layer, above fullscreen windows, which hide the bar.
// `on` means both are held. off, nothing runs and nothing is mapped.
//
// the lock can't outlive the shell, however it dies: its process reads our
// pipe and ends with it. nothing is saved, so a restarted shell starts off.
// that process also reports a wake from suspend, which the time limit needs.
//
// @prop registry - Registry.qml: other verticals' state and `invoke`

import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    // what was asked for, replaced whole so a readback never mixes two.
    readonly property var nothing: ({ on: false, minutes: 0, until: 0, by: "" })
    property var ask: nothing
    property bool locked: false
    property bool stopping: false
    property bool lost: false

    readonly property bool drawn: pixels.instances.some(w => w.backingWindowVisible)
    readonly property bool on: ask.on && locked && drawn
    readonly property var readback: ({ on: on, holding: lock.running, minutes: ask.minutes, until: ask.until, by: ask.by, lost: lost })

    function dispatch(request: string, op: string, target: var): void {
        lost = false
        if (op === "setEnabled" && !target) {
            release()
            return
        }
        const minutes = op === "setFor" ? target : 0
        ask = { on: true, minutes: minutes, until: minutes > 0 ? Date.now() + minutes * 60000 : 0, by: request }
        if (!lock.running) lock.running = true
        checkDeadline()
    }

    // a request that ended without both locks (a timeout) leaves neither.
    function settled(request: string): void {
        if (request === ask.by && ask.on && !on) release()
    }

    function release(): void {
        ask = nothing
        locked = false
        deadline.stop()
        if (lock.running) {
            stopping = true
            lock.running = false
        }
    }

    Process {
        id: lock
        stdinEnabled: true
        // "locked" is printed only once logind has granted the lock; then
        // Bar.qml's resume subscription. a stop reaches `sh` as TERM, which it
        // sits out until our pipe closes, so it always takes busctl with it.
        command: ["systemd-inhibit", "--what=idle", "--mode=block", "--who=Keep Awake", "--why=Turned on in the control center", "sh", "-c",
            "trap : TERM; echo locked; stdbuf -oL busctl --system --limit-messages=infinity wait /org/freedesktop/login1 org.freedesktop.login1.Manager PrepareForSleep & cat; kill $!"]
        stdout: SplitParser {
            onRead: line => {
                if (provider.stopping) return
                if (line === "locked") provider.locked = true
                else if (line.trim() === "b false") provider.checkDeadline()
            }
        }
        // not onExited: a binary that can't start never exits.
        onRunningChanged: {
            if (running) return
            const asked = provider.stopping
            provider.stopping = false
            provider.locked = false
            if (!provider.ask.on) return
            if (asked) {
                // turned on again while the last one was still ending.
                running = true
                return
            }
            const request = provider.ask.by
            provider.lost = true
            provider.release()
            provider.failed(request, "driver")
        }
    }

    Variants {
        id: pixels
        model: provider.ask.on ? Quickshell.screens : []
        PanelWindow {
            id: pixel
            required property var modelData
            screen: modelData
            implicitWidth: 1
            implicitHeight: 1
            anchors { top: true; left: true }
            color: "transparent"
            exclusionMode: ExclusionMode.Ignore
            mask: Region {}
            WlrLayershell.layer: WlrLayer.Overlay
            WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
            WlrLayershell.namespace: "quickshell-awake"

            IdleInhibitor {
                window: pixel
                enabled: true
            }
        }
    }

    // ---- the time limit: one single-shot timer to a wall-clock deadline. it
    // stands still during a suspend, so waking (`lock`) checks the clock again.
    function checkDeadline(): void {
        deadline.stop()
        if (!ask.on || ask.until === 0) return
        const left = ask.until - Date.now()
        if (left <= 0) {
            release()
            return
        }
        deadline.interval = left
        deadline.start()
    }
    Timer {
        id: deadline
        onTriggered: provider.checkDeadline()
    }
}
